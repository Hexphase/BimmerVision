"use strict";
var fs = require("fs"),
  path = require("path"),
  State = require("./backup-state").State,
  NetworkGate = require("./backup-network").NetworkGate,
  Transport = require("./backup-http").Transport,
  GoogleDrive = require("./google-drive").GoogleDrive,
  RemoteBackup = require("./remote-backup").RemoteBackup;
// Packaged native device identity is deliberately limited to two fields. User
// tokens, account information and web/server client exports are never accepted.
function validateDeviceClient(value) {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && value.installed) value = value.installed;
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 2 ||
      Object.keys(value).some(function (key) { return key !== "client_id" && key !== "client_secret"; }) ||
      typeof value.client_id !== "string" || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(value.client_id) ||
      typeof value.client_secret !== "string" || !/^GOCSPX-[A-Za-z0-9_-]{20,128}$/.test(value.client_secret))
    throw Error("Invalid packaged Google device client configuration");
  return {client_id: value.client_id, client_secret: value.client_secret};
}
function BackupService(options) {
  this.options = options || {};
  this.recordingEnabled = false;
  this.wifiGeneration = 0;
  this.network = this.options.network || new NetworkGate();
  var self = this;
  this.transport = this.options.transport || new Transport({
    network: this.network,
    requestPermitted: function () { return !self.recordingEnabled && !self.viewerConnected(); },
    uploadPermitted: function () { return !self.recordingEnabled && self.uploadAllowed() && !self.viewerConnected(); }
  });
  this.closed = false;
  this.timer = null;
  this.speedTimer = null;
  this.lastUploadPermission = null;
  this.uploadGranted = false;
  this.worker = null;
  this.wifi = { eligible: false };
  this.started = false;
  this.loopRunning = false;
  this.wifiProbeCount = 0;
  this.busy = null;
  this.commands = Promise.resolve();
  this.phoneMutation = null;
  this.mutations = 0;
  this.message = "";
}
BackupService.prototype.init = async function () {
  var self = this, o = this.options,
    client = o.client || {};
  if (!o.client) {
    var useBundled = true;
    if (o.clientFile) {
      try {
        var st = fs.lstatSync(o.clientFile);
        useBundled = false;
        if (!st.isFile() || st.isSymbolicLink() || st.uid !== process.getuid() || (st.mode & 63) !== 0 || st.size > 16384)
          throw Error("Unsafe Google client configuration");
        var value = JSON.parse(fs.readFileSync(o.clientFile, "utf8"));
        client = value.installed || value;
      } catch (e) {
        useBundled = e.code === "ENOENT";
        if (!useBundled) this.message = "Google client configuration unavailable";
      }
    }
    if (useBundled) {
      try {
        var bundled = o.bundledClientFile || path.join(__dirname, "google-device-client.json"), packaged = fs.lstatSync(bundled);
        if (!packaged.isFile() || packaged.isSymbolicLink() || (packaged.mode & 18) !== 0 || packaged.size > 16384)
          throw Error("Unsafe packaged Google client configuration");
        client = validateDeviceClient(JSON.parse(fs.readFileSync(bundled, "utf8")));
      } catch (e) {
        if (e.code !== "ENOENT") this.message = "Google client configuration unavailable";
      }
    }
  }
  this.google = new GoogleDrive({ client: client, transport: this.transport });
  this.worker = new RemoteBackup({
    state: o.state || new State(o.directory),
    google: this.google,
    maxUploadChunkBytes: o.maxUploadChunkBytes,
  });
  await this.worker.init();
  this.phone = new (require("./phone-backup").PhoneBackup)({worker:this.worker,context:function(){return self.options.context();},permitted:function(){return self.uploadAllowed();}});
  this.worker.phone = this.phone;
  return this;
};
// Wi-Fi belongs to the head unit. Keep phone-side backup permission separate.
BackupService.prototype.setRecordingEnabled = function (enabled) {
  if (this.closed || enabled === this.recordingEnabled) return;
  this.recordingEnabled = enabled;
  this.wifiGeneration++;
  if (enabled) {
    clearTimeout(this.timer); this.timer = null;
    clearInterval(this.speedTimer); this.speedTimer = null;
    this.wifi = {eligible:false, checked:false};
    this.uploadGranted = false;
    if (this.worker) this.worker.cancel(true);
    else if (this.transport.cancel) this.transport.cancel();
  } else {
    if (this.message === "Pause recording to use iDrive Wi-Fi backup") this.message = "";
    if (this.worker) this.worker.retryAt = 0;
    this.schedule();
  }
};
BackupService.prototype.status = function () {
  var status = Object.assign(
    {},
    this.worker
      ? this.worker.status()
      : {
          configured: false,
          autoUpload: false,
          pauseRecording: false,
          doNotBackupWhileDriving: false,
          drives: [],
          completed: [],
        },
    {
      wifi: this.wifi,
      wifiBlockedByRecording: this.recordingEnabled,
      backgroundActive: !!this.speedTimer,
      serviceWifiProbes: this.wifiProbeCount,
      message: this.message,
      phone: this.phone ? this.phone.status() : {available:false},
      speedPermitted: this.uploadAllowed(),
      stationaryPermitted: this.stationaryAllowed(),
      viewerConnected: this.viewerConnected(),
    },
  );
  if (status.backupMethod === "mobile") {
    status.state = status.autoBackupLockedBMW ? "Locked recordings via mobile app" : "Set up mobile app backup";
    status.pending = false;
    status.pauseRecording = false;
    status.storageFull = false;
    status.diagnosticPhase = "off";
    return status;
  }
  if (this.recordingEnabled) {
    status.pauseRecording = false;
    status.diagnosticPhase = "off";
    status.state = "Pause recording to use iDrive Wi-Fi backup";
    status.etaSeconds = null;
    status.bytesPerSecond = null;
    return status;
  }
  if (status.phone && status.phone.active) {
    status.pending = true;
    status.state = "Phone upload active";
  }
  if (status.configured && (status.autoUpload || status.phone && (status.phone.active || status.phone.pending > 0)) && !status.storageFull && !status.speedPermitted) {
    status.state = "Waiting until the car is stationary";
    status.etaSeconds = null;
    status.bytesPerSecond = null;
  }
  return status;
};
BackupService.prototype.viewerConnected = function () {
  try { return !!this.options.viewerConnected && this.options.viewerConnected() === true; }
  catch(e) { return false; }
};
BackupService.prototype.stationaryAllowed = function () {
  try { return !!this.options.stationaryPermitted && this.options.stationaryPermitted() === true; }
  catch (e) { return false; }
};
BackupService.prototype.uploadAllowed = function () {
  if (this.options.capturePressure && this.options.capturePressure()) return false;
  var settings = this.worker && this.worker.data && this.worker.data.settings;
  if (!settings || settings.doNotBackupWhileDriving !== true) return true;
  return this.stationaryAllowed();
};
BackupService.prototype.sampleUploadPermission = function () {
  var viewer = this.viewerConnected();
  if (viewer && this.lastViewer !== true && !this.mutations && !(this.phone && this.phone.live()) && this.worker) {
    this.worker.cancel();
    if (this.transport.cancel) this.transport.cancel();
  }
  this.lastViewer = viewer;
  var allowed = this.uploadAllowed();
  if (!allowed && (this.lastUploadPermission === true || this.uploadGranted || this.transport.active && this.transport.active.size > 0)) {
    this.cancel();
    this.uploadGranted = false;
  }
  if (this.lastUploadPermission === false && allowed && this.worker) this.worker.retryAt = 0;
  this.lastUploadPermission = allowed;
};
BackupService.prototype.command = function (value, authorize) {
  var self = this, phoneMutation = this.phoneMutation, queueMutation = this.queueMutation;
  if (!value) return Promise.resolve();
  var next = this.commands.then(async function () {
    if (phoneMutation) await phoneMutation;
    if (queueMutation) await queueMutation;
    if (authorize) {
      authorize();
      if (self.closed) throw Error("Remote backup stopped.");
      var status = self.status();
      if (value.action !== "method" && (!status.configured || status.backupMethod !== "idriveWifi" || (typeof value.pauseRecording==="boolean" && !status.autoUpload)))
        throw Object.assign(Error("Remote backup settings changed."),{statusCode:409});
    }
    if (self.closed) return;
    if (value.id === self.worker.data.lastCommandId) return;
    if (value.mobileToggle && self.worker.backupMethod() !== "mobile")
      throw Object.assign(Error("Backup method changed. Refresh settings."),{statusCode:409});
    if (self.recordingEnabled && value.action === "method" && value.backupMethod === "idriveWifi") {
      self.message = "Pause recording to use iDrive Wi-Fi backup";
      if (authorize) throw Object.assign(Error(self.message),{statusCode:409});
      return;
    }
    var switching = value.action === "method";
    if (switching) self.mutations++;
    try {
      if (switching) {
        self.cancel();
        if (self.busy) await self.busy;
        if (authorize) authorize();
      }
      if (self.recordingEnabled && (value.action === "setup" || value.autoUpload === true || value.pauseRecording === true))
        throw Object.assign(Error("Pause recording to use iDrive Wi-Fi backup"),{statusCode:409});
      if (value.action === "setup") {
        if (self.worker.data.settings.backupMethod === "mobile") throw Error("Select iDrive Wi-Fi first");
        await self.refreshWifi();
      }
      await self.worker.command(value, self.wifi, authorize);
      self.message = "";
    } catch (e) {
      self.message = /Wi-Fi|Set up|credentials/.test(e.message)
        ? e.message
        : "Remote backup command could not be completed";
      if (authorize) { if(e.statusCode)throw e; throw Object.assign(Error(self.message),{statusCode:409}); }
    } finally { if (switching) self.mutations--; }
  });
  next = this.wakeAfter(next);
  this.commands = next.catch(function () {});
  return next;
};
BackupService.prototype.queueRequest = function (body, mutate) {
  if (!this.queue) this.queue = new (require("./backup-queue").Queue)(this);
  return mutate ? this.wakeAfter(this.queue.change(body)) : this.queue.status();
};
BackupService.prototype.phoneRequest = function(action, jobId, body, readAt) {
  var result = this.handlePhoneRequest(action, jobId, body, readAt);
  return action === "status" ? result : this.wakeAfter(result);
};
BackupService.prototype.handlePhoneRequest = async function(action, jobId, body, readAt) {
  if (!this.phone) throw Error("Phone backup unavailable");
  if (action === "status") {
    if (this.queueMutation) await this.queueMutation;
    if (this.closed) throw Error("Remote backup closed");
    if (this.worker.data.account && !this.worker.data.account.email && !this.mutations) {
      var finishStatus;
      var statusMutation = new Promise(function(resolve) { finishStatus = resolve; });
      this.phoneMutation = statusMutation;
      this.mutations++;
      try {
        if (this.busy) await this.busy;
        await this.refreshWifi();
        if (this.wifi.eligible) {
          var generation = this.worker.data.account && this.worker.data.account.generation;
          var identity = await this.google.about();
          if (identity.email && this.worker.data.account && this.worker.data.account.generation === generation) {
            this.worker.data.account.email = identity.email;
            await this.worker.save();
          }
        }
      } catch (e) { /* Keep a useful offline status; the transport still denies cellular. */ }
      finally {this.mutations--; if (this.phoneMutation === statusMutation) this.phoneMutation = null; finishStatus();}
    }
    return this.phone.status();
  }
  if (["claim","enqueue","heartbeat","release","register","read"].indexOf(action) < 0) throw Error("Unknown phone backup action");
  if (action === "register") {
    if (this.mutations > (this.queueEditing || 0)) throw Error("A backup or library change is already active");
    var previousQueue = this.queueMutation, finishRegister;
    var registerMutation = new Promise(function(resolve) { finishRegister = resolve; });
    this.phoneMutation = registerMutation; this.mutations++;
    try {
      if (previousQueue) await previousQueue;
      if (this.closed) throw Error("Remote backup closed");
      return await this.phone.register(jobId, body);
    } finally {this.mutations--; if(this.phoneMutation === registerMutation) this.phoneMutation = null; finishRegister();}
  }
  if (action !== "claim" && action !== "enqueue") return this.phone[action](jobId, body, readAt);
  if (this.queueEditing && this.queueMutation) await this.queueMutation;
  var self = this, commands = this.commands, queueMutation = this.queueMutation, finishMutation;
  if (this.mutations || this.phone.live()) throw Error("A phone upload or library change is already active");
  this.phoneMutation = new Promise(function (resolve) { finishMutation = resolve; });
  this.mutations++; this.cancel();
  try {
    if (this.busy) await this.busy;
    await commands;
    if (queueMutation) await queueMutation;
    await this.refreshWifi();
    if (!this.worker.data.account || !this.worker.data.account.email) {
      if (!this.wifi.eligible) throw Error("Connect car to Wi-Fi once to verify the linked Google account");
      var info = await this.google.about();
      if (info.email && this.worker.data.account) {this.worker.data.account.email=info.email;await this.worker.save();}
    }
    return await self.phone[action](body);
  } finally {this.mutations--; this.phoneMutation = null; finishMutation();}
};
BackupService.prototype.context = function () {
  var self = this, c = this.options.context(), generation = this.wifiGeneration;
  c.network = this.wifi;
  c.viewerConnected = function () { return self.viewerConnected(); };
  c.uploadPermitted = function () {
    var allowed = !self.recordingEnabled && generation === self.wifiGeneration && self.uploadAllowed();
    if (allowed) self.uploadGranted = true;
    return allowed;
  };
  return c;
};
BackupService.prototype.tick = async function () {
  if (this.closed || this.busy || this.mutations || !this.hasWork()) return;
  var self = this;
  this.busy = (async function () {
    var generation = self.wifiGeneration;
    await self.refreshWifi();
    if (self.closed || self.recordingEnabled || generation !== self.wifiGeneration) return;
    await self.worker.tick(self.context());
  })().catch(function () {
    self.message = "Remote backup unavailable; local recording unchanged";
  });
  try {
    await this.busy;
  } finally {
    this.busy = null;
  }
};
BackupService.prototype.withLibraryMutation = async function (fn) {
  var phoneMutation = this.phoneMutation;
  this.mutations++;
  try {
    if (phoneMutation) await phoneMutation;
    this.cancel();
    if (this.busy) await this.busy;
    return await fn();
  } finally {
    if (this.worker) {
      this.worker.scanAt = 0;
      this.worker.hashes.clear();
      this.worker.verifiedThisRun.clear();
      this.worker.retryAt = 0;
    }
    this.mutations--;
  }
};
BackupService.prototype.refreshWifi = async function () {
  if (this.recordingEnabled) return;
  var generation = this.wifiGeneration;
  this.wifiProbeCount++;
  var network = await this.network.snapshot();
  if (!this.closed && generation === this.wifiGeneration) this.wifi = network;
};
BackupService.prototype.hasWork = function () {
  if (this.recordingEnabled) return false;
  var data = this.worker && this.worker.data;
  return !!(data && data.settings.backupMethod !== "mobile" && (this.google.setupStatus() || (data.account &&
    (data.settings.autoUpload || (this.phone && this.phone.live()) ||
     data.queue.some(function (r) {return r.manual && !r.excluded && !r.done;})))));
};
BackupService.prototype.wakeAfter = function (promise) {
  var self = this;
  return promise.then(function (value) {self.schedule(); return value;},
    function (error) {self.schedule(); throw error;});
};
BackupService.prototype.start = function () {
  this.started = true;
  this.schedule();
};
BackupService.prototype.schedule = function () {
  if (!this.started || this.closed || this.loopRunning || this.recordingEnabled) return;
  if (!this.hasWork()) {
    clearTimeout(this.timer); this.timer = null;
    clearInterval(this.speedTimer); this.speedTimer = null;
    this.wifi = {eligible:false, checked:false};
    this.worker.clearRate();
    this.worker.view.pending = false;
    this.worker.view.storageFull = false;
    this.worker.view.state = this.worker.data.account ? "Remote backup off" : "Setup Remote Backup";
    return;
  }
  var self = this;
  if (!this.speedTimer) {
    this.sampleUploadPermission();
    this.speedTimer = setInterval(function () {self.sampleUploadPermission();}, 250);
    if (this.speedTimer.unref) this.speedTimer.unref();
  }
  if (this.timer) return;
  var s = this.status();
  this.timer = setTimeout(async function () {
    self.timer = null;
    self.loopRunning = true;
    try {await self.tick();}
    finally {self.loopRunning = false; self.schedule();}
  }, s.pending && /^(Uploading|Verifying)$/.test(s.state) ? 20 : 1000);
  if (this.timer.unref) this.timer.unref();
};
BackupService.prototype.cancel = function () {
  if (this.worker) this.worker.cancel();
  if (this.transport.cancel) this.transport.cancel();
};
BackupService.prototype.close = async function () {
  this.closed = true;
  clearTimeout(this.timer);
  clearInterval(this.speedTimer);
  this.cancel();
  if (this.worker) this.worker.close();
  this.transport.close();
  this.network.close();
  if (this.busy) await this.busy;
  await this.commands;
  if (this.queueMutation) await this.queueMutation;
  if (this.phoneMutation) await this.phoneMutation;
};
module.exports = { BackupService: BackupService, validateDeviceClient: validateDeviceClient };
