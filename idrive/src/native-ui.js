"use strict";
var crypto = require("crypto"),
  fs = require("fs"),
  path = require("path"),
  qr = require("./qr");
const healthDisplay=require('./health-display');
var ROWS = [
  "HOME_HEALTH",
  "HOME_ALL",
  "HOME_FRONT",
  "HOME_REAR",
  "HOME_REMOTE",
  "HOME_LEFT",
  "HOME_RIGHT",
  "HOME_AUTO",
  "HOME_DELETE",
];
function UI(o) {
  this.rhmi = o.rhmi;
  this.displayTimeZone = o.displayTimeZone || null;
  this.onboarding = o.onboarding || null;
  this.noticeHandled = false;
  this.report = o.report || function(e){console.error(String(e.message||e));};
  this.recording = o.recording;
  this.display = o.display;
  this.entry = o.entry;
  this.chime=o.chime;
  this.homeWidget=o.homeWidget || null;
  this.page = "home";
  this.nativePage = null;
  this.visible = false;
  this.closed = false;
  this.listeners = [];
  this.cache = {};
  this.rendering = null;
  this.renderAgain = false;
  this.paintedPhonePhase = null;
  this.localWifi=false;
  this.continuousPhone=false;
  try {if(this.recording && this.recording.continuousPhone)this.continuousPhone=this.recording.continuousPhone();}
  catch(e){this.report(e);}
  this.visit = null;
  this.healthSection = 0;
  this.drivePage = 0;
  this.qrUrl = "";
  this.externalQr = false;
  this.nativeQr = false;
  this.preferExternalQr = o.preferExternalQr === true;
  this.message = "";
  this.backupUI = new (require("./remote-backup-ui").RemoteBackupUI)(this);
  this.recordedDrivesUI = new(require("./recorded-drives-ui").RecordedDrivesUI)(this);
  this.devicesUI=new(require("./saved-phones-ui").SavedPhonesUI)(this,"PAIRED_DEVICES","DEV");
  this.savedPhonesUI=new(require("./saved-phones-ui").SavedPhonesUI)(this);
  this.playbackUI=new(require("./parked-recordings").ParkedRecordings)(this);
  this.nowMs = o.nowMs || Date.now;
  this.monotonicMs=o.monotonicMs||function(){const t=process.hrtime();return t[0]*1000+t[1]/1000000;};
  this.deleteNoticeId = null;
  this.deleteNoticeVolumeToken = null;
}
UI.prototype.clearDeleteNotice = function () {
  this.deleteNoticeId = null;
  this.deleteNoticeVolumeToken = null;
};
UI.prototype.component = function (n) {
  if ((this.page === "usb" || this.page === "delete-confirm" || this.page === "usb-help" || this.page === "usb-speed") && /^HOME_/.test(n))
    return this.rhmi.getByName("USB_" + n.slice(5));
  if ((this.page === "connect" || this.page === "settings") && /^HOME_/.test(n)) {
    var aliases = { HOME_STATUS: "STATUS", HOME_TITLE: "TITLE", HOME_AUTO: "BACK" };
    if (this.page === "connect") aliases.HOME_QR = "QR";
    else aliases.HOME_FRONT = "FORGET";
    return aliases[n] ? this.rhmi.getByName((this.page === "connect" ? "PHONE_" : "ABOUT_") + aliases[n]) : null;
  }
  return this.rhmi.getByName(n);
};
function canOpenRecordings(desk,intent){
  const t=process.hrtime(),age=t[0]*1000000+Math.floor(t[1]/1000)-desk.heartbeatMonotonicUs;
  return age>=0&&age<1800000&&!!desk.drive&&!desk.activeId&&!desk.finalizing&&!desk.deleting&&!desk.recovering&&!desk.testingSpeed&&desk.recordingEnabled===false&&intent.continuous!==true;
}
UI.prototype.listen = function (em, event, fn) {
  if (em && em.on) {
    em.on(event, fn);
    this.listeners.push([em, event, fn]);
  }
};
UI.prototype.desk = function () {
  return this.recording
    ? this.recording.read()
    : { state: "Recorder unavailable", drives: [] };
};
UI.prototype.intent = function () {
  return this.recording ? this.recording.intent() : {};
};
UI.prototype.update = function (p) {
  if (this.recording) this.recording.update(p);
};
UI.prototype.revoke = function () {
  this.paintedPhonePhase = null;
  this.playbackUI.leave();
  if (this.visit)
    this.update({
      transfer: { visit: this.visit, visible: false, heartbeat: Date.now() },
    });
  this.localWifi=false;
  this.visit = null;
  this.qrUrl = "";
  this.externalQr = false;
  this.nativeQr = false;
  if (this.display) this.display.hide();
};
UI.prototype.beat = function () {
  if(this.visible&&!this.closed)this.playbackUI.beat();
  if (this.visible && this.page === "connect" && this.visit && !this.closed)
    this.update({
      transfer: { visit: this.visit, visible: true, localWifi:this.localWifi===true, heartbeat: Date.now() },
    });
};
UI.prototype.text = async function (n, value) {
  var c = this.component(n);
  if (c && c.setValue && this.cache[n] !== String(value)) {
    const pairingPreview=this.page==="connect"&&(n==="HOME_STATUS"||n==="PHONE_TAILSCALE_STATUS");
    await c.setValue(0,pairingPreview?"Description":"Text",String(value),"Text");
    this.cache[n] = String(value);
  }
};
UI.prototype.initialize = async function () {
  var self = this;
  this.backupUI.initialize();
  this.recordedDrivesUI.initialize();
  this.playbackUI.bind();
  for (const [name,transport] of [["DISCONNECT_CAR","car"],["DISCONNECT_TAIL","tailnet"]]) {
    this.listen(this.component(name),"action",function(){
      const handle=self.cache[name+".handle"];
      if (self.closed || !self.visible || self.page!=="connect" || !handle) return;
      self.update({disconnectDevice:{id:crypto.randomBytes(16).toString("hex"),transport:transport,handle:handle}});
    });
  }
  this.listen(this.component("PHONE_CONTINUOUS"),"change",function(e){
    if(!self.visible || self.page!=="connect" || !self.visit || !e || !self.recording)return;
    try {self.recording.setContinuousPhone(e.selected===true,self.localWifi);self.continuousPhone=e.selected===true;self.message="";}
    catch(error){self.report(error);self.message="Could not save continuous phone connection.";}
    self.cache.continuousPhoneChecked=null;
    self.render().catch(self.report);
  });
  this.listen(this.component("PHONE_LOCAL_WIFI"),"change",function(e){
    if(!self.visible || self.page!=="connect" || !self.visit || !e)return;
    try {
      if(self.recording&&self.recording.setVisitWifi)self.recording.setVisitWifi(self.visit,e.selected===true);
      if(self.continuousPhone)self.recording.setContinuousPhone(true,e.selected===true);
    }catch(error){self.report(error);self.message="Could not save Wi-Fi setting.";self.cache.localChecked=null;self.render().catch(self.report);return;}
    self.localWifi=e.selected===true;
    self.beat();self.render().catch(self.report);
  });
  this.listen(this.component("PHONE_TAILSCALE"),"change",function(e){
    if(!self.visible || self.page!=="connect" || !self.visit || !e || !self.recording || !self.recording.setTailscaleEnabled)return;
    try {self.recording.setTailscaleEnabled(e.selected===true);self.message="";}
    catch(error){self.report(error);self.message="Could not save Tailscale setting.";}
    self.cache.tailscaleChecked=null;
    self.render().catch(self.report);
  });
  this.listen(this.component("ABOUT_RECORDING_SLEEP"), "change", function (event) {
    if (self.closed || !self.visible || self.nativePage !== "ABOUT" ||
        !event || typeof event.selected !== "boolean" || !self.recording ||
        self.cache.recordingSleepChecked === event.selected) return;
    try {
      self.recording.setSleepRecording(event.selected);
      self.message="";
    } catch (e) {
      self.report(e);
      self.message="Could not save recording sleep setting.";
    }
    self.cache.recordingSleepChecked=null;
    self.render().catch(self.report);
  });
  this.listen(this.component("ABOUT_WIDGET_TAP"), "action", function () {
    if (!self.visible || self.nativePage !== "ABOUT" || !self.homeWidget) return;
    try {
      if(self.homeWidget.refreshTapPreference)self.homeWidget.refreshTapPreference();
      self.homeWidget.setLockOnTap(!self.homeWidget.lockOnTap); self.message="";
    }
    catch (e) { self.report(e); self.message="Could not save widget setting."; }
    self.render().catch(self.report);
  });
  this.listen(this.component("HEALTH_SECTION"),"action",e=>{
    if(this.closed||!this.visible||this.page!=="health"||this.nativePage!=="RECORDING_HEALTH")return;
    if(!e||!Number.isInteger(e.row)||e.row<0||e.row>=healthDisplay.sections.length)return;
    this.healthSection=e.row;
    this.cache["HEALTH_SECTION.selected"]=e.row;
    this.render().catch(this.report);
  });
  this.listen(this.component("HEALTH_HISTORY"),"action",()=>{
    if(!this.visible||this.page!=="health"||this.nativePage!=="RECORDING_HEALTH")return;
    const d=this.desk();
    if(!d.drive||!d.volumeToken||d.capturePressure||d.testingSpeed||d.deleting)return;
    this.recordedDrivesUI.open().catch(this.report);
  });
  this.listen(this.component("HEALTH_BACK"),"action",()=>{
    if(this.visible&&this.page==="health"&&this.nativePage==="RECORDING_HEALTH")this.back().catch(this.report);
  });
  this.listen(this.component("HUB_PAIR"),"action",()=>this.enterPairing().catch(this.report));
  for(const [name,page,state] of [["HUB_DEVICES","devices","PAIRED_DEVICES"],["HUB_TAIL","tailDetail","TAILNET_DETAIL"],["HUB_RATE","rateDetail","RATE_DETAIL"]]){
    this.listen(this.component(name),"action",async ()=>{
      if(this.page!=="phoneHub"||!this.visible)return;
      try{if(page==="devices"){this.devicesUI.reset();this.message="";}await this.openNativePage(page,state);await this.render();}catch(e){this.report(e);}
    });
  }
  this.listen(this.component("TAILNET_CHECK"),"change",async e=>{
    if(this.page!=="tailDetail"||!this.visible||!e||typeof e.selected!=="boolean")return;
    try{this.recording.setTailscaleEnabled(e.selected);await this.render();}catch(err){this.report(err);}
  });
  this.savedPhonesUI.bind();this.devicesUI.bind();
  ["PHONE_BACK", "ABOUT_BACK"].forEach(function (name) {
    self.listen(self.component(name), "action", function () {
      if (self.nativePage === (name === "PHONE_BACK" ? "CONNECT_PHONE" : "ABOUT") && self.visible)
        self.back().catch(self.report);
    });
  });
  ["CONNECT_PHONE", "ABOUT"].forEach(function (name) {
    self.listen(self.component(name), "visible", function (e) {
      if (self.nativePage !== name || !e) return;
      if (e.visible) { self.visible = true; return; }
      self.nativePage = null; self.visible = false; self.page = "home";
      self.cache = {}; self.revoke();
    });
  });
  ROWS.forEach(function (row) {
    if(row!=="HOME_HEALTH")self.listen(self.component("USB_" + row.slice(5)), "action", function () {
      if (self.nativePage !== "USB_STORAGE" || self.recordedDrivesUI.active || !self.visible) return;
      Promise.resolve(row === "HOME_AUTO" ? self.back() : self.press(row, true)).catch(self.report);
    });
    self.listen(self.component(row), "action", function () {
      Promise.resolve(
        row === "HOME_AUTO" ? self.back() : self.press(row)
      ).catch(function (e) {
        self.report(e);
        self.message = row === "HOME_REMOTE" ? "Remote Backup could not open" : e.message;
      });
    });
  });
  this.listen(this.component("HOME"), "visible", function (e) {
    self.visible = !!(e && e.visible);
    if (!self.visible && (self.nativePage || self.backupUI.active || self.recordedDrivesUI.active)) { self.visible=true; return; }
    if (!self.visible) {
      self.revoke();
      self.clearDeleteNotice();
      self.page = "home";
    }
  });
  this.listen(this.rhmi, "applicationStackChanged", function (stack) {
    if (stack && Object.prototype.hasOwnProperty.call(stack, "ROOT_APP"))
      self.seenRoot = true;
    if (!self.seenRoot) return;
    var h = self.component("HOME"),
      id = h.getId(),
      roots = stack && Array.isArray(stack.ROOT_APP) ? stack.ROOT_APP : [];
    var hub=self.component("PHONE_HUB");
    if(hub && hub.getId && String(roots[roots.length-1])===String(hub.getId()) && String(hub.getId())!==String(id)){
      if(self.page!=="phoneHub"){self.revoke();self.cache={};}
      self.nativePage="PHONE_HUB";self.page="phoneHub";self.visible=true;self.render().catch(self.report);return;
    }
    var gallery = self.component("PARKED_RECORDINGS");
    if(self.playbackUI.active && self.nativePage === "PARKED_VIDEO" && gallery &&
        String(roots[roots.length-1]) === String(gallery.getId())){
      self.nativePage="PARKED_RECORDINGS";self.visible=true;self.playbackUI.resetClip();self.playbackUI.beat();
      self.render().catch(self.report);return;
    }
    const health=self.component("RECORDING_HEALTH");
    if(health&&health.getId&&String(health.getId())!==String(id)&&
       String(roots[roots.length-1])===String(health.getId())){
      if(self.nativePage!=="RECORDING_HEALTH")self.cache={};
      self.recordedDrivesUI.active=false;self.nativePage="RECORDING_HEALTH";
      self.page="health";self.visible=true;self.render().catch(self.report);return;
    }
    var usb = self.component("USB_STORAGE");
    if (usb && String(roots[roots.length - 1]) === String(usb.getId())) {
      if (self.nativePage !== "USB_STORAGE" || self.recordedDrivesUI.active) self.cache = {};
      self.recordedDrivesUI.active = false;
      self.backupUI.active = false;
      self.nativePage = "USB_STORAGE";
      if (self.page !== "delete-confirm" && self.page !== "usb-help" && self.page !== "usb-speed") self.page = "usb";
      self.visible = true;
      return;
    }
    if (String(roots[roots.length - 1]) === String(id)) self.visible = true;
    // The hardware Back control pops native states without invoking our Back
    // buttons. Release submenu ownership when the home state is on top.
    if (String(roots[roots.length - 1]) === String(id) &&
        (self.nativePage || self.backupUI.active || self.recordedDrivesUI.active)) {
      self.nativePage = null;
      self.revoke();
      self.backupUI.active = false;
      self.recordedDrivesUI.active = false;
      self.page = "home";
      self.cache = {};
      self.visible = true;
    }
    if (self.nativePage && roots.some(function (x) { return String(x) === String(self.component(self.nativePage).getId()); })) { self.visible = true; return; }
    if (self.backupUI.active) {
      var backupPage = ["REMOTE_BACKUP", "REMOTE_BACKUP_SETUP"].filter(function (n) {
        var c = self.component(n); return c && String(c.getId()) === String(roots[roots.length - 1]);
      })[0];
      if (backupPage) {
        var nextPage = backupPage === "REMOTE_BACKUP_SETUP" ? "account" : "backup";
        if (self.backupUI.page !== nextPage) { self.backupUI.page = nextPage; self.backupUI.cache = {}; }
        self.visible = true;
        return;
      }
    }
    if((self.backupUI.active || self.recordedDrivesUI.active) && roots.some(function(x){return ["REMOTE_BACKUP","REMOTE_BACKUP_SETUP","RECORDED_DRIVES"].some(function(n){var c=self.component(n);return c&&String(c.getId())===String(x);});})) {self.visible=true;return;}
    if (
      !roots.some(function (x) {
        return String(x) === String(id);
      })
    ) {
      self.visible = false;
      self.nativePage = null;
      self.backupUI.active=false;self.recordedDrivesUI.active=false;
      self.revoke();
      self.clearDeleteNotice();
      self.page = "home";
    }
  });
  var home = this.component("HOME");
  if (home.updateResources) await home.updateResources();
  await this.rhmi.mapEntryState(this.entry, home);
  await this.render();
};
UI.prototype.showRecordingAlert = async function (notice) {
  if(this.closed)return;
  var expiresAt=Date.now()+1800;
  var overlay=this.component('RECORDING_ALERT'),text=this.component('RECORDING_ALERT_TEXT');
  if(!overlay||!text||!text.setValue)throw Error('Recording notification overlay unavailable');
  if(overlay.updateResources)await overlay.updateResources();
  await text.setValue(0,'Description_Text',notice.message,'Text');
  if(this.closed||notice.kind!=='test'&&this.intent().continuous===false)return;
  if(Date.now()>expiresAt)throw Error('Recording notification expired');
  await this.rhmi.openState('RECORDING_ALERT');
  if(this.chime && !this.chiming && (notice.kind==='interrupted'||notice.kind==='degraded'||notice.kind==='test')){
    var self=this;this.chiming=true;
    Promise.resolve().then(this.chime).then(function(){self.chiming=false;},function(e){self.chiming=false;self.report(e);});
  }
};
UI.prototype.openMenu = async function () {
  if (this.closed) return;
  this.clearDeleteNotice();
  this.backupUI.active=false;this.recordedDrivesUI.active=false;
  this.revoke();
  this.page = "home";
  this.nativePage = null;
  if(this.onboarding&&!this.noticeHandled){try{if(this.onboarding.pending())this.page="welcome";}catch(e){this.report(e);this.page="welcome";}}
  await this.rhmi.mapEntryState(this.entry, this.component("HOME"));
  try {
    await this.rhmi.openEntryState(this.entry);
  } catch (e) {
    if (!/INVALID_UUID/.test(e.message)) throw e;
  }
  await this.rhmi.openState("HOME");
  this.visible = true;
  await this.render();
};
UI.prototype.press = async function (row, nativeUsb) {
  if (this.closed || !this.visible || this.nativePage && !(this.nativePage === "USB_STORAGE" && nativeUsb) || (this.backupUI && this.backupUI.active || this.recordedDrivesUI && this.recordedDrivesUI.active)) return;
  var desk = this.desk(),
    intent = this.intent();
  if (desk.setupPending && (this.page === "home" && (row === "HOME_LEFT" || row === "HOME_ALL" && intent.continuous !== true) || this.page === "usb" && row === "HOME_DELETE" || this.page === "delete-confirm" && row === "HOME_ALL")) {
    this.message = desk.state || "Recorder setup pending";
    await this.render();
    return;
  }
  if(this.page==="welcome"){if(row==="HOME_ALL"){try{this.onboarding.acknowledge();}catch(e){this.report(e);}this.noticeHandled=true;this.page="home";await this.render();}return;}
  if (this.page === "home") {
    if(row==="HOME_HEALTH"){this.healthSection=0;await this.openNativePage("health","RECORDING_HEALTH");await this.render();return;}
    if (row === "HOME_ALL") {
      if (!desk.drive && intent.continuous !== true)
        this.message = "Connect a writable USB drive before recording.";
      else {
        this.message = "";
        this.update({ continuous: intent.continuous !== true });
      }
    }
    else if (row === "HOME_FRONT") {if(canOpenRecordings(desk,intent))await this.playbackUI.enter();
      else {this.message=!desk.drive?"Connect a USB drive.":intent.continuous?"Pause recording to browse.":"Waiting for the recorder to finish saving.";await this.render();}
      return;}
    else if (row === "HOME_REAR") {
      this.clearDeleteNotice();
      this.drivePage = 0;
      await this.openNativePage("usb", "USB_STORAGE");
    } else if (row === "HOME_LEFT") {
      await this.openNativePage("phoneHub","PHONE_HUB");
    }
    else if (row === "HOME_REMOTE") {this.revoke();await this.backupUI.open();return;}
    else if (row === "HOME_RIGHT") {this.savedPhonesUI.reset();this.message="";await this.openNativePage("settings", "ABOUT");}
  } else if (this.page === "delete-confirm") {
    if(row === "HOME_ALL"){
      if(!desk.drive||desk.drive.mount!==this.deleteVolume){this.message="The selected USB drive changed. Nothing deleted.";this.page="usb";}
      else {this.revoke();var deleteId=crypto.randomBytes(16).toString('hex');this.deleteNoticeId=deleteId;this.deleteNoticeVolumeToken=this.deleteVolumeToken;this.update({continuous:false,deleteAll:{id:deleteId,volume:this.deleteVolume,volumeToken:this.deleteVolumeToken,confirmed:true}});this.message="";this.page="usb";}
    }else if(row === "HOME_FRONT"){this.page="usb";this.message="";}
  } else if (this.page === "usb") {
    if (row === "HOME_RIGHT") {
      this.page = "usb-help";
      this.message = "";
      await this.render();
      return;
    }
    if (row === "HOME_LEFT" && desk.drive) {
      this.page="usb-speed";
      this.speedVolume=desk.volumeToken;
      this.speedId=null;
      if (intent.continuous || !desk.safeToRemove || desk.testingSpeed || !desk.volumeToken) {
        this.message = "Pause recording and wait for USB writes before testing.";
      } else {
        this.message = "";
        this.speedId=crypto.randomBytes(16).toString("hex");
        this.speedStarted=this.nowMs();
        try{this.update({usbSpeedTest:{id:this.speedId,volumeToken:desk.volumeToken}});}
        catch(e){this.speedId=null;this.message="Could not start speed test.";this.report(e);}
      }
      await this.render();
      return;
    }
    if(row === "HOME_REMOTE")return;
    if(row === "HOME_DELETE" && desk.drive){this.clearDeleteNotice();this.deleteVolume=desk.drive.mount;this.deleteVolumeToken=desk.volumeToken;this.page="delete-confirm";this.message="";await this.render();return;}
    var i = ["HOME_ALL", "HOME_FRONT"].indexOf(row),
      drives = desk.drives || [];
    if (i >= 0 && drives[this.drivePage * 2 + i]) {
      var target = drives[this.drivePage * 2 + i].mount,
        current = desk.drive && desk.drive.mount;
      if (
        current &&
        target !== current &&
        (desk.activeId || desk.state === "Recording")
      )
        this.message =
          "Cannot disconnect the drive while a recording is saving.";
      else {
        this.message = "";
        this.update({ volume: target });
      }
    }
    else if (row === "HOME_REAR")
      this.drivePage =
        (this.drivePage + 1) % Math.max(1, Math.ceil(drives.length / 2));
  } else if (this.page === "connect" && row === "HOME_ALL") {
    this.revoke();
    this.page = "home";
  }
  await this.render();
};
UI.prototype.enterPairing = async function(){
  if(this.page!=="phoneHub"||!this.visible)return;
      if(!this.desk().drive)return;
      this.revoke();
      if(this.recording&&this.recording.continuousPhone)this.continuousPhone=this.recording.continuousPhone();
      if(this.continuousPhone && this.recording.continuousPhoneLocal)this.localWifi=this.recording.continuousPhoneLocal();
      this.visit = crypto.randomBytes(16).toString("hex");
      await this.openNativePage("connect", "CONNECT_PHONE");
      this.beat();
  await this.render();
};
UI.prototype.back = async function () {
  if(this.closed || !this.visible || (this.backupUI && this.backupUI.active || this.recordedDrivesUI && this.recordedDrivesUI.active))return;
  if(["connect","tailDetail","rateDetail","devices"].includes(this.page)){this.revoke();await this.openNativePage("phoneHub","PHONE_HUB");await this.render();return;}
  if (this.page === "usb-help" || this.page === "usb-speed") {
    this.message="";this.page = "usb";
    await this.render();
    return;
  }
  this.clearDeleteNotice();
  this.revoke();
  this.page = "home";
  if (this.nativePage) { this.nativePage = null; this.cache = {}; await this.rhmi.openState("HOME"); }
  await this.render();
};
UI.prototype.openNativePage = async function (page, state) {
  this.page = page;
  this.nativePage = state;
  this.cache = {};
  try {
    var c = this.component(state);
    if(state==="CONNECT_PHONE" && this.rhmi.flush){
      const items=this.rhmi.getUiDescription().containers[500].components;
      for(const id of Object.keys(items)){
        const el=this.component(items[id].name);
        try{if(el&&el.updateResources)await el.updateResources();await this.rhmi.flush();}
        catch(e){this.report(new Error(items[id].name+": "+String(e.message).slice(0,1200)));}
      }
    }else if (c && c.updateResources) await c.updateResources();
    await this.rhmi.openState(state);
    this.visible = true;
  } catch (e) {
    this.nativePage = null; this.page = "home"; this.cache = {}; this.revoke();
    throw e;
  }
};
function bytes(n) {
  if (typeof n !== "number" || !isFinite(n)) return "Unknown";
  if (n < 1024) return n + " B";
  var units = ["KiB", "MiB", "GiB", "TiB"],
    i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < 3);
  return n.toFixed(1) + " " + units[i];
}
function speedVerdict(test) {
  if(test.result==="headroom")return "Fast enough for recording in this test";
  if(test.result==="slow")return "Too slow for recording";
  return "Not recommended for recording";
}
function speedTestStatus(desk) {
  var test = desk.usbSpeedTest;
  if (desk.testingSpeed) {
    var progress=desk.speedTestProgress&&Number.isFinite(desk.speedTestProgress.progress) ?
      Math.round(Math.max(0,Math.min(1,desk.speedTestProgress.progress))*100) : 0;
    return "Testing USB speed · "+progress+"% · Do not disconnect";
  }
  if (!test) return "";
  if (test.error) return test.error;
  return speedVerdict(test) + " · " + test.mbps + " MB/s\nLongest flush: " + (test.worstFlushMs/1000).toFixed(1) + " s";
}
function backupActivity(backup) {
  if (!backup) return "";
  if (backup.state === "Waiting until the car is stationary") return "Remote Backup waiting";
  if (backup.phone && backup.phone.active) return "Remote Backup via phone";
  if (backup.state === "Uploading" || backup.diagnosticPhase === "uploading") return "Remote Backup uploading";
  if (backup.state === "Verifying" || backup.diagnosticPhase === "verifying") return "Remote Backup verifying";
  if (backup.pending) return "Remote Backup queued";
  return "";
}
UI.prototype.render = function () {
  if (this.closed) return Promise.resolve();
  if (this.rendering) { this.renderAgain = true; return this.rendering; }
  var self = this;
  this.rendering = (async function () {
    try {
      do {
        self.renderAgain = false;
        await self.renderPage();
      } while (self.renderAgain && !self.closed);
    } finally { self.rendering = null; }
  })();
  return this.rendering;
};
UI.prototype.phoneTransfer = function (desk) {
  var transfer = desk.transfer || {};
  return transfer.visit && transfer.visit !== this.visit ? {} : transfer;
};
var cpuAdvice="Playback and downloads while recording\nmay increase iDrive CPU usage.";
UI.prototype.firstPhoneAdvice = function(transfer){
  var key=transfer.phoneNoticeKey,handle=transfer.sessionHandle;
  if(!handle||!transfer.paired||transfer.clientKind==="browser"||!key||
      !/^[a-f0-9]{32}$/.test(key)||/^(failed|disconnected)$/.test(transfer.connectionPhase))return null;
  if(!this.phoneAdvice||this.phoneAdvice.handle!==handle){
    var dir=this.recording&&this.recording.preferenceDirectory,show=true;
    try{if(dir)show=require('./recording-preference').phoneAdvice(dir,process.getuid(),key,false);}
    catch(e){this.report(e);}
    this.phoneAdvice={handle:handle,key:key,show:show,dir:dir};
  }
  return this.phoneAdvice.show?this.phoneAdvice:null;
};
UI.prototype.paintConnection = async function (transfer, tail, backup, advice) {
  const local = transfer.paired && transfer.sessionHandle;
  const remote = tail.browserConnected && tail.sessionHandle;
  const active = !!(local || remote);
  const name = transfer.clientKind === "phone" ? "Phone" : transfer.clientKind === "browser" ? "Browser" : "Device";
  const lines = [];
  if (local) {
    if(advice)lines.push(cpuAdvice);
    lines.push(name + (transfer.connectionPhase === "disconnected" ? " inactive" : " connected"));
    if (transfer.connectionPhase === "loading") lines.push("Loading recordings…");
    else if (transfer.connectionPhase === "failed") lines.push("Player setup failed");
  }
  if (remote) lines.push("Tailscale browser connected");
  function speed(traffic, label) {
    if (traffic) lines.push(label + " · " + (traffic.bytesPerSecond/1048576).toFixed(1) + " MiB/s");
  }
  if (local) speed(transfer.viewerTraffic,"Transferring to " + name.toLowerCase());
  if (remote) speed(tail.viewerTraffic,"Transferring to browser");
  if (transfer.phoneGoogleBackup || (backup.phone && backup.phone.active)) lines.push("Google Drive backup via phone");
  else if (backup.state === "Uploading" || backup.diagnosticPhase === "uploading")
    lines.push("Google Drive backup via car" + (backup.bytesPerSecond ? " · " + (backup.bytesPerSecond/1048576).toFixed(1) + " MiB/s" : ""));
  else if (backup.diagnosticPhase === "verifying") lines.push("Verifying Google Drive backup");
  if (local && !remote && !transfer.viewerTraffic && lines.length === 1 && transfer.connectionPhase === "connected")
    lines.push("No transfer in progress");
  const detail = lines.join("\n"), pane = this.component("SESSION_ACTIVITY");
  if (pane && pane.setValue && this.cache.sessionDetail !== detail) {
    await pane.setValue(0,"Description",detail,"Text"); this.cache.sessionDetail=detail;
  }
  const row = this.component("PAIR_SHOW");
  if (row && row.setProperty && this.cache.sessionPane !== active) {
    await row.setProperty("Preview",active ? 532 : 509,"UInt"); this.cache.sessionPane=active;
  }
  await this.text("PAIR_SHOW", active ? "Connected device" + (local && remote ? "s" : "") : "Pair a phone");
  for (const [key,handle,label] of [["DISCONNECT_CAR",local,"Disconnect "+name.toLowerCase()],["DISCONNECT_TAIL",remote,"Disconnect Tailscale browser"]]) {
    const comp=this.component(key);
    if (handle) await this.text(key,label);
    if(comp && comp.setVisible && this.cache[key+".handle"] !== handle) {
      await comp.setVisible(!!handle); this.cache[key+".handle"]=handle;
    }
  }
};
UI.prototype.nextPhonePhase = function (transfer) {
  var reported = transfer.connectionPhase || (transfer.paired ? "connected" : "waiting");
  var steps = ["connecting", "paired"];
  if (transfer.catalogStarted) steps.push("loading");
  steps.push("connected");
  var target = steps.indexOf(reported);
  if (!transfer.pairAttempt || target < 0) return reported;
  // The recorder and RHMI poll separately. Advance at most one confirmed
  // milestone per paint, and time its dwell from the RHMI write completing.
  var previous = this.paintedPhonePhase;
  if (!previous || previous.visit !== this.visit || previous.attempt !== transfer.pairAttempt)
    return steps[0];
  var current = steps.indexOf(previous.phase);
  if (current < 0 || current >= target) return reported;
  if (this.nowMs() - previous.at < 850) return previous.phase;
  return steps[current + 1];
};
UI.prototype.renderPage = async function () {
  if (this.closed) return;
  if(this.playbackUI.active){await this.playbackUI.render();return;}
  if(this.recordedDrivesUI.active){await this.recordedDrivesUI.render();return;}
  if(this.backupUI.active){await this.backupUI.render();return;}
  var desk = this.desk(),
    intent = this.intent(),
    drive = desk.drive,
    labels = { HOME_TITLE: "BimmerVision" },
    transfer = this.phoneTransfer(desk);
  if(this.page==="health"){
    const lines=healthDisplay.details(desk,this.monotonicMs(),this.healthSection);
    // Changing the menu selection during live updates steals rotary focus.
    const menu=this.component("HEALTH_SECTION"),row=this.healthSection;
    if(menu&&menu.setValue&&this.cache["HEALTH_SECTION.selected"]!==row){
      await menu.setValue("SelectedItem",row,"UInt");
      this.cache["HEALTH_SECTION.selected"]=row;
    }
    const history=this.component("HEALTH_HISTORY");
    const enabled=!!(desk.drive&&desk.volumeToken&&!desk.capturePressure&&!desk.testingSpeed&&!desk.deleting);
    if(history&&history.setEnabled&&this.cache["HEALTH_HISTORY.enabled"]!==enabled){
      await history.setEnabled(enabled);this.cache["HEALTH_HISTORY.enabled"]=enabled;
    }
    for(const key of Object.keys(lines))await this.text(key,lines[key]);
    return;
  }
  if(this.page==="devices"){
    const forget=await this.devicesUI.paint(desk);
    if(forget)await this.devicesUI.text("DEV_FORGET",forget);
    await this.devicesUI.property("DEV_FORGET","Visible",!!forget);
    await this.text("DEV_STATUS",this.message||("Tailscale browser: "+(desk.tailscale&&desk.tailscale.paired?"approved":"no active approval")));
    return;
  }
  if(["phoneHub","tailDetail","rateDetail"].includes(this.page)){
    const tail=desk.tailscale||{},on=this.recording&&this.recording.tailscaleEnabled?this.recording.tailscaleEnabled():tail.enabled===true;
    const tr=desk.transfer||{},speed=desk.recordingSpeed,dl=tr.viewerTraffic||tr.download;
    const rate=n=>(n/1048576).toFixed(1)+" MiB/s";
    const access=(on?"Access on":"Access off")+(tail.url?" · Connection available":on?" · "+(tail.error||"Waiting for connection"):"");
    const explanation = "When recording is enabled, transfer speed adapts automatically to keep recording smooth and reliable.";
    const lines=[];
    if(desk.activeId||desk.state==="Recording"){
      lines.push("While recording: "+(!speed?"checking":speed.effective?"up to "+rate(speed.effective):"uncapped"));
      lines.push(speed&&speed.usbEstimate?"USB estimate: "+rate(speed.usbEstimate):"USB estimate pending");
    }else lines.push("Recording inactive");
    lines.push(dl&&!dl.complete&&dl.endedAtMs==null&&Number.isFinite(dl.bytesPerSecond)?"Current download: "+rate(dl.bytesPerSecond):"No active download");
    if(this.page==="phoneHub"){
      const summaries={DEVICES:Array.isArray(desk.savedPhones)?desk.savedPhones.length+" saved · View or remove devices":"Saved devices unavailable",PAIR:!desk.drive?"Connect a writable recording USB to pair.":tr.phoneConnected?"Phone connected":"Open Connect Phone and scan the pairing code.",TAIL:access,RATE:[explanation].concat(lines).join("\n")};
      for(const key of Object.keys(summaries)){
        const name="PREVIEW_"+key,comp=this.component(name);
        if(comp&&comp.setValue&&this.cache[name]!==summaries[key]){await comp.setValue(0,"Description",summaries[key],"Text");this.cache[name]=summaries[key];}
      }
    }else if(this.page==="tailDetail"){
      const box=this.component("TAILNET_CHECK");
      if(box&&box.setRowSelected&&this.cache.tailOn!==on){await box.setRowSelected(0,on);this.cache.tailOn=on;}
      await this.text("TAILNET_INFO",access+(on&&tail.url?"\n"+tail.url:"")+(on?(tail.paired?"\nApproved browser can connect with this screen closed.":"\nOpen Connect Phone for the browser pairing code."):""));
    }else {
      await this.text("RATE_INFO",explanation);
      await this.text("RATE_METRICS",lines.join("\n"));
    }
    return;
  }
  var deletionNotice="";
  if(this.page==="usb" && this.deleteNoticeId && desk.volumeToken===this.deleteNoticeVolumeToken) {
    var result=desk.deleteResult;
    if(result && result.id===this.deleteNoticeId) deletionNotice=result.error || (result.deleted+" recordings erased · "+(result.locked||0)+" locked kept"+(result.retainedDependencies?" · "+result.retainedDependencies+" needed for playback":""));
    else deletionNotice="Erasing unlocked recordings…";
  }
  var enabled = intent.continuous === true,
    finishing = !desk.deleting && (desk.finalizing === true || desk.state === "Saving last video" ||
      !enabled && (desk.activeId || desk.writeInProgress === true && desk.finalizing === undefined || desk.state === "Recording")),
    videoWriting = finishing || desk.finalizing === true || desk.activeId || desk.state === "Recording" || desk.state === "Saving last video",
    writingMessage = "Do not disconnect - " + (desk.recovering ? "Recovering recording" : finishing ? "Saving last video" : "Writing to USB"),
    recordingState = finishing ? "Saving last video" :
      (desk.recovering ? "Recovering recording" : (desk.state === "Recording" || desk.activeId) ? "Recording" : (desk.state || "Recorder unavailable"));
  const live=enabled&&!finishing&&!desk.recovering&&healthDisplay.view(desk,this.monotonicMs());
  if(live)recordingState=live.label;
  if((!live||live.saving)&&this.visible && enabled && !finishing && desk.state==="Recording" && desk.activeId && !desk.error && !desk.deleting) labels.HOME_TITLE="BimmerVision   "+(Math.floor(this.nowMs()/500)%2?"○":"●")+" REC";
  if(this.page === "connect" && !drive){
    this.revoke();this.page="home";this.message="USB disconnected. Connect Phone unavailable.";
    if(this.nativePage){this.nativePage=null;this.cache={};await this.rhmi.openState("HOME");}
  }
  if(this.page==="welcome"){labels.HOME_STATUS=require("./first-run-notice").message;labels.HOME_ALL="Understood";labels.HOME_AUTO="Back";}
  else if (this.page === "home") {
    var captureLine = recordingState + (typeof desk.recordingCount === "number" && drive ? " · " + desk.recordingCount + " recordings" : "");
    var storageLine = drive ? "USB: " + bytes(drive.free) + " free · " + bytes(drive.used) + " used" :
      desk.drives && desk.drives.length ? "Select a USB drive" : "No writable USB connected";
    var activityLine = !drive ? "" : desk.testingSpeed ? "Testing USB speed · Do not disconnect" :
      desk.deleting ? "Do not disconnect - Deleting recordings" :
      (desk.writeInProgress === true || desk.writeInProgress === undefined && videoWriting) ? writingMessage :
      desk.safeToRemove === false || desk.error ? "USB error - Safe removal not confirmed" : "Safe to Remove";
    var analysis=desk.diagnosticSummary||{},diagnosticLine=analysis.likelyCause === "combined-head-unit-and-usb-pressure" ? "Diagnostic: CPU + USB write pressure" :
      analysis.likelyCause === "head-unit-cpu-pressure" ? "Diagnostic: head-unit CPU pressure" :
      analysis.likelyCause === "usb-write-pressure" ? "Diagnostic: USB write pressure" : "";
    if(desk.metrics&&desk.metrics.usbGrace&&analysis.likelyCause==="usb-write-pressure")diagnosticLine="";
    if(desk.metrics&&desk.metrics.usbGrace&&analysis.likelyCause==="combined-head-unit-and-usb-pressure")diagnosticLine="Diagnostic: head-unit CPU pressure";
    if(diagnosticLine&&Number.isFinite(analysis.queuePercent))diagnosticLine+=" · write queue "+analysis.queuePercent+"%";
    var backupLine = backupActivity(desk.backup);
    labels.HOME_STATUS = [storageLine,captureLine,activityLine,diagnosticLine,backupLine].filter(Boolean).join("\n");
    const tr = desk.transfer || {}, download = tr.viewerTraffic || tr.download, backup = desk.backup;
    const activeDownload = download && !download.complete && download.endedAtMs == null;
    const phoneStatus = tr.phoneConnected ? "BimmerVision app connected" : tr.browserConnected || desk.tailscale && desk.tailscale.browserConnected ? "Browser connected" : "No phone connected";
    const saved = Array.isArray(desk.savedPhones) ? desk.savedPhones.length : null;
    const alerts = Array.from(new Set([desk.error,desk.storageWarning,live&&live.warning,diagnosticLine,desk.resourceWarning,this.message].filter(Boolean)));
    const freeSpace = drive ? bytes(drive.free) + " free on USB" : storageLine;
    const count = drive && Number.isInteger(desk.recordingCount) ? desk.recordingCount + " recordings" : "Recording count unavailable";
    const appConnected = tr.phoneConnected === true;
    const browserConnected = tr.browserConnected === true || !!(desk.tailscale && desk.tailscale.browserConnected);
    const presence = appConnected ? (browserConnected ? "both" : "phone") : (browserConnected ? "browser" : "offline");
    const picture = "recorder-" + (recordingState === "Recording" ? "active" : "idle") + "-" + presence + ".png";
    const preview = this.component("HOME_ALL_PREVIEW");
    if (preview && preview.setValue && this.cache.recordingPicture !== picture) {
      await preview.setValue(0,"Illustration",picture,"ResourceId");
      this.cache.recordingPicture = picture;
    }
    const usbLine = drive ? bytes(drive.free) + " free" : freeSpace;
    const writeActive = drive && (desk.testingSpeed || desk.deleting || desk.writeInProgress || videoWriting);
    const action = desk.testingSpeed ? "Testing USB speed" : desk.deleting ? "Deleting recordings" :
      desk.recovering || finishing ? recordingState : "Writing to USB";
    const stateLine = writeActive && action !== recordingState ? recordingState + " · " + action : recordingState;
    const safety = writeActive ? "Do not disconnect" : activityLine;
    const inset = "\u2002\u00a0";
    const normalRows = [stateLine,count,[usbLine,safety].filter(Boolean).join(" · ")];
    const alertRows = alerts.concat([activityLine,captureLine,freeSpace,backupLine]).filter(Boolean);
    const alertPreview = this.component("RECORDING_ALERT_PREVIEW");
    const button = this.component("HOME_ALL");
    if (alerts.length && alertPreview && alertPreview.setValue) {
      const text = alertRows.map(line => inset + line).join("\n");
      if (this.cache.alertText !== text) {
        await alertPreview.setValue(0,"Description",text,"Text");
        this.cache.alertText = text;
      }
    }
    const alertMode = alerts.length > 0;
    if (button && button.setProperty && this.recordingAlertMode !== alertMode) {
      await button.setProperty("Preview",alertMode ? 1008 : 1002,"UInt");
      this.recordingAlertMode = alertMode;
    }
    var homePreviews = {
      HOME_ALL: alertMode ? alertRows.map(line => inset + line) : normalRows,
      HOME_FRONT: [drive && Number.isInteger(desk.recordingCount) ? desk.recordingCount + " recordings" : "Recording count unavailable",
        drive && Number.isInteger(desk.lockedRecordingCount) ? desk.lockedRecordingCount + " locked" : "",
        storageLine, canOpenRecordings(desk,intent) ? "Select to browse" : "Pause recording and wait for saving to finish."],
      HOME_REAR: [drive && drive.name, storageLine, activityLine, desk.storageWarning || desk.error],
      HOME_LEFT: [phoneStatus, saved === null ? "Saved devices unavailable" : saved + (saved === 1 ? " saved device" : " saved devices"),
        activeDownload ? "Downloading" + (Number.isFinite(download.bytesPerSecond) ? " · " + bytes(download.bytesPerSecond) + "/s" : "") : "No active download"],
      HOME_REMOTE: backup && backup.backupMethod === "mobile" ?
        ["Phone (Recommended)", backup.autoBackupLockedBMW ? "Locked recordings selected" : "Set up mobile backup"] :
        [backup && backup.configured ? backup.state : backup ? "Backup not configured" : "Backup status unavailable",
        backup && backup.configured && (backup.autoUpload ? "Automatic upload on" : "Automatic upload off"), backup && backup.storageFull && "Remote storage full"]
    };
    labels.HOME_ALL = enabled ? "Pause recording" : "Enable recording";
    labels.HOME_FRONT = "Recordings";
    labels.HOME_REAR = "USB storage";
    labels.HOME_REMOTE = "Remote Backup";
    labels.HOME_LEFT = "Phone & Transfers";
    labels.HOME_HEALTH = "Recording Health";
    labels.HOME_RIGHT = "Help/About";
  } else if (this.page === "delete-confirm") {
    labels.HOME_STATUS="Erase all unlocked recordings?\n"+(drive ? drive.name||drive.mount : "USB disconnected")+" · "+(desk.lockedRecordingCount==null?"Locked count unavailable":desk.lockedRecordingCount+" locked")+"\nLocked recordings are kept. This cannot be undone.";
    labels.HOME_ALL="Erase unlocked recordings";labels.HOME_FRONT="Cancel";labels.HOME_AUTO="Back";
  } else if (this.page === "usb-speed") {
    var result=desk.usbSpeedTest;
    labels.HOME_STATUS=!drive||desk.volumeToken!==this.speedVolume?"USB drive changed. Test this drive from USB storage.":
      desk.testingSpeed?speedTestStatus(desk):
      this.message || (result&&result.id===this.speedId ?
        result.error || (speedVerdict(result)+"\n"+result.mbps+" MB/s") :
        this.nowMs()-this.speedStarted>20000?"Waiting for recorder response":"Starting drive speed test…");
    if(result && result.id===this.speedId && !desk.testingSpeed && drive && desk.volumeToken===this.speedVolume && !result.error)
      {
        if(Number.isFinite(result.worstWriteMs)){
          labels.HOME_INFO1="Max write "+result.worstWriteMs+" ms · flush "+result.worstFlushMs+" ms";
          labels.HOME_INFO2=result.stallCount+" stalls ≥2 s · est. peak "+bytes(result.estimatedPeakBytes);
          labels.HOME_INFO3="Est. at 3 MB/s · "+(result.backlogRemaining?"catch-up pending":
            result.estimatedRecoveryMs==null?"no backlog":"catch-up "+result.estimatedRecoveryMs+" ms");
        }else{
          labels.HOME_INFO1="Longest flush "+result.worstFlushMs+" ms · target under 2 seconds.";
          labels.HOME_INFO2="Recommended sustained write speed: 10 MB/s or higher.";
          labels.HOME_INFO3=result.result==="headroom"?"Test passed. Check your next four-camera recording.":"Try another USB data port, then compare with a different drive.";
        }
      }
    labels.HOME_AUTO="Back";
  } else if (this.page === "usb-help") {
    labels.HOME_STATUS="Recommended filesystem: exFAT";
    labels.HOME_INFO1="Use exFAT. FAT32 is an alternative if iDrive mounts it writable.";
    labels.HOME_INFO2="Choose USB 3.0 or 3.1 with at least 10 MB/s sustained writes. USB 2.0 can work if it passes.";
    labels.HOME_INFO3="While parked, pause recording. In USB Storage select Test Drive Speed.";
    labels.HOME_INFO4="Back up before formatting. Formatting erases all files, including locked recordings and logs.";
    labels.HOME_INFO5="Drive missing? Wait for Safe to Remove, reconnect directly, or try another USB data port in your car.";
    labels.HOME_INFO6="Dropped video? Check free space, run the speed test, then compare a known-good drive on the same port.";
    labels.HOME_INFO7="If both drives struggle, check Home for head-unit CPU or memory warnings.";
    labels.HOME_INFO8="If trouble continues, save the BimmerVision-Logs folder before repairing or reformatting on a computer.";
    labels.HOME_AUTO="Back";
  } else if (this.page === "usb") {
    labels.HOME_STATUS =
      "USB storage\n" +
      (drive
        ? (drive.name || drive.mount) +
          " · " +
          bytes(drive.free) +
          " free / " +
          bytes(drive.total)
        : "Select a drive for recordings");
    var drives = desk.drives || [],
      rows = ["HOME_ALL", "HOME_FRONT"];
    for (var n = 0; n < rows.length; n++) {
      var d = drives[this.drivePage * 2 + n];
      if (d)
        labels[rows[n]] =
          (d.mount === intent.volume ? "Selected · " : "") +
          (d.name || d.mount) +
          " · " +
          bytes(d.free) +
          " free";
    }
    if (!drives.length)
      labels.HOME_STATUS +=
        "\nNo writable USB drive detected\nConnect a USB drive";

    if(drive) labels.HOME_DELETE="Erase all unlocked recordings…";
    if(drive) labels.HOME_STATUS+="\n"+(desk.recordingCount==null?"":desk.recordingCount+" recordings · ")+(desk.lockedRecordingCount==null?"Locked count unavailable · ":desk.lockedRecordingCount+" locked · ")+(desk.deleting?"Do not disconnect - Deleting recordings":desk.writeInProgress?writingMessage:desk.safeToRemove===false||desk.error?"USB error - Safe removal not confirmed":"Safe to Remove");
    if (drives.length > 2) labels.HOME_REAR = "Next drives";
    if (drive) labels.HOME_LEFT = desk.testingSpeed ? speedTestStatus(desk) : "Test Drive Speed · 90 seconds";
    if(drive){
      var filesystem = drive.filesystem === "exfat" || drive.filesystem === "texfat" ? "exFAT" : drive.filesystem;
      var link = drive.linkSpeedMbps ? drive.linkSpeedMbps + " Mb/s link" : "";
      var reserve=drive.reserveBytes>0?"Reserve "+bytes(drive.reserveBytes):"";
      if(filesystem || link || reserve) labels.HOME_STATUS += "\n" + [filesystem,link,reserve].filter(Boolean).join(" · ");
    }
    var speedStatus = speedTestStatus(desk);
    if (speedStatus) labels.HOME_STATUS += "\n" + speedStatus;
    labels.HOME_RIGHT = "USB help";
    labels.HOME_AUTO = "Back";
  } else if(this.page==="settings") {
    labels.HOME_TITLE = "Help/About";
    if (this.recording && this.recording.sleepRecording) {
      let enabled = false;
      try {enabled = this.recording.sleepRecording();}
      catch (e) {this.report(e);}
      labels.ABOUT_RECORDING_SLEEP = "Sleep 5 min after engine off";
      const checkbox = this.component("ABOUT_RECORDING_SLEEP");
      if (checkbox && checkbox.setRowSelected && this.cache.recordingSleepChecked !== enabled) {
        // Set the cache first in case RHMI echoes this programmatic update.
        this.cache.recordingSleepChecked = enabled;
        await checkbox.setRowSelected(0, enabled);
      }
    }
    if(this.homeWidget&&this.homeWidget.refreshTapPreference)this.homeWidget.refreshTapPreference();
    if (this.homeWidget) labels.ABOUT_WIDGET_TAP = "Widget tap: " + (this.homeWidget.lockOnTap ? "Lock recording" : "Open app");
    labels.HOME_FRONT = await this.savedPhonesUI.paint(desk);
    labels.HOME_STATUS="BimmerVision "+require('../package.json').version+" · GitHub: Hexphase/BimmerVision\nComputer: Visit BimmerVision.App and connect your USB drive to view footage.\nPhone: Connect Phone opens your car recordings.";
    labels.ABOUT_CREDIT="perception-receiver is a renamed copy of hmictl, IterioDev's metadata tool.";
    labels.HOME_AUTO="Back";
  } else {
    if(this.recording&&this.recording.continuousPhone)this.continuousPhone=this.recording.continuousPhone();
    if(this.recording&&this.recording.visitWifi&&this.visit)this.localWifi=this.recording.visitWifi(this.visit,this.localWifi);
    var address=this.localWifi?transfer.localAddress:(transfer.url||"").split("/?")[0];
    var checkbox=this.component("PHONE_LOCAL_WIFI");
    if(checkbox && checkbox.setRowSelected && this.cache.localChecked!==this.localWifi){
      await checkbox.setRowSelected(0,this.localWifi===true);this.cache.localChecked=this.localWifi;
    }
    var tailscale=desk.tailscale || {}, tailscaleOn=tailscale.enabled===true;
    try {if(this.recording && this.recording.tailscaleEnabled)tailscaleOn=this.recording.tailscaleEnabled();}
    catch(e){this.report(e);}
    var tailscaleBox=this.component("PHONE_TAILSCALE");
    if(tailscaleBox && tailscaleBox.setRowSelected && this.cache.tailscaleChecked!==tailscaleOn){
      await tailscaleBox.setRowSelected(0,tailscaleOn);this.cache.tailscaleChecked=tailscaleOn;
    }
    labels.PHONE_TAILSCALE_STATUS="Access off";
    if(tailscaleOn){
      labels.PHONE_TAILSCALE_STATUS=tailscale.url ? tailscale.url +
        (tailscale.code ? "\nTailscale code " + tailscale.code : tailscale.paired ? "\nBrowser approved" : "") :
        (tailscale.error || "Starting Tailscale access…");
    }
    var continuousBox=this.component("PHONE_CONTINUOUS");
    if(continuousBox && continuousBox.setRowSelected && this.cache.continuousPhoneChecked!==this.continuousPhone){
      await continuousBox.setRowSelected(0,this.continuousPhone);
      this.cache.continuousPhoneChecked=this.continuousPhone;
    }
    var advice=this.firstPhoneAdvice(transfer);
    await this.paintConnection(transfer,tailscale,desk.backup || {},advice);
    var phase = this.nextPhonePhase(transfer), phoneVisit = this.visit;
    var title = "Connect Phone", detail = address || transfer.error ||
      (this.localWifi ? "Waiting for car Wi-Fi connection" : "Starting connection…");
    if (phase === "connecting") {
      title += " · Connecting…";
      detail = "Pairing with your phone…";
    } else if (phase === "paired") {
      title += " · Connected";
      detail = "Phone paired";
    } else if (phase === "loading") {
      title += " · Loading recordings…";
      detail = "Phone connected";
    } else if (phase === "connected") {
      title += " · Connected";
      detail = "One device connected";
      if (transfer.iphoneVerification) {
        var check = transfer.iphoneVerification;
        detail = "Remember phone: " + check.slice(0, 5) + " " + check.slice(5);
      }
    } else {
      if (transfer.code) {
        title += " · Code " + transfer.code;
        detail += " · Saved phone? Tap Connect in the app";
      }
      if (phase === "failed" || phase === "disconnected") {
        detail = (phase === "failed" ? "Connection failed" : "Phone disconnected") +
          (transfer.code ? " · Scan again" : " · Reopen Connect Phone to pair again");
      }
    }
    labels.HOME_STATUS = title + "\n" + detail + "\n" +
      (this.continuousPhone ? "Saved phones can connect outside this screen" :
       this.localWifi ? "Join the same Wi-Fi · Keep this screen open" : "BMW Wi-Fi / CarPlay · Keep this screen open");
    if(advice)labels.HOME_STATUS=title+"\n"+detail+"\n"+cpuAdvice;
    if (transfer.code && address) {
      const heading = phase === "connecting" ? "Connecting…" : phase === "failed" ? "Connection failed" :
        phase === "disconnected" ? "Phone disconnected" : "Manual pairing";
      labels.HOME_STATUS = heading + "\nIP address: " + address.replace(/^https?:\/\//,"").split("/")[0] +
        "\nPairing code: " + transfer.code + "\n" +
        (this.localWifi ? "Join the same Wi-Fi." : "Join BMW Wi-Fi or CarPlay.");
    }
    labels.HOME_AUTO = "Back";
  }
  if(this.page==="home"&&desk.backup&&desk.backup.autoUpload&&desk.backup.storageFull)labels.HOME_BACKUP_WARNING="REMOTE BACKUP PAUSED -  REMOTE STORAGE FULL";
  var notice=this.message||desk.storageWarning||desk.error||deletionNotice;
  if(desk.resourceWarning && this.page==="home")labels.HOME_STATUS=desk.resourceWarning+"\n"+labels.HOME_STATUS;
  if(notice&&this.page==="settings")labels.HOME_STATUS=notice+"\n"+labels.HOME_STATUS;
  else if(notice&&this.page!=="usb-help"&&this.page!=="usb-speed")labels.HOME_STATUS+="\n"+notice;
  if (this.nativePage === "USB_STORAGE") {
    labels.HOME_TITLE = "USB storage";
    const detail = {
      HOME_REAR: "Show the next connected USB drives.",
      HOME_LEFT: speedStatus || "Measure sustained write speed. Park, pause recording and wait for writes to finish.",
      HOME_RIGHT: drive ? "Drive requirements, formatting and troubleshooting." : "No writable USB detected. Open USB help for drive requirements.",
      HOME_DELETE: "Erase unlocked recordings from the selected drive. Locked recordings are kept. Confirmation required.",
      HOME_AUTO: this.page === "usb" ? "Return to BimmerVision." : "Return to USB storage."
    };
    for (let i = 0; i < 2 && this.page === "usb"; i++) {
      const candidate = drives[this.drivePage * 2 + i];
      if (!candidate) continue;
      const selected = drive && candidate.mount === drive.mount;
      const row = rows[i];
      labels[row] = (selected ? "Selected · " : "") + (candidate.name || candidate.mount);
      detail[row] = [notice, bytes(candidate.free) + " free · " + bytes(candidate.total) + " total",
        [candidate.filesystem,candidate.linkSpeedMbps && candidate.linkSpeedMbps + " Mb/s link"].filter(Boolean).join(" · "),
        selected && desk.recordingCount != null && desk.recordingCount + " recordings" + (desk.lockedRecordingCount != null ? " · " + desk.lockedRecordingCount + " locked" : ""),
        selected && (desk.deleting ? "Deleting recordings · Keep USB connected" : desk.writeInProgress ? writingMessage : desk.safeToRemove === true ? "Safe to remove" : "Safe removal unconfirmed")
      ].filter(Boolean).join("\n");
    }
    for (const row of ["HOME_ALL","HOME_FRONT","HOME_REAR","HOME_LEFT","HOME_RIGHT","HOME_DELETE","HOME_AUTO"]) {
      const name = row + "_DETAIL", comp = this.component(name);
      const value = this.page === "usb" ? detail[row] || "" : this.page === "delete-confirm" ? "Locked recordings are kept. Erasing cannot be undone." : "";
      if (comp && comp.setValue && this.cache[name] !== value) {
        await comp.setValue(0,"Description",value,"Text");
        this.cache[name] = value;
      }
    }
  }
  if (!this.nativePage && this.page !== "home" && this.recordingAlertMode) {
    await this.component("HOME_ALL").setProperty("Preview",1002,"UInt");
    this.recordingAlertMode = false;
  }
  // HOME also hosts onboarding and confirmation prompts. Clear previews there.
  if (!this.nativePage) {
    for (const row of ["HOME_ALL","HOME_FRONT","HOME_REAR","HOME_LEFT","HOME_REMOTE"]) {
      const name = row + "_PREVIEW", comp = this.component(name);
      const detail = homePreviews ? homePreviews[row].filter(Boolean).join("\n") : "";
      if (comp && comp.setValue && this.cache[name] !== detail) {
        await comp.setValue(0,"Description",detail,"Text");
        this.cache[name] = detail;
      }
    }
  }
  var all = ["HOME_STATUS", "HOME_TITLE", "HOME_QR", "HOME_BACKUP_WARNING"].concat(ROWS);
  if(this.nativePage==="CONNECT_PHONE")all.push("PHONE_TAILSCALE_STATUS");
  if(this.nativePage==="ABOUT")all.push("ABOUT_CREDIT");
  if(this.nativePage==="ABOUT")all.push("ABOUT_WIDGET_TAP","ABOUT_RECORDING_SLEEP");
  if(this.nativePage==="USB_STORAGE")all=all.concat(["HOME_INFO1","HOME_INFO2","HOME_INFO3","HOME_INFO4","HOME_INFO5","HOME_INFO6","HOME_INFO7","HOME_INFO8"]);
  for (var j = 0; j < all.length; j++) {
    var name = all[j],
      c = this.component(name),
      value = labels[name];
    if (c && c.setVisible) await c.setVisible(value !== undefined && !((this.page === "home" || this.page === "usb" && drive && !notice) && name === "HOME_STATUS"));
    if (value !== undefined) await this.text(name, value);
    if (name === "HOME_STATUS" && phase && phoneVisit === this.visit && this.page === "connect") {
      if(advice&&advice.dir&&!advice.marked&&this.visible&&labels.HOME_STATUS.includes(cpuAdvice)){
        advice.marked=true;
        try{require('./recording-preference').phoneAdvice(advice.dir,process.getuid(),advice.key,true);}
        catch(e){this.report(e);}
      }
      var previous = this.paintedPhonePhase;
      if (!previous || previous.visit !== phoneVisit || previous.attempt !== transfer.pairAttempt || previous.phase !== phase)
        this.paintedPhonePhase = {visit:phoneVisit, attempt:transfer.pairAttempt, phase:phase, at:this.nowMs()};
    }
    if (name === "HOME_ALL" && c && c.setEnabled)
      await c.setEnabled(this.page !== "home" || !!drive);
    if(name === "HOME_FRONT" && c && c.setEnabled) await c.setEnabled(true);
    if(name === "HOME_LEFT" && c && c.setEnabled) await c.setEnabled(this.page !== "home" || !!drive);
    if(name === "HOME_DELETE" && c && c.setEnabled) await c.setEnabled(!!drive && !desk.deleting);
    if (name === "HOME_QR" && c && c.setVisible)
      await c.setVisible(this.page === "connect" && transfer.on === true && !!(this.localWifi?transfer.localUrl:transfer.url) && this.nativeQr === true);
  }
  if(this.nativePage==="USB_STORAGE"){
    var progressBar=this.component("USB_SPEED_PROGRESS"),sample=desk.speedTestProgress||{};
    var visible=(this.page==="usb"||this.page==="usb-speed"&&desk.volumeToken===this.speedVolume)&&!!drive&&desk.testingSpeed===true&&Number.isFinite(sample.progress);
    if(progressBar&&progressBar.setVisible)await progressBar.setVisible(visible);
    if(visible&&progressBar&&progressBar.setProgress)await progressBar.setProgress(Math.max(0,Math.min(1,sample.progress)));
  }
};
UI.prototype.publishQr = async function (url,componentName,resourceName) {
  var image = this.component(componentName||"HOME_QR");
  resourceName=resourceName||"pairing-qr.png";
  if (!image || !image.getResourceBundle || (componentName ? !image.setRowGraphic : !image.setValue)) return false;
  var bundle = image.getResourceBundle();
  if (!bundle || !bundle.resourceFolder || !bundle.createResourceHandles) return false;
  var file = path.join(bundle.resourceFolder, resourceName);
  fs.writeFileSync(file, qr.png(url));
  if (
    bundle.resourceTable &&
    Number.isInteger(bundle.resourceTable[resourceName]) &&
    bundle.destroyResourceHandles
  ) {
    await bundle.destroyResourceHandles([resourceName]);
    delete bundle.resourceTable[resourceName];
  }
  await bundle.createResourceHandles([resourceName]);
  if(componentName)await image.setRowGraphic(0, resourceName);
  else await image.setValue(0,"Illustration",resourceName,"ResourceId");
  if (image.setVisible) await image.setVisible(true);
  return true;
};
UI.prototype.paint = async function () {
  if (this.closed || !this.visible) return;
  if((this.backupUI && this.backupUI.active || this.recordedDrivesUI && this.recordedDrivesUI.active)){await this.render();return;}
  if (this.page === "connect" && this.visit) {
    var desk=this.desk(), transfer = this.phoneTransfer(desk);
    var occupied = transfer.paired && transfer.sessionHandle || desk.tailscale && desk.tailscale.browserConnected;
    var qrUrl=occupied ? "" : this.localWifi ? transfer.localUrl : transfer.url;
    if (qrUrl && qrUrl !== this.qrUrl) {
      var shown = false;
      this.nativeQr = false;
      this.externalQr = false;
      // Dedicated Connect Phone state owns a native image. Legacy bottom-right
      // renderer settings must not bypass that image or cache a failed draw.
      try { shown = !!(await this.publishQr(qrUrl)); } catch (e) {}
      if (shown) {
        this.nativeQr = true;
        if (this.display && this.display.hide) this.display.hide();
      } else if (this.display && this.display.draw) {
        try { shown = (await this.display.draw(qr.frame(qrUrl))) === true; }
        catch (e) { shown = false; }
        this.externalQr = shown;
      }
      if (shown) {
        this.qrUrl = qrUrl;
        if (/^QR unavailable/.test(this.message)) this.message = "";
      } else this.message = "QR unavailable — use the code above";
    } else if (qrUrl && this.externalQr && this.display && this.display.hold) {
      if ((await this.display.hold()) === false) {
        this.qrUrl = "";
        this.externalQr = false;
      }
    } else if (!qrUrl && (this.qrUrl || this.nativeQr)) {
      const preview=this.component("PHONE_QR");
      if(preview&&preview.setValue)await preview.setValue(0,"Illustration","bimmervision2.png","ResourceId");
      this.qrUrl = "";
      this.externalQr = false;
      this.nativeQr = false;
      if (this.display) this.display.hide();
    }
  }
  await this.render();
};
UI.prototype.close = function () {
  this.clearDeleteNotice();
  this.revoke();
  this.closed = true;
  this.visible = false;
  this.listeners.forEach(function (x) {
    x[0].removeListener(x[1], x[2]);
  });
  this.listeners = [];
};
module.exports = { UI: UI };
