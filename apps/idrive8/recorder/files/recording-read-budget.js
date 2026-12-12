'use strict';
var fs = require('fs'), path = require('path'), io = require('./io');
var MIB = 1024 * 1024;
function recent(at, now, window) {
  return Number.isFinite(at) && at >= 0 && at <= now && now - at <= window;
}

// One instance per open file. Time only the reads the phone actually requested.
function RecordingReadBudget() {
  this.bytes = 0;
  this.ms = 0;
  this.lastReadMs = null;
  this.readBytesPerSecond = 0;
}
RecordingReadBudget.prototype.observe = function(bytes, ms, now) {
  if (!recent(this.lastReadMs, now, 3000)) {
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
    this.bytes = this.ms = 0;
  }
  // A single slow read can reduce the rate immediately. A promotion needs a full sample.
  this.readBytesPerSecond = Math.min(this.readBytesPerSecond, bytes * 1000 / ms);
};

function writeHeadroom(status, nowUs) {
  var m = status.metrics, bench = status.usbSpeedTest;
  var writeMBps = Infinity;
  if (m && (m.applicationDroppedPackets > 0 || m.maxSyncUs >= 500000 || m.maxWriteUs >= 500000)) return 0;
  if (m && m.writeBytes >= 16 * MIB && m.syncCalls >= 4 &&
      recent(m.lastVideoWriteMonotonicUs, nowUs, 3000000) &&
      Number.isFinite(m.writeBytes) && m.writeUs > 0 && m.syncUs > 0 &&
      m.writeGuardUs >= 0 && m.applicationDroppedPackets === 0) {
    // Count mount checks, write calls and durability flushes in the writer's service time.
    writeMBps = m.writeBytes / (m.writeUs + m.writeGuardUs + m.syncUs);
  }
  if (bench && recent(bench.measuredAtUs, nowUs, 3600000000)) {
    if (bench.error || bench.result !== 'headroom' || bench.bytes !== 16 * MIB ||
        !(bench.worstFlushMs >= 0 && bench.worstFlushMs < 500) || !Number.isFinite(bench.mbps)) return 0;
    writeMBps = Math.min(writeMBps, bench.mbps);
  }
  return Number.isFinite(writeMBps) ? writeMBps : 0;
}

RecordingReadBudget.prototype.limit = function(status, now) {
  if (status && !status.activeId && !status.finalizing &&
      (status.recordingTransferActive === false ||
       (status.recordingTransferActive === undefined && status.writeInProgress === false))) return 0;
  if (!status || status.recordingWriteFaultLatched || !status.activeId || status.finalizing || status.writeInProgress !== true ||
      !recent(this.lastReadMs, now, 3000)) return MIB;
  var metrics = status.metrics || {};
  var softLimit = metrics.queueLimit > 0 ? Math.min(MIB, metrics.queueLimit / 4) : MIB;
  if (Math.max(status.queuedBytes || 0, metrics.queuedBytes || 0) >= softLimit) return MIB;
  var mbps = Math.min(this.readBytesPerSecond / 1000000, writeHeadroom(status, now * 1000));
  if (mbps >= 20) return 0;
  if (mbps >= 10) return 2 * MIB;
  return MIB;
};
RecordingReadBudget.prototype.recordingSpeed = function(status, now) {
  var automatic = this.limit(status, now);
  var measured = recent(this.lastReadMs, now, 3000) && this.readBytesPerSecond > 0;
  var usbEstimate = measured ? Math.min(this.readBytesPerSecond, writeHeadroom(status, now * 1000) * 1e6) : 0;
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
