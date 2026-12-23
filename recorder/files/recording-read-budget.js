'use strict';
var fs = require('fs'), path = require('path'), io = require('./io');
var MIB = 1024 * 1024;
function recent(at, now, window) {
  return Number.isFinite(at) && at >= 0 && at <= now && now - at <= window;
}

// Share pressure across files and range requests on this USB volume.
// Only time filesystem reads, never network or pacing waits.
function RecordingReadBudget() {
  this.slowReads = 0;
  this.bytes = 0;
  this.ms = 0;
  this.lastReadMs = null;
  this.readBytesPerSecond = 0;
}
RecordingReadBudget.prototype.observe = function(bytes, ms, now) {
  if (!recent(this.lastReadMs, now, 3000)) {
    this.slowReads = 0;
    this.bytes = 0;
    this.ms = 0;
    this.readBytesPerSecond = 0;
  }
  this.lastReadMs = now;
  if (!(ms > 0) || !Number.isFinite(ms) || !(bytes > 0)) {
    this.readBytesPerSecond = 0;
    this.bytes = this.ms = 0;
    return;
  }
  this.bytes += bytes;
  this.ms += ms;
  if (this.bytes >= MIB / 2) {
    this.readBytesPerSecond = this.bytes * 1000 / this.ms;
    this.slowReads = this.readBytesPerSecond < 5000000 ? this.slowReads + 1 : 0;
    this.bytes = this.ms = 0;
  }
};

function testedSpeed(bench, now) {
  if (!bench || bench.error || !recent(bench.measuredAtUs, now * 1000, 3600000000) ||
      !(bench.bytes > 0) || !Number.isFinite(bench.mbps) || bench.mbps < 0) return null;
  return bench;
}

// Compare consecutive samples during transfers. A clip's lifetime worst flush
// and cumulative drop count can include stalls long before the phone connected.
RecordingReadBudget.prototype.trackWriter = function(status, now) {
  var m = status && status.metrics, prev = this.writer;
  this.writer = null;
  if (!m || !status.activeId) return;
  if (prev && prev.id === status.activeId && recent(prev.at, now, 3000) &&
      (m.applicationDroppedPackets > prev.drops || m.writeErrors > prev.errors ||
       ((!m.queueLimit || m.queuedBytes >= m.queueLimit / 8) &&
        (m.syncUs - prev.sync >= 500000 || m.writeUs - prev.write >= 500000)))) {
    this.pressureAt = now;
  }
  this.writer = {id:status.activeId, at:now, drops:m.applicationDroppedPackets,
    errors:m.writeErrors, sync:m.syncUs, write:m.writeUs};
};

RecordingReadBudget.prototype.limit = function(status, now) {
  this.trackWriter(status, now);
  return this.currentLimit(status, now);
};
RecordingReadBudget.prototype.currentLimit = function(status, now) {
  if (status && !status.activeId && !status.finalizing &&
      (status.recordingTransferActive === false ||
       (status.recordingTransferActive === undefined && status.writeInProgress === false))) return 0;
  if (status && status.capturePressure) return MIB / 4;
  if (!status || status.recordingWriteFaultLatched || !status.activeId || status.finalizing ||
      status.resourceWarning || recent(this.pressureAt, now, 3000)) return MIB;
  var metrics = status.metrics || {};
  var bench = testedSpeed(status.usbSpeedTest, now);
  if (bench && (bench.result === 'slow' || bench.result === 'limited' || bench.mbps < 10)) return MIB;
  if (recent(this.lastReadMs, now, 3000) && this.slowReads >= 2) return MIB;
  // A routine flush can queue several MiB on a 64 MiB recorder. Step down
  // progressively and reserve at least three quarters of the queue for capture.
  var queued = Math.max(status.queuedBytes || 0, metrics.queuedBytes || 0);
  var step = Math.min(4 * MIB, (metrics.queueLimit || 16 * MIB) / 16);
  if (queued >= 3 * step || (!metrics.queueLimit && queued >= step)) return MIB;
  if (queued >= 2 * step) return 2 * MIB;
  if (queued >= step) return 4 * MIB;
  return 0;
};
RecordingReadBudget.prototype.recordingSpeed = function(status, now) {
  var automatic = this.currentLimit(status, now);
  var measured = recent(this.lastReadMs, now, 3000) && this.readBytesPerSecond > 0;
  var bench = testedSpeed(status && status.usbSpeedTest, now);
  var usbEstimate = measured ? Math.min(this.readBytesPerSecond, bench ? bench.mbps * 1e6 : Infinity) : 0;
  return {automatic:automatic, effective:automatic,
    usbEstimate:Math.round(usbEstimate), measured:measured};
};
// Recorder sessions and clip IDs also change on pause, watchdog restart and
// segment rotation. Only a verified vehicle-off -> drive-ready cycle clears this.
function DriveWriteFault(directory, uid) {
  // main verifies this parent belongs to the recorder service and is not group/world writable.
  this.file = path.join(directory,'drive-write-fault-'+uid+'.json');
  this.saved = Promise.resolve();
  var phase, fd;
  try {
    fd = fs.openSync(this.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    var stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.size > 64) throw Error('Invalid drive fault state');
    phase = JSON.parse(fs.readFileSync(fd,'utf8'));
  } catch (e) { if (e.code !== 'ENOENT') phase = 'fault'; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  this.latched = phase !== undefined && phase !== 'clear';
  this.offSeen = phase === 'off';
  this.pending = false;
  this.retryAt = 0;
}
DriveWriteFault.prototype.persist = function () {
  var self = this, phase = this.offSeen ? 'off' : this.latched ? 'fault' : 'clear';
  this.pending = false;
  this.saved = this.saved.then(async function () {
    try {
      await io.atomicJSON(self.file,phase);
      await io.syncDir(path.dirname(self.file));
    } catch (e) { self.pending = true; self.retryAt = Date.now()+30000; }
  });
  return this.saved;
};
DriveWriteFault.prototype.fault = function () {
  if (this.latched) return;
  this.latched = true;
  return this.persist();
};
DriveWriteFault.prototype.observe = function (vehicle) {
  if (this.pending && Date.now() >= this.retryAt) this.persist();
  if (!this.latched || !vehicle || !vehicle.validated) return;
  if (vehicle.vehicleOff && !this.offSeen) {
    this.offSeen = true;
    return this.persist();
  } else if (this.offSeen && vehicle.driveReady === true) {
    this.latched = this.offSeen = false;
    return this.persist();
  }
};
module.exports = { RecordingReadBudget: RecordingReadBudget, DriveWriteFault: DriveWriteFault };
