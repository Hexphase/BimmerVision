"use strict";
var path = require("path"), fs = require("fs"), healthDisplay = require("./health-display");
var NAME = "BIMMERVISION_WIDGET";
var protectedWindow = "30s before + 30s after";
function indicator(phone, recording) {
  if (phone) return recording ? "bv-indicator-phone-recording.png" : "bv-indicator-phone.png";
  return recording ? "bv-indicator-recording.png" : "bv-indicator-idle.png";
}
function recent(timestampUs, now, maxAge) {
  var age = now - timestampUs / 1000;
  return Number.isFinite(timestampUs) && timestampUs > 0 && age >= 0 && age <= maxAge;
}
function gb(bytes) { return (bytes / 1e9).toFixed(1) + " GB"; }
function recorderStatus(d, now, video) {
  if (d.state === "Storage full") return "Storage full";
  if (d.state === "Drive unavailable") return "USB unavailable";
  if (d.state === "Camera unavailable") return "Camera unavailable";
  if (d.error) return "Recorder error";
  if (d.finalizing || d.state === "Saving last video") return "Saving recording";
  if (d.recovering) return "Recovering video";
  if (!d.drive) return "Not recording";
  if (d.recordingPausedForBackup) return "Paused for backup";
  if (d.recordingPausedForSleep) return "Recording asleep";
  if (!d.recordingEnabled) return "Paused";
  if(video)return video.label;
  if (d.state === "Recording" && d.activeId)
    return recent((d.metrics || {}).lastVideoWriteMonotonicUs,now,3000) ? "Recording" : "Video writes stalled";
  return "Waiting for video";
}
function shortDetail(s) {
  // Include the recorder's explanation, within the glyph set and length of a tile line.
  return String(s || "").replace(/ · /g,": ").replace(/[^A-Za-z0-9 .:/-]+/g," ").replace(/ +/g," ").trim().slice(0,46);
}
function summary(d, now) {
  if (!d || !recent(d.heartbeatMonotonicUs,now,5000)) {
    var offline={status:"Recorder offline",space:"USB space unknown",percent:null};
    if (d && !d.heartbeatMonotonicUs && d.state==="Recorder unavailable" && d.error)
      offline.detail=shortDetail(d.error);
    return offline;
  }
  var drive = d.drive, space = "USB space unknown", percent = null;
  if (!drive) space = d.drives && d.drives.length ? "Select a USB drive" : "No USB connected";
  else if (Number.isFinite(drive.free) && drive.free >= 0) {
    if (Number.isFinite(drive.total) && drive.total > 0 && drive.free <= drive.total) {
      space = gb(drive.free) + " free of " + gb(drive.total);
      percent = Math.round(100 * drive.free / drive.total);
    } else if (drive.total == null) space = gb(drive.free) + " free";
  }
  var view=healthDisplay.view(d,now);
  var model = {status:recorderStatus(d,now,view),space:space,percent:percent};
  var detail = shortDetail(d.error || healthDisplay.storageWarning(d) || (view&&view.saving&&view.warning) || d.resourceWarning);
  if (detail) model.detail = detail;
  return model;
}
function HomeWidget(app, read, now, open, log, recording) {
  this.app=app; this.read=read; this.now=now; this.open=open; this.log=log;
  this.instances=new Map(); this.listeners=[]; this.closed=false;
  this.recording=recording; this.blinkTimer=null;
  this.lockOnTap=false;
  if (recording && recording.widgetLocksOnTap) {
    try {this.lockOnTap=recording.widgetLocksOnTap();} catch(e){log(e);}
  }
  this.onInit=this.attach.bind(this);
  app.on("startWidgetInitialized",this.onInit);
  this.restoreEvents=require("./widget-events").install(app,log);
  if (app.startWidgetRhmiApplication) this.attach(app.startWidgetRhmiApplication);
}
HomeWidget.prototype.setLockOnTap = function (enabled) {
  this.recording.setWidgetLocksOnTap(enabled);
  this.lockOnTap=enabled;
  this.lockRequest=null;
  this.refresh();
};
HomeWidget.prototype.refreshTapPreference = function () {
  if(this.recording&&this.recording.widgetLocksOnTap) {
    try {this.lockOnTap=this.recording.widgetLocksOnTap();}
    catch(e){this.lockOnTap=false;this.log(e);}
  }
};
HomeWidget.prototype.tap = function () {
  this.refreshTapPreference();
  if (!this.lockOnTap) {this.open();return;}
  var now=this.now(), desk=this.read();
  if (this.lockRequest && now<this.lockRequest.retryAfter) return;
  var notice={id:null, message:"Lock unavailable", until:now+5000, retryAfter:now+1000};
  this.lockRequest=notice;
  if (desk && summary(desk,now).status==="Recording" && desk.volumeToken) {
    notice.id=require("crypto").randomBytes(16).toString("hex");
    notice.message="Locking recording";
    notice.until=now+15000;
    notice.retryAfter=notice.until;
    try {
      this.recording.update({widgetLock:{id:notice.id,volumeToken:desk.volumeToken,atUs:Math.floor(now*1000)}});
    } catch(e) {
      notice.id=null;notice.message="Lock not confirmed";notice.until=now+5000;notice.retryAfter=now+1000;
      this.log(e);
    }
  }
  this.refresh();
};
HomeWidget.prototype.display = function (desk,now) {
  var model=summary(desk,now);
  model.phoneConnected=!!(desk && recent(desk.heartbeatMonotonicUs,now,5000) && desk.transfer && desk.transfer.phoneConnected===true);
  if (!this.lockOnTap) return model;
  model.action=model.status==="Recording" ? "Tap to save" : "Lock unavailable";
  var notice=this.lockRequest;
  var reply=desk && desk.widgetLockResult;
  // A widget process may be recreated between the tap and the recorder acknowledgement.
  if (!notice && reply && reply.state==="protected" && recent(reply.confirmedAtUs,now,10000)) {
    model.action="Recording locked";model.window=protectedWindow;
  }
  if (!notice) return model;
  if (notice.id && reply && reply.id===notice.id && reply.state!=="pending") {
    notice.message=reply.state==="protected" ? "Recording locked" : reply.state==="unavailable" ? "Lock unavailable" : "Lock not confirmed";
    notice.window=reply.state==="protected" ? protectedWindow : undefined;
    notice.id=null;notice.until=now+(notice.window ? 10000 : 5000);notice.retryAfter=now+1000;
  } else if (notice.id && now>=notice.until) {
    notice.id=null;notice.message="Lock not confirmed";notice.until=now+5000;notice.retryAfter=now;
  }
  if (now<notice.until) {
    model.action=notice.message;
    if (notice.window) model.window=notice.window;
  }
  else this.lockRequest=null;
  return model;
};
HomeWidget.prototype.detach = function () {
  var c = this.component;
  if (c) this.listeners.forEach(function (event) { c.removeListener(event[0],event[1]); });
  this.listeners=[]; this.instances.clear(); this.component=null; this.picture=null; this.indicatorsReady=false;
  clearInterval(this.timer); this.timer=null; this.stopBlink();
};
HomeWidget.prototype.attach = function (rhmi) {
  if (this.closed) return;
  var self=this, c=rhmi && rhmi.getByName(NAME);
  if (!c || c===this.component) return;
  this.detach(); this.component=c;
  function listen(name,fn) { c.on(name,fn); self.listeners.push([name,fn]); }
  function instance(id,size) {
    id=Number(id);
    if (!Number.isSafeInteger(id) || id<0) return null;
    var item=self.instances.get(id);
    if (!item) {
      item={id:id,visible:true,size:2,key:null,revision:0,cells:{}};
      self.instances.set(id,item);
    }
    if (size!==undefined) item.size=size;
    return item;
  }
  function synchronize(e) {
    var native=(c.spawnedInstances||{})[e.spawnId]||{};
    var item=instance(e.spawnId,e.widgetSize===undefined?native.widgetSize:e.widgetSize);
    if (!item) return;
    if (e.visible!==undefined) item.visible=!!e.visible;
    item.key=null; item.cells={}; item.revision++;
    self.schedule();
  }
  Object.keys(c.spawnedInstances||{}).forEach(function (id) {
    var spawn=c.spawnedInstances[id], item=instance(id,spawn.widgetSize);
    if (item && spawn.visible===false) item.visible=false;
  });
  ["created","resize","visible"].forEach(function(n){listen(n,synchronize);});
  ["destroyed","abort"].forEach(function(n){listen(n,function(e){self.instances.delete(Number(e.spawnId));self.schedule();});});
  listen("action",function(e){var item=self.instances.get(Number(e.spawnId));if(item && item.visible) self.tap();});
  this.schedule();
};
HomeWidget.prototype.stopBlink = function () {
  clearInterval(this.blinkTimer); this.blinkTimer=null; this.dark=false;
};
HomeWidget.prototype.schedule = function () {
  var self=this, active=false;
  this.instances.forEach(function(item){if(item.visible)active=true;});
  if (!active) {clearInterval(this.timer); this.timer=null; this.stopBlink(); return;}
  if (!this.timer) this.timer=setInterval(function(){self.refresh();},2000);
  this.refresh();
};
HomeWidget.prototype.refresh = function () { this.refreshTapPreference(); return this.run(true); };
HomeWidget.prototype.blink = function () { return this.run(false); };
HomeWidget.prototype.run = function (readStatus) {
  var self=this;
  if (this.closed || !this.component) return Promise.resolve();
  if (readStatus) this.pending=true;
  if (this.busy) return this.busy; // Drop animation ticks while a native write is pending.
  this.busy=Promise.resolve().then(async function(){
    try {
      do {
        var refresh=self.pending; self.pending=false;
        try {
          if (refresh) await self.update();
          else await self.flip();
        } catch(e) { self.log(e); }
      } while (self.pending && !self.closed);
    } finally { self.busy=null; }
  });
  return this.busy;
};
HomeWidget.prototype.isVisible = function (c,item,revision) {
  return this.component===c && this.instances.get(item.id)===item && item.visible && item.revision===revision;
};
HomeWidget.prototype.setCell = async function (c,item,revision,name,value,type) {
  if (!this.isVisible(c,item,revision) || item.cells[name]===value) return;
  await c.setValue(item.id,name,value,type);
  if (this.isVisible(c,item,revision)) item.cells[name]=value;
};
HomeWidget.prototype.nativeIndicator = async function(c,item,revision,name) {
  // BMW's compact layout binds one of these two slots depending on the placement.
  await this.setCell(c,item,revision,"IconDR",name,"ResourceId");
  if (item.size===1) await this.setCell(c,item,revision,"BackgroundImage1",name,"ResourceId");
};
HomeWidget.prototype.flip = async function () {
  var picture=this.picture, c=this.component;
  if (!this.blinkTimer) return;
  this.dark=!this.dark;
  if (picture && picture.alternate) picture.dark=!picture.dark;
  for (var item of this.instances.values()) {
    if (!item.visible || !item.key) continue;
    try {
      if (item.native && item.recording) {
        await this.nativeIndicator(c,item,item.revision,indicator(item.phone,!this.dark));
      } else if (!item.native && picture && picture.alternate && item.key===picture.key) {
        var frame=picture.dark ? picture.alternate : picture.primary;
        await this.setCell(c,item,item.revision,"BackgroundImage1",frame.handle,"Asset");
      }
    } catch(e) {item.key=null;this.log(e);}
  }
};
HomeWidget.prototype.loadFrame = async function (c,slot,bytes,visible) {
  var bundle=c.getResourceBundle(),name="bv-widget-"+slot+".png";
  if (!visible()) return null;
  if (bundle.resourceTable && Number.isInteger(bundle.resourceTable[name])) {
    await bundle.destroyResourceHandles([name]);
    if (!visible()) return null;
  }
  fs.writeFileSync(path.join(bundle.resourceFolder,name),bytes);
  await bundle.createResourceHandles([name]);
  return {slot:slot,handle:bundle.getResourceHandle(name)};
};
HomeWidget.prototype.update = async function () {
  var self=this,c=this.component,visible=Array.from(this.instances.values()).filter(function(i){return i.visible;});
  if (!visible.length) return;
  var desk;
  try {desk=this.read();} catch(e) {this.log(e);}
  var model=this.display(desk,this.now()),key=JSON.stringify(model);
  if (model.status!=="Recording") this.stopBlink();
  function hasLarge() {
    return self.component===c && visible.some(function(i){return self.instances.get(i.id)===i && i.visible && i.size!==1;});
  }
  var picture=this.picture;
  if (hasLarge() && (!picture || picture.key!==key)) {
    var shown=picture && (picture.dark ? picture.alternate : picture.primary);
    var slot=shown ? 1-shown.slot : 0;
    // Recycling a slot invalidates the old pair even if registration fails.
    if (picture) picture.key=null;
    try {
      var frames=require("./widget-image").frames(model);
      var primary=await this.loadFrame(c,slot,frames.primary,hasLarge);
      if (primary && this.component===c)
        this.picture=picture={key:key,primary:primary,dark:false,alternateBytes:frames.alternate};
    } catch(e) {this.log(e);}
  }
  var ready=picture && picture.key===key;
  for (var i=0;i<visible.length;i++) {
    var item=visible[i],revision=item.revision;
    var image=item.size!==1 && ready;
    if (!this.isVisible(c,item,revision) || (item.key===key && item.native===!image)) continue;
    try {
      await this.paint(c,item,revision,model,image ? (picture.dark ? picture.alternate : picture.primary) : null);
      if (this.isVisible(c,item,revision)) item.key=key;
    } catch(e) {
      this.log(e);item.key=null;
      if (image) {
        await this.paint(c,item,revision,model,null);
        if (this.isVisible(c,item,revision)) item.key=key;
      }
    }
  }
  if (ready && picture.alternateBytes && hasLarge()) {
    // Move all visible tiles off the preceding frame before recycling its slot.
    var allSwitched=visible.every(function(i){return !i.visible || i.size===1 || self.instances.get(i.id)!==i || (i.key===key && !i.native);});
    if (allSwitched) {
      picture.alternate=await this.loadFrame(c,1-picture.primary.slot,picture.alternateBytes,hasLarge);
      if (picture.alternate) picture.alternateBytes=null;
    }
  }
  var animated=visible.some(function(item){
    return item.visible && item.key===key && item.recording && (item.native || (ready && picture.alternate));
  });
  if (animated && !this.blinkTimer) this.blinkTimer=setInterval(function(){self.blink();},1000);
  if (!animated) this.stopBlink();
};
HomeWidget.prototype.paint = async function (c,item,revision,model,frame) {
  var self=this;
  function set(name,value,type){return self.setCell(c,item,revision,name,value,type || "Text");}
  await set("ErrorInfo",false,"Bool");
  await set("ProgressbarVisible",false,"Bool");
  await set("background",!!frame || item.size===1,"Bool");
  // The OEM time fields are visible only with the progress bar. Title and
  // TextRecordings remain visible in a compact placement with the bar hidden.
  var title="BimmerVision", line=model.status;
  if (model.window) {title=model.action;line=model.window;}
  else if (model.action) {
    title=model.status==="Recording" ? "BimmerVision · REC" : model.status;
    line=model.action;
  }
  var space=model.space.replace(/ GB free of (.+) GB$/, " / $1 GB free");
  await set("Title",frame ? "" : title);
  await set("TextRecordings",frame ? "" : line);
  await set("TextCam",frame ? "" : model.detail || space);
  item.native=!frame;
  item.recording=model.status==="Recording";
  item.phone=model.phoneConnected;
  if (frame) {
    // Clear an icon from a prior compact placement when the user resizes it.
    if (item.hadNativeIcon)
      await set("IconDR","bv-indicator-idle.png","ResourceId");
    item.hadNativeIcon=false;
    await set("BackgroundImage1",frame.handle,"Asset");
    return;
  }
  if (!this.indicatorsReady && c.getResourceBundle) {
    var bundle=c.getResourceBundle();
    var names=[indicator(false,false),indicator(false,true),indicator(true,false),indicator(true,true)];
    var missing=names.filter(function(n){return bundle.getResourceHandle(n)==null;});
    if (missing.length) await bundle.createResourceHandles(missing);
    if (this.component===c) this.indicatorsReady=true;
  }
  await this.nativeIndicator(c,item,revision,indicator(item.phone,item.recording && !this.dark));
  item.hadNativeIcon=true;
};
HomeWidget.prototype.close = function () {
  this.closed=true; this.detach();
  this.app.removeListener("startWidgetInitialized",this.onInit);
  if(this.restoreEvents) this.restoreEvents();
};
module.exports = {HomeWidget:HomeWidget,summary:summary};
