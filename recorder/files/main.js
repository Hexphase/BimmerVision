'use strict';
var fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),io=require('./io'),usb=require('./usb'),recording=require('./recorder'),Library=require('./library').Library,Telemetry=require('./telemetry').Telemetry,DriveActions=require('./drive-actions').DriveActions,Perception=require('./perception').Perception,schemaEvent=require('./perception').schemaEvent,preference=require('./recording-preference');
function enrollment(config){if(!config||config.hardwareTest!==true||config.adapterVerified!==true||(config.uid!=null&&(!Number.isInteger(config.uid)||config.uid<1)))throw Error('Verified hardware enrollment required');return config.uid||null;}
function Controls(root,uid,nowMs,preferenceDirectory){this.preferenceDirectory=preferenceDirectory||null;this.root=root;this.uid=uid;this.nowMs=nowMs||function(){return recording.nowUs()/1000;};this.signature=null;this.observedAt=-Infinity;}
Controls.prototype.check=async function(){var st=await io.safePath(this.root,'directory');if(st.uid!==this.uid||(st.mode&511)!==448)throw Error('RAM control directory must be owned by enrolled uid with private mode 0700');};
Controls.prototype.withPreference=function(value){
 value=preference.controls(value);
 if(this.preferenceDirectory){
  var saved=preference.recording(this.preferenceDirectory,this.uid);
  if(saved===undefined&&typeof value.continuous==='boolean'){
   preference.write(this.preferenceDirectory,this.uid,value.continuous,true);
   // Another process can win first-time initialization.
   saved=preference.recording(this.preferenceDirectory,this.uid);
  }
  value.continuous=saved&&saved.continuous;
  if(saved&&saved.action)value.recordingAction=saved.action;
  try{value.sleepRecording=preference.sleepRecording(this.preferenceDirectory,this.uid);}
  catch(e){value.sleepRecording=false;}
  var selected=preference.selectedVolume(this.preferenceDirectory,this.uid);
  if(selected!==undefined)value.volume=selected;
  if(value.transfer&&value.transfer.visible)value.transfer.localWifi=preference.visitWifi(this.root,this.uid,value.transfer.visit,value.transfer.localWifi);
 }
 if(typeof value.continuous!=='boolean')value.continuous=false;
 return value;
};
Controls.prototype.readRaw=function(){
 if(this.pendingRaw)return this.pendingRaw;
 var self=this;
 this.pendingRaw=this.readRawFile().then(function(value){
  self.pendingRaw=null;return value;
 },function(error){
  self.pendingRaw=null;throw error;
 });
 return this.pendingRaw;
};
Controls.prototype.readRawFile=async function(){
 await this.check();var fd=null;
 try{fd=await io.open(path.join(this.root,'recorder-control.json'),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));var st=await io.fstat(fd);if(!st.isFile()||st.uid!==this.uid||(st.mode&63)!==0||st.size>16384)throw Error('Unsafe RAM control file ownership/mode/size');var data=await io.readAt(fd,Math.min(st.size,16384),0),value=JSON.parse(data.toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid RAM control');var sig=st.ino+':'+st.size+':'+st.mtime.getTime();if(sig!==this.signature){this.signature=sig;this.observedAt=this.nowMs();}var transfer=value.transfer||{};value.transfer={localWifi:transfer.localWifi===true,visit:typeof transfer.visit==='string'?transfer.visit:'',visible:transfer.visible===true&&this.nowMs()-this.observedAt<3000};return value;
 }catch(e){if(e.code==='ENOENT')return {transfer:{visible:false}};throw e;}finally{if(fd!=null)await io.close(fd);}
};
Controls.prototype.read=async function(){return this.withPreference(await this.readRaw());};
Controls.prototype.readLease=async function(){var v=await this.readRaw(),t=v.transfer||{};var lease={visit:t.visit||'',visible:t.visible===true,atMs:this.observedAt};if(t.visible&&t.visit&&preference.visitWifi(this.root,this.uid,t.visit,t.localWifi))lease.localWifi=true;return lease;};
Controls.prototype.writeNow=async function(status){await this.check();var file=path.join(this.root,'recorder-status.json');await io.atomicJSON(file,status,{uid:this.uid,gid:this.uid});var st=await io.lstat(file);if(st.uid!==this.uid)await io.chown(file,this.uid,this.uid);if((st.mode&511)!==384)await io.chmod(file,384);};
Controls.prototype.write=function(status){var self=this;var next=(this.pendingWrite||Promise.resolve()).catch(function(){}).then(function(){return self.writeNow(status);});this.pendingWrite=next;return next;};
async function prepareImageResource(uid,oapRoot,folder,name){
 var file=path.join(oapRoot||'/var/opt/public/oap','oap_'+uid,folder,'resources',name);
 try{var st=await io.lstat(file);await io.safePath(file,'file');}catch(e){if(e.code==='ENOENT')return false;throw e;}
 if(st.uid!==uid)await io.chown(file,uid,st.gid);await io.chmod(file,420);return true;
}
async function prepareQrResource(uid,oapRoot){var found=false;for(var i=0;i<2;i++)if(await prepareImageResource(uid,oapRoot,'rhmiData',i?'remote-backup-qr.png':'pairing-qr.png'))found=true;
 for(var slot=0;slot<2;slot++)await prepareImageResource(uid,oapRoot,'rhmiDataStartWidget','bv-widget-'+slot+'.png');
 return found;}
async function prepareControls(root,uid){await io.ensureDir(root,448);var st=await io.lstat(root);if(st.uid!==uid)await io.chown(root,uid,uid);await io.chmod(root,448);}
async function preparePreferences(base,uid){await io.ensureDir(base,493);var st=await io.lstat(base);if(st.uid!==process.getuid()||(st.mode&18)!==0)throw Error('Unsafe recording preferences parent');await io.chmod(base,493);var dir=path.join(base,String(uid));await prepareControls(dir,uid);return dir;}
// The phone joins wireless CarPlay on the bridge in front of the p2p Wi-Fi
// ports. wlan0 is the car's own internet connection, and the phone is not on it.
function carPlayBridge(){var net='/sys/class/net',names,i,ports,p;try{names=fs.readdirSync(net);}catch(e){return '';}for(i=0;i<names.length;i++){try{ports=fs.readdirSync(net+'/'+names[i]+'/brif');}catch(e){continue;}for(p=0;p<ports.length;p++)if(/^p2p/i.test(ports[p]))return names[i];}return '';}
function wifiAddress(iface,interfaces){var chosen=iface||carPlayBridge(),all=interfaces||os.networkInterfaces(),names=chosen?[chosen]:Object.keys(all),best=null,score=-1;for(var i=0;i<names.length;i++){var name=names[i],list=all[name]||[];for(var j=0;j<list.length;j++){var a=list[j];if(!a||a.internal||(a.family!=='IPv4'&&a.family!==4)||!a.address||/^(127\.|169\.254\.|0\.)/.test(a.address))continue;var bridge=/bridge/i.test(name),wifi=/wlan|p2p|wifi|wi-fi|hotspot|uap/i.test(name);if(!chosen&&(name==='wlan0'||!bridge&&!wifi))continue;var rank=bridge&&wifi?300:bridge?120:40;if(a.address.indexOf('192.168.')===0)rank+=20;else if(a.address.indexOf('10.')===0||a.address.indexOf('172.')===0)rank+=10;if(rank>score){best=a.address;score=rank;}}}if(!best)throw Error('No car Wi-Fi IPv4'+(chosen?' on '+chosen:''));return best;}
var reserve=require('./storage-reserve');
async function start(options){
 var lastTrimUs=recording.nowUs();
 var o=options||{},root=o.root||__dirname,original=o.originalRoot||process.env.BV_ORIGINAL_HELPER||'/var/opt/bimmervision-service/current';
 var configFile=o.configFile||path.join(root,'hardware.json');try{await io.safePath(configFile,'file');}catch(e){if(o.configFile)throw e;configFile=path.join(original,'hardware.json');await io.safePath(configFile,'file');}
 var config=JSON.parse(await io.readFile(configFile,'utf8')),uid=enrollment(config);if(!uid)uid=require(path.join(original,'uid.js')).appUid('/var/opt/public/oap');if(!uid)throw Error('Waiting for enrolled app uid');
 var receiver=path.join(root,'receiver');try{await io.safePath(receiver,'file');}catch(e){receiver=path.join(original,'receiver');await io.safePath(receiver,'file');}
 var perceptionReceiver=o.perceptionBinary||path.join(root,'perception-receiver');try{await io.safePath(perceptionReceiver,'file');}catch(e){perceptionReceiver=path.join(original,'perception-receiver');try{await io.safePath(perceptionReceiver,'file');}catch(e2){perceptionReceiver=path.resolve(__dirname,'../assets/perception-receiver-linux-x86_64');}}
 var ram=o.ramRoot||'/tmp/bimmervision-'+uid;await prepareControls(ram,uid);var preferenceDirectory=await preparePreferences(o.preferencesRoot||'/var/opt/bimmervision-recorder/preferences',uid);await prepareQrResource(uid,o.oapRoot);var controls=o.controls||new Controls(ram,uid,null,preferenceDirectory),recorder=null,guard=null,library=null,volume=null,drives=[],transfer=null,transferError='',closed=false,child=null,restartAt=0,retiring=null,state='Waiting for USB',error=null,usbError=null,lastDiscovery=0,lastDashboardClock=0,lastTelemetry=0,lastClock=0,watchdog=null,poll=null,busy=null,closingTransfer=Promise.resolve(),lastControl={continuous:false,transfer:{visible:false}};
 var phoneControls=o.controls?new Controls(ram,uid):controls,phonePolicy=require('./phone-lease'),continuity=new phonePolicy.ContinuousAccess();
 var phoneSetting=false,phoneLocal=false,nextSettingRead=0,lastScreen='',checkedSession=null,savedSession=false,hasEnrolledPhone=false;
 var rememberedFile=path.join(preferenceDirectory,'remembered-iphones.json');
 var savedPhones=new (require('./remembered-iphones').SavedPhones)(rememberedFile);
 var phoneLease=new phonePolicy.Lease({read:async function(){
  var v=await phoneControls.readLease(),now=recording.nowUs()/1000,screen=v.visible?v.visit:'',session=transfer && transfer.session;
  // Reload on screen/session transitions and once a second for opt-out or forgetting a device.
  if(now>=nextSettingRead || lastScreen!==screen || session!==checkedSession){
   try {
    var setting=preference.phonePolicy(preferenceDirectory,uid);phoneSetting=setting.continuous;phoneLocal=setting.localWifi;
    hasEnrolledPhone=savedPhones.refresh(undefined,transfer&&transfer.connectedSavedPhone()).length>0;
    savedSession=!!(phoneSetting && transfer && transfer.canContinueSession());
   } catch(e) {
    // A damaged opt-in or registry must leave ordinary on-screen pairing usable.
    phoneSetting=false;phoneLocal=false;hasEnrolledPhone=false;savedSession=false;savedPhones.rows=null;
   }
   nextSettingRead=now+1000;lastScreen=screen;checkedSession=session;
  }
  return continuity.select(v,now,phoneSetting,savedSession,!!session && !savedSession,hasEnrolledPhone,phoneLocal);
 },onRevoke:function(){return closeTransfer();}});

 function connectScreen(){var lease=phoneLease.get();return lease?(lease.continuous?lease.screenVisit:lease.visit):'';}
 var RecordingReadBudget=require('./recording-read-budget').RecordingReadBudget;
 var recordingReads={active:0,budget:new RecordingReadBudget()},tailnetLibrary=null;
 var tailnet=new(require('./tailscale-access').Tailnet)({directory:preferenceDirectory,uid:uid,
  status:function(){return status(true);},screen:connectScreen,reads:recordingReads});

 var diagnostics=new (require('./diagnostic-session').DiagnosticSession)({nowMs:function(){return recording.nowUs()/1000;},
  appResources:{helperPids:function(){
   var adas=recorder&&recorder.adas;
   return {receiver:child&&child.pid,adas:adas&&adas.child&&adas.child.pid,
    perception:perception.child&&perception.child.pid,mirror:mirror.child&&mirror.child.pid,
    camera:camera.child&&camera.child.pid,degradation:degradation.child&&degradation.child.pid};
  }}});
 var support=new(require('./support-diagnostics').SupportDiagnostics)({
  monotonicMs:function(){return recording.nowUs()/1000;},
  export:function(name,data){return diagnostics.support(name,data);}
 });
 function usbEvent(outcome,e){
  support.change('usb-attachment',{outcome:outcome,code:e&&/^[A-Z0-9_]{1,48}$/.test(e.code)?e.code:null});
 }
 function observeSupport(current){
  var b=current.backup,t=current.transfer;
  support.change('backup-state',{
   configured:!!b.configured,phase:b.diagnosticPhase||'unavailable',wifiEligible:!!(b.wifi&&b.wifi.eligible),
   stationaryPermitted:!!b.stationaryPermitted,phoneActive:!!(b.phone&&b.phone.active),
   pending:!!b.pending,storageFull:!!b.storageFull,
   remainingDrives:Number.isSafeInteger(b.remainingDrives)?b.remainingDrives:null,
   errorCode:b.diagnosticErrorCode||null
  });
  support.change('phone-connection',{phase:t.error?'failed':t.viewerConnected?'connected':t.paired?'paired':t.on?'listening':'idle'});
  support.flush();
 }

 var controlTimer=null,controlBusy=null,stopPromise=null,finishingRecorder=null,lastControlPublicationUs=null;
 var backup=null,backupError='',backupCommandId=null,pauseDecision={temporaryPause:false},pausePolicy=new(require('./backup-recording-policy').RecordingPolicy)();
 var sleepPolicy=new(require("./recording-sleep").RecordingSleep)(),recordingAsleep=false;
 function monitorRecordingSleep(){return lastControl.sleepRecording===true&&lastControl.continuous===true;}
 function captureEnabled(){
  var previous=pauseDecision.temporaryPause;
  pauseDecision=pausePolicy.evaluate({intent:lastControl,backup:backup?backup.status():{}});
  if(previous&&!pauseDecision.temporaryPause&&backup)backup.cancel();
  var now=recording.nowUs(),speed=telemetry.sleepSpeed;
  recordingAsleep=sleepPolicy.evaluate(lastControl,{
   vehicle:monitorRecordingSleep()&&driveState?driveState.snapshot(speed):null,
   gear:parkedPlayback.gear,speed:speed
  },now);
  if(camera)camera.setSleeping(recordingAsleep);
  return pauseDecision.effectiveContinuous&&!recordingAsleep;
 }
 function pauseReason(){return recordingAsleep?'parked-sleep':pauseDecision.temporaryPause?'remote-backup':'user';}
 var driveWriteFault=new(require('./recording-read-budget').DriveWriteFault)(path.dirname(preferenceDirectory),uid);
 var driveState=null,driveStateClosing=null;
 function observeDriveBoundary(){
  var monitor=driveWriteFault.latched||monitorRecordingSleep();
  if(monitor&&!driveState&&!driveStateClosing){
   driveState=o.createDriveState?o.createDriveState():new(require('./backup-vehicle-state').VehicleState)({profileRoot:o.oapRoot});
   driveState.start();
  }
  var now=recording.nowUs();
  driveWriteFault.observe(driveWriteFault.latched&&driveState?driveState.snapshot(telemetry.snapshot(now).speed):null);
  if(!driveWriteFault.latched&&!monitorRecordingSleep()&&driveState){
   var old=driveState;driveState=null;
   driveStateClosing=old.close().catch(function(){}).then(function(){driveStateClosing=null;});
  }
 }
 var hornLocks=null,hornBusy=null,hornLastError='';
 var widgetLockResult=null;
 function handleWidgetLock(command){
  if(!command || typeof command.id!=='string' || !/^[a-f0-9]{32}$/.test(command.id))return;
  if(widgetLockResult && widgetLockResult.id===command.id)return;
  var result=widgetLockResult={id:command.id,state:'unavailable'};
  var locks=hornLocks, writer=recorder||finishingRecorder, now=recording.nowUs();
  if(!locks || !writer || !volumeToken || command.volumeToken!==volumeToken)return;
  if(!Number.isSafeInteger(command.atUs) || command.atUs>now || now-command.atUs>5000000)return;
  var rs=writer.status(), written=rs.videoHealth&&rs.videoHealth.lastFrameUs;
  if(rs.state!=='Recording'||!Number.isSafeInteger(written) || Math.abs(written-command.atUs)>5000000)return;
  result.state='pending';
  locks.protectAt(command.atUs,command.id);
  // Register before waiting behind a backup or a clip rotation. Library.lock
  // reconciles the durable journal before a retention or deletion operation.
  var persist=function(){return locks.library.lock(function(){return locks.guard.check();});};
  Promise.resolve().then(function(){
   return backup && backup.withLibraryMutation ? backup.withLibraryMutation(persist) : persist();
  }).then(function(){
   result.state=locks===hornLocks && command.volumeToken===volumeToken ? 'protected' : 'unconfirmed';
   if(result.state==='protected')result.confirmedAtUs=recording.nowUs();
  },function(){result.state='unconfirmed';});
 }
 function flushHornLocks(){if(hornBusy)return hornBusy;var h=hornLocks;if(!h||!h.pending&&!h.dirty)return Promise.resolve();var mutate=function(){return h.library.lock(async function(){});};hornBusy=(backup&&backup.withLibraryMutation?backup.withLibraryMutation(mutate):mutate()).then(function(){if(hornLastError&&error===hornLastError)error=null;hornLastError='';},function(e){hornLastError='Horn protection could not be saved: '+String(e.message||e);error=hornLastError;}).then(function(){hornBusy=null;});return hornBusy;}
 function observeHorn(e,t){if(!hornLocks)return;hornLocks.observe(e,t);if(hornLocks.dirty)flushHornLocks();}
 var storageBusy=false,recovering=false,testingSpeed=false,speedTestProgress=null,lastSpeedCommand,usbSpeedTest=null,finalizing=false,volumeToken=null,recordingCount=null,lockedRecordingCount=null,lastCount=0,actions=new DriveActions();
 var parkedPlayback=new(require("./parked-playback").ParkedPlayback)(uid);
 var recordedDrives=new(require("./recorded-drives").RecordedDrives)({context:function(){return {library:library,volumeToken:volumeToken};},prepareClip:async function(){if(lastControl.continuous!==false||!parkedPlayback.available(playbackStatus(status())))throw Error("Stop the car and pause recording first.");await parkedPlayback.releasePlayer();},playingReader:function(command,lib){return parkedPlayback.lockReader(command,lib);},canEditClip:function(){return lastControl.continuous===false&&parkedPlayback.available(playbackStatus(status()));},mutate:function(fn){return backup&&backup.withLibraryMutation?backup.withLibraryMutation(fn):fn();},afterChange:refreshCounts});
 var telemetry=new Telemetry({needsTelemetry:function(){return !!(recorder&&recorder.accepted);},onEvent:function(e,t){observeHorn(e,t);if(recorder&&recorder.accepted)recorder.event(e,t);}});
 var perception=new Perception({binary:perceptionReceiver,spawn:o.spawnPerception,nowUs:recording.nowUs,nowMs:o.nowMs,onEvent:function(e,t,jsonPrefix){if(recorder&&recorder.accepted)recorder.event(e,t,jsonPrefix);}});
 var mirror=new Perception({mirrorOnly:true,binary:perceptionReceiver,spawn:o.spawnMirror,nowUs:recording.nowUs,nowMs:o.nowMs,onEvent:function(e,t){observeHorn(e,t);if(e.type==='horn'||e.type==='horn-status')telemetry.take({kind:'horn',name:'BDC.HUPE_TASTER',sourceName:'BMW diagnostic: BDC.HUPE_TASTER (22D297)'},e.type==='horn'&&e.valid===true?{horn:e.pressed}:null,t);if(recorder&&recorder.accepted)recorder.event(e,t);}});
 var profileStore=new (require('./camera-profile').CameraProfile)(path.dirname(preferenceDirectory),uid);
 var camera=new Perception({cameraOnly:true,profile:await profileStore.load(),
  saveProfile:function(profile){return profileStore.save(profile);},
  videoAtUs:function(){return recorder&&recorder.lastRecordedFrameUs;},
  selector:function(now){return telemetry.vehicle.snapshot(now).selector;},speed:function(){return telemetry.fields.speed;},binary:perceptionReceiver,spawn:o.spawnCamera,nowUs:recording.nowUs,nowMs:o.nowMs,onEvent:function(e,t){if(recorder&&recorder.accepted)recorder.event(e,t);}});
 var video=require('./video-supervisor'),supervisor=null,supervision=null,pressureUntil=0;
 var degradation=new (require('./camera-degradation').Degradation)(perceptionReceiver,o.spawnDegradation);
 function capturePressure(){return !!recorder&&recording.nowUs()<pressureUntil;}
 function monitorVideo(){
  if(!recorder||!supervisor||closed)return;
  var now=recording.nowUs(),rs=recorder.status(),w=camera.watch.status(now,camera.camera);
  if(rs.error||!rs.videoHealth)return;
  supervision=supervisor.sample(now,rs.videoHealth,rs.metrics,w,!!child,telemetry.fields.speed,degradation.state);
  if(supervision.throttle){
   if(!capturePressure()){
    if(backup&&backup.cancel)backup.cancel();
    if(library&&library.overviews)library.overviews.cancel();
   }
   pressureUntil=now+5000000;
  }
  if(w.activation.phase==='confirmed'&&supervision.healthy&&supervision.goodSinceUs!=null&&!capturePressure()&&
    now-supervision.goodSinceUs>=5000000)degradation.read(now);
  if(supervision.restart){
   diagnostics.event('receiver-restart',{reason:'no-complete-frames',packets:rs.metrics.packets,queuedBytes:rs.queuedBytes});
   if(recorder.accepted)recorder.event({type:'discontinuity',reason:'receiver-watchdog'},now);
   stopReceiver();
  }
 }
 var status=function(transferOnly){var rs=(recorder||finishingRecorder)?(recorder||finishingRecorder).status():{};var warn=rs.storageWarning||'';if(!warn&&error)warn='';var dl=diagnostics.info();var writing=!!(dl.writing||dl.queuedBytes>0||dl.pendingDurability||dl.closing||hornBusy||hornLocks&&(hornLocks.dirty||hornLocks.pending)||storageBusy||testingSpeed||finalizing||actions.deleting||library&&library.mutating||rs.activeId||rs.queuedBytes>0);
  var recordingTransferActive=lastControl.continuous===true&&!pauseDecision.temporaryPause&&!recordingAsleep;
  var readState={capturePressure:capturePressure(),resourceWarning:diagnostics.resourceWarning,recordingWriteFaultLatched:driveWriteFault.latched,recordingTransferActive:recordingTransferActive,writeInProgress:writing,activeId:rs.activeId||null,queuedBytes:rs.queuedBytes||0,finalizing:finalizing,usbSpeedTest:usbSpeedTest,metrics:rs.metrics||null};
  if(transferOnly===true)return readState;
  var readBudget=recordingReads.budget;
  var recordingSpeed=rs.activeId ? readBudget.recordingSpeed(readState,recording.nowUs()/1000) : null;
  return {apiVersion:1,adas:rs.adas||null,systemHealth:diagnostics.systemHealth,videoHealth:rs.videoHealth||null,supervision:supervision,degradation:degradation.state,
   capturePressure:capturePressure(),helpers:{receiver:!!child,camera:!!camera.child,mirror:!!mirror.child,perception:!!perception.child},
   cameraWatchdog:camera.watch.status(recording.nowUs(),camera.camera),recordingSpeed:recordingSpeed,recordingWriteFaultLatched:driveWriteFault.latched,recordingTransferActive:recordingTransferActive,savedPhones:savedPhones.rows,forgetPhoneResult:savedPhones.result,widgetLockResult:widgetLockResult,clipResult:recordedDrives.clipResult,recordingsAvailable:(parkedPlayback.state.ready===true||!!parkedPlayback.key),dashboardOffsetMinutes:telemetry.dashboardOffsetMinutes,parkedPlayback:parkedPlayback.state,recordedDrives:recordedDrives.status(volumeToken),backup:backup?Object.assign({},backup.status(),{pauseReason:pauseDecision.reason||''}):{configured:false,state:backupError||'Remote backup starting',wifi:{eligible:false}},recordingPausedForBackup:pauseDecision.temporaryPause===true,recordingPausedForSleep:recordingAsleep,finalizing:finalizing,recovering:recovering,testingSpeed:testingSpeed,speedTestProgress:speedTestProgress,usbSpeedTest:usbSpeedTest,diagnosticLog:dl,diagnosticSummary:dl.analysis,heartbeatMonotonicUs:recording.nowUs(),recordingEnabled:lastControl.continuous===true,writeInProgress:writing,safeToRemove:!!volume&&!writing&&!recordingReads.active&&!error&&!rs.error,catalogScans:library?library.catalogScans:null,recordingCount:recordingCount,lockedRecordingCount:lockedRecordingCount,volumeToken:volumeToken,deleting:actions.phase==='deleting'||!!(library&&library.mutating),deleteResult:actions.result,state:rs.error?rs.state:state,drive:drives.filter(function(d){return d.mount===volume;})[0]||null,drives:drives,activeId:rs.activeId||null,error:rs.error||error,storageWarning:warn,resourceWarning:diagnostics.resourceWarning||'',clock:recording.clock(),metrics:rs.metrics||{queuedBytes:0,nativeReceiverDrops:null},telemetry:telemetry.snapshot(recording.nowUs()),tailscale:tailnet.info(),transfer:transfer?Object.assign({},transfer.info(),{error:transferError}):{on:false,url:'',code:'',fingerprint:'',paired:false,error:transferError}};};
 var carSettings=new(require("./car-settings").CarSettings)({directory:preferenceDirectory,ram:ram,uid:uid,controls:controls,status:status,backup:function(){return backup;}});
 async function refreshCounts(){var activeLibrary=library;if(!activeLibrary)return;var totals=await activeLibrary.summary();if(library!==activeLibrary)return;recordingCount=totals.recordingCount;lockedRecordingCount=totals.lockedRecordingCount;}
 function closeRecording(reason){
  if(stopPromise)return stopPromise;if(!recorder)return Promise.resolve();
  var r=recorder;recorder=null;finishingRecorder=r;supervision=null;pressureUntil=0;degradation.stop();finalizing=true;state='Saving last video';
  // Stop accepting packets before waiting for metadata workers or USB finalization.
  var stopStarted=recording.nowUs();diagnostics.event('recording-stop-request',{reason:reason});
  var saving=r.stop(reason),perceptionStopping=perception.stop(),mirrorStopping=mirror.stop();
  stopPromise=(async function(){try{var outcomes=await Promise.all([controls.write(status()),saving,perceptionStopping,mirrorStopping].map(function(p){return p.then(function(){return null;},function(e){return e;});}));for(var i=0;i<outcomes.length;i++)if(outcomes[i]){error=String(outcomes[i].message||outcomes[i]);throw outcomes[i];}if(r.status().error){error=r.status().error;state=r.status().state;}diagnostics.event('recording-stopped',{reason:reason,durationMs:(recording.nowUs()-stopStarted)/1000,error:r.status().error});diagnostics.observe(status());diagnostics.flush();}finally{finishingRecorder=null;finalizing=false;stopPromise=null;if(!r.status().error&&lastControl.continuous===false)state='Stopped';}})();return stopPromise;
 }
 var lastDisconnectId=null;
 function disconnectDevice(command){
  if(!command || !/^[a-f0-9]{32}$/.test(command.id) || lastDisconnectId===command.id)return;
  if(!/^[a-f0-9]{32}$/.test(command.handle))return;
  const server=command.transport==="car"?transfer:command.transport==="tailnet"?tailnet:null;
  if(server)server.forceDisconnect(command.handle);
  lastDisconnectId=command.id;
 }
 function readControls(){if(controlBusy)return controlBusy;controlBusy=(async function(){var validControl=true;
  try{lastControl=await controls.read();}catch(e){validControl=false;lastControl={continuous:false,transfer:{visible:false}};error=e.message;}
  // Recording intent wins even while cameras are waking or asleep. Wait for
  // finalization too, and fail closed when the controls cannot be read.
  if(backup&&backup.setRecordingEnabled)backup.setRecordingEnabled(!validControl||lastControl.continuous===true||!!recorder||!!finalizing);
  disconnectDevice(lastControl.disconnectDevice);savedPhones.command(lastControl.forgetPhone,transfer);handleWidgetLock(lastControl.widgetLock);if(backup&&lastControl.backupCommand&&lastControl.backupCommand.id!==backupCommandId){backupCommandId=lastControl.backupCommand.id;backup.command(lastControl.backupCommand).catch(function(){backupError='Remote backup command failed';});}recordedDrives.command(lastControl.driveCommand).catch(function(){});captureEnabled();diagnostics.setEnabled(lastControl.continuous===true&&!pauseDecision.temporaryPause);})().then(function(){controlBusy=null;});return controlBusy;}
 function playbackStatus(current){
  if(current.recordingEnabled!==false||!lastControl.playback)return current;
  var speed=telemetry.playbackSpeed(recording.nowUs());
  return Object.assign({},current,{telemetry:{speed:speed}});
 }
 async function controlLoop(){if(closed)return;try{await readControls();if(closed)return;tailnet.update(testingSpeed?null:tailnetLibrary,connectScreen()).catch(function(){});observeDriveBoundary();if(!captureEnabled())closeRecording(pauseReason()).catch(function(e){error=e.message;});monitorVideo();var current=status();parkedPlayback.update(lastControl.playback,playbackStatus(current),library,monitorRecordingSleep());diagnostics.observe(current);observeSupport(current);await controls.write(current);lastControlPublicationUs=recording.nowUs();}catch(e){error=String(e.message||e);}if(!closed)controlTimer=setTimeout(controlLoop,250);}

 var localGate=new (require('./phone-network').NetworkGate)({interface:'wlan0',local:true});
 var localRetry=0,localFailure='',nextBackgroundAttempt=0;
 async function updateLocalWifi(t,visit,checkedAddress){
  var request=lastControl.transfer||{},address=null;
  if(visit.continuous ? visit.localWifi : request.visit===visit.visit && request.localWifi===true){
   // A steady listener already checked wlan0 in this synchronous tick.
   // Re-read it if binding or changing visits crossed an await.
   if(checkedAddress!==undefined)address=checkedAddress;
   else try{address=wifiAddress('wlan0');}catch(ignore){}
  }
  if(address===t.host)address=null;
  if((t.local?t.local.host:null)===address)return;
  if(address && localFailure===address && Date.now()<localRetry)return;
  try{await t.setLocalHost(address,localGate);localFailure='';}
  catch(e){localFailure=address;localRetry=Date.now()+5000;support.change('phone-local-wifi',{phase:'unavailable'});}
 }
 async function closeTransfer(){if(transfer){var t=transfer;transfer=null;closingTransfer=t.stop();}var pendingClose=closingTransfer;try{await pendingClose;}finally{if(closingTransfer===pendingClose)closingTransfer=Promise.resolve();}}
 function stopReceiver(){if(!child)return;var old=child;child=null;retiring=old;
  old.once('exit',function(){if(retiring===old)retiring=null;});
  old.kill('SIGTERM');var kill=setTimeout(function(){if(old.exitCode===null&&old.signalCode===null)old.kill('SIGKILL');},2000);if(kill.unref)kill.unref();}
 function spawnReceiver(){
  if(child||closed||retiring||!supervisor||recording.nowUs()<supervisor.exitRetryAt)return;
  // Same receiver executable and same enrollment flags; no decoder or surface controls.
  var c=(o.spawnReceiver||function(file){return cp.spawn(file,[],{stdio:['ignore','pipe','pipe']});})(receiver);child=c;var camp=new (require('./rtp').Camp)(function(packet,t){if(recorder)recorder.packet(packet,t);},function(event){if(recorder&&recorder.accepted)recorder.event(event,recording.nowUs());},{borrow:true});
  c.stdout.on('data',function(b){if(child===c)camp.push(b,recording.nowUs());});c.stderr.on('data',function(b){process.stderr.write(b.slice(0,2048));});
  var ended=false;function endedReceiver(e,code,signal){if(ended)return;ended=true;if(child!==c)return;
   if(supervisor)supervisor.exited(recording.nowUs());
   diagnostics.event('receiver-exit',{error:e?String(e.message||e):null,exitCode:code,signal:signal});child=null;if(recorder&&recorder.accepted)recorder.event({type:'discontinuity',reason:'receiver-exit',message:e?String(e.message||e):null},recording.nowUs());}
  c.on('error',endedReceiver);c.on('exit',function(code,signal){endedReceiver(null,code,signal);});
 }
 async function runSpeedTest(){
  var command=lastControl.usbSpeedTest,id=command&&command.id;
  if(lastSpeedCommand===undefined){lastSpeedCommand=id||null;return;}
  if(!id||id===lastSpeedCommand||!/^[a-f0-9]{32}$/.test(id))return;
  lastSpeedCommand=id;
  if(!guard||!command.volumeToken||command.volumeToken!==volumeToken)return;
  function ensurePaused(){
   if(closed||lastControl.continuous===true||lastControl.transfer&&lastControl.transfer.visible)throw Error('Pause recording and close Connect Phone before testing.');
  }
  try{
   ensurePaused();
   if(transfer && transfer.backgroundOnly() && !transfer.session && !transfer.active)await closeTransfer();
   if(transfer||recordingReads.active||finalizing||recorder||!status().safeToRemove)throw Error('Wait for USB activity to finish before testing.');
   testingSpeed=true;
   var speed=require('./usb-speed-test');
   speedTestProgress={progress:0,elapsedUs:0,durationUs:speed.DURATION_US,bytes:0};
   await tailnet.close();
   await controls.write(status());
   var measure=function(){return speed.measure(guard,usb.space,recording.nowUs,ensurePaused,function(sample){speedTestProgress=sample;});};
   usbSpeedTest=backup&&backup.withLibraryMutation?await backup.withLibraryMutation(measure):await measure();
   usbSpeedTest.id=id;usbSpeedTest.measuredAtUs=recording.nowUs();support.record('usb-speed-test',usbSpeedTest);
  }catch(e){usbSpeedTest={id:id,error:e.message};speedTestProgress=null;support.record('usb-speed-test',{result:'failed'});}
  finally{testingSpeed=false;}
 }
 async function tick(){
  if(closed)return;var now=recording.nowUs();
  await readControls();
  var measuredSpace=now-lastDiscovery>=5000000||!lastDiscovery;
  if(measuredSpace){
   lastDiscovery=now;
   var probes=[],adapter=Object.assign({},o.usbAdapters,{report:function(row){if(probes.length<16)probes.push(row);}});
   try{drives=await usb.discover(adapter);if(!guard&&error===usbError){error=null;usbError=null;}}
   catch(e){drives=[];state='Drive unavailable';error=usbError='USB mount table could not be read';}
   support.change('usb-discovery',{candidates:probes,ready:drives.length,usbBlocks:usb.usbBlockInventory(),selectionRequested:!!lastControl.volume});
   drives.forEach(function(d){d.id=path.basename(d.mount);d.reserveBytes=reserve.target(d.total);});
  }
  var chosen=drives.filter(function(d){return d.mount===lastControl.volume;})[0];if(!chosen&&!lastControl.volume&&drives.length===1)chosen=drives[0];
  support.change('usb-selection',{outcome:chosen?'selected':lastControl.volume?'selected-mount-unavailable':drives.length>1?'selection-needed':'no-drive'});
  var next=chosen?chosen.mount:null,saving=recorder&&recorder.status().activeId;
  if(next!==volume&&saving&&volume)error='Cannot disconnect the drive while a recording is saving.';
  else if(next!==volume){lastTrimUs=now;tailnetLibrary=null;if(backup)backup.cancel();await tailnet.close();await closeTransfer();await closeRecording('volume-change');await flushHornLocks();await diagnostics.detach('volume-change');hornLocks=null;guard=null;if(library&&library.overviews)library.overviews.cancel();library=null;volume=next;usbSpeedTest=null;recordingReads.budget=new RecordingReadBudget();if(error==='Cannot disconnect the drive while a recording is saving.')error=null;if(volume){try{guard=usb.verify(volume,o.usbAdapters);var bundle=path.join(volume,'BimmerVision');await guard.check();await io.ensureDir(bundle);await guard.check();storageBusy=true;var recoveryStart=recording.nowUs();support.change('usb-recovery',{outcome:'scanning'});try{await controls.write(status());var recovered=await recording.Recorder.recover(bundle,guard,function(){recovering=true;});support.change('usb-recovery',{outcome:'finished',recovered:recovered.length,durationMs:(recording.nowUs()-recoveryStart)/1000});}catch(e){support.change('usb-recovery',{outcome:'failed'});throw e;}finally{storageBusy=false;recovering=false;}library=new Library(bundle,{guard:guard,cacheDir:o.cacheDir,activeId:function(){return recorder&&recorder.status().activeId;}});hornLocks=new(require('./horn-lock').HornLocks)({library:library,nowUs:recording.nowUs});await hornLocks.init();volumeToken=require('crypto').randomBytes(16).toString('hex');await refreshCounts();await guard.check();lastCount=now;error=null;usbError=null;diagnostics.attach(volume,guard);tailnetLibrary=library;usbEvent('attached');support.flush();}catch(e){usbEvent('attach-failed',e);error=usbError=e.code==='ENOENT'?'USB path disappeared during attach':e.message;hornLocks=null;if(library&&library.overviews)library.overviews.cancel();library=null;volume=null;guard=null;state='Drive unavailable';drives=[];}}}
  else if(error==='Cannot disconnect the drive while a recording is saving.')error=null;
  if(guard){try{await guard.check();}catch(e){tailnetLibrary=null;await tailnet.close();usbEvent('mount-lost',e);if(backup)backup.cancel();error=usbError=recorder&&recorder.status().activeId?'The USB drive disconnected while a recording was saving.':e.message;await closeTransfer();try{await closeRecording('usb-unavailable');}catch(ignore){}await flushHornLocks();await diagnostics.detach('usb-unavailable');hornLocks=null;guard=null;if(library&&library.overviews)library.overviews.cancel();library=null;volume=null;usbSpeedTest=null;state='Drive unavailable';lastDiscovery=0;}}
  await flushHornLocks();
  if(measuredSpace&&library&&chosen&&chosen.mount===volume&&reserve.needed(chosen)&&captureEnabled()){
   var mayTrim=function(space){
    var busy=capturePressure()||(recorder&&recorder.queuedBytes>=1048576);
    return reserve.canTrim(space,recording.nowUs()-lastTrimUs,
      !!(recorder&&recorder.current&&recorder.writtenVideoPackets&&!recorder.error),busy);
   };
   if(mayTrim(chosen)){
    var fresh=chosen,token=volumeToken;
    var trim=function(){return library.trimOldest(async function(){
     await guard.check();
     fresh=await usb.space(volume);
     return fresh;
    },function(){
     if(closed||token!==volumeToken||!captureEnabled()||!mayTrim(fresh))throw Error('Retention deferred');
    });};
    try{
     var removed=backup && backup.withLibraryMutation ? await backup.withLibraryMutation(trim) : await trim();
     if(removed){chosen.free=(await usb.space(volume)).free;lastCount=0;}
     support.change('usb-retention',{outcome:removed?'removed':'no-eligible-clip',clip:removed,free:chosen.free,reserveBytes:chosen.reserveBytes});
    }catch(trimError){support.change('usb-retention',{outcome:'deferred',reason:String(trimError.message)});}
    finally{lastTrimUs=recording.nowUs();}
   }
  }
  if(library&&!library.catalogCounts){await refreshCounts();lastCount=now;}
  if(!volume){recordingCount=null;lockedRecordingCount=null;volumeToken=null;}
  await actions.run(lastControl.deleteAll,{volume:volume,volumeToken:volumeToken,pause:async function(){lastControl.continuous=false;state='Deleting recordings';await controls.write(status());},closeTransfer:closeTransfer,finish:async function(){stopReceiver();await closeRecording('delete-all');},remove:async function(){if(!library)throw Error('USB unavailable');state='Deleting recordings';await controls.write(status());var result=await library.removeAll();await refreshCounts();lastCount=0;lastDiscovery=0;return result;}});
  if(!captureEnabled()){await closeRecording(pauseReason());state=recordingAsleep?'Recording asleep':pauseDecision.temporaryPause?'Recording paused for remote backup':'Stopped';}
  else if(guard){if(recorder&&recorder.status().error){error=recorder.status().error;state=recorder.status().state;await closeRecording('fault');restartAt=now+5000000;}
   if(!recorder&&!finalizing&&captureEnabled()&&now>=restartAt){var drive=drives.filter(function(d){return d.mount===volume;})[0];if(drive&&drive.free<16*1024*1024){state='Storage full';error='Less than 16 MiB available';}else{var rec={onWriteFault:function(){return driveWriteFault.fault();},library:library,root:path.join(volume,'BimmerVision'),guard:guard,hornLocks:hornLocks,initialEvents:function(atUs){var events=[schemaEvent(),camera.camera.snapshot(atUs)],clock=telemetry.displayClock;
    if(clock && Math.abs(atUs-clock.sampleUs)<=35000000)events.push(clock);
    return events;}};if(config.recording&&typeof config.recording==='object'){if(Number.isInteger(config.recording.queueLimitBytes)&&config.recording.queueLimitBytes>=38&&config.recording.queueLimitBytes<=96*1024*1024)rec.queueLimit=config.recording.queueLimitBytes;if(Number.isInteger(config.recording.reorderWindow)&&config.recording.reorderWindow>=8)rec.reorderWindow=config.recording.reorderWindow;}rec.nowUs=recording.nowUs;
    rec.coverage=function(at){return video.current(camera.camera,at);};
    rec.adas={fork:o.forkAdas};
    recorder=new recording.Recorder(rec);supervisor=new video.Supervisor(camera.waking);supervision=null;error=null;state='Waiting for stream';}}
   if(recorder&&now>=restartAt){perception.start().catch(function(e){error=e.message;});mirror.start().catch(function(e){mirror.health('unavailable',e.message);});}if(recorder)state=recorder.status().state;
  }else{await closeRecording('usb-unavailable');state=usbError?'Drive unavailable':drives.length>1?'Select a USB drive':'Waiting for USB';}
  await runSpeedTest();
  var captureWanted=!!recorder;if(captureWanted&&now>=restartAt){camera.start().catch(function(e){camera.health('unavailable',e.message);});spawnReceiver();}else if(!captureWanted){stopReceiver();await camera.stop();}
  // The independent control loop supervises both packet and frame progress.
  if(!lastDashboardClock||now-lastDashboardClock>=((telemetry.displayClock?30:2)*1000000)){lastDashboardClock=now;telemetry.refreshClock();}
  if(now-lastTelemetry>30000000||!lastTelemetry){lastTelemetry=now;telemetry.connect(original).catch(function(e){error=e.message;});}
  if(recorder&&recorder.accepted&&now-lastClock>=1000000){lastClock=now;recorder.event(Object.assign({type:'clock'},recording.clock()),now);}
  var visit=phoneLease.get();
  var localRequested=!!(visit && (visit.continuous ? visit.localWifi : lastControl.transfer && lastControl.transfer.visit===visit.visit && lastControl.transfer.localWifi));
  var homeAddress=null;
  if(localRequested){try{homeAddress=wifiAddress('wlan0');}catch(ignore){}}
  if(transfer && transfer.primaryLocal && transfer.host!==homeAddress)await closeTransfer();
  if(library&&visit&&visit.visit && (transfer || !visit.background || Date.now()>=nextBackgroundAttempt)){try{if(!transfer){await closingTransfer;visit=phoneLease.get();if(!visit){await controls.write(status());return;}var keyFile=o.tlsKey||process.env.BV_TLS_KEY||path.join(root,'tls','key.pem'),certFile=o.tlsCert||process.env.BV_TLS_CERT||path.join(root,'tls','cert.pem');await io.safePath(keyFile,'file');await io.safePath(certFile,'file');var tls={key:await io.readFile(keyFile),cert:await io.readFile(certFile)};var address,primaryLocal=false;try{address=wifiAddress(process.env.BV_WIFI_INTERFACE);}catch(e){if(!homeAddress)throw e;address=homeAddress;primaryLocal=true;}var interfaces=os.networkInterfaces(),wifiInterface=Object.keys(interfaces).filter(function(name){return (interfaces[name]||[]).some(function(a){return a.address===address;});})[0];transfer=new (require('./transfer').Transfer)({library:library,rememberedPhonesFile:rememberedFile,carSettings:carSettings,backup:backup,status:status,reads:recordingReads,lease:function(){return phoneLease.get();},onPair:function(code){support.record('phone-pair',{status:code});},tls:tls,host:address,network:primaryLocal?localGate:new (require('./phone-network').NetworkGate)({interface:wifiInterface})});transfer.primaryLocal=primaryLocal;}var currentTransfer=transfer;if(currentTransfer.desiredVisit!==visit.visit||!currentTransfer.current){await currentTransfer.visit(visit.visit,visit.atMs);homeAddress=undefined;}if(transfer===currentTransfer){currentTransfer.heartbeat(visit.visit,visit.atMs);await updateLocalWifi(currentTransfer,visit,homeAddress);transferError='';nextBackgroundAttempt=0;}}catch(e){transferError=e.message;if(visit && visit.background)nextBackgroundAttempt=Date.now()+5000;await closeTransfer();}}
  else await closeTransfer();
  // The faster control loop publishes the same live state. Retain a fallback
  // heartbeat when that loop is stalled or has yet to complete its first write.
  if(lastControlPublicationUs===null||recording.nowUs()-lastControlPublicationUs>=500000)await controls.write(status());
 }
 async function loop(){try{busy=tick();await busy;}catch(e){error=String(e.message||e);process.stderr.write(error+'\n');try{await closeTransfer();await controls.write(status());}catch(ignore){}}busy=null;if(!closed)poll=setTimeout(loop,500);}
 async function stop(){if(closed)return;closed=true;await tailnet.close();parkedPlayback.close();await recordedDrives.close();await flushHornLocks();if(backup)await backup.close();clearTimeout(controlTimer);if(controlBusy)await controlBusy;await phoneLease.stop();if(library&&library.overviews)library.overviews.cancel();clearTimeout(poll);if(busy)try{await busy;}catch(ignore){}if(watchdog)clearInterval(watchdog);stopReceiver();telemetry.stop();if(driveState)await driveState.close();if(driveStateClosing)await driveStateClosing;if(perception)await perception.close();if(mirror)await mirror.close();if(camera)await camera.close();await closeTransfer();await closeRecording('shutdown');await driveWriteFault.saved;await flushHornLocks();state='Stopped';diagnostics.observe(status());await diagnostics.close();try{await controls.write(status());}catch(ignore){}}
 try{if(o.backup)backup=o.backup;else{var backupParent=o.preferencesRoot||'/var/opt/bimmervision-recorder/preferences';backup=new(require('./backup-service').BackupService)({capturePressure:capturePressure,directory:path.join(backupParent,'backup-'+uid),clientFile:o.googleClientFile||process.env.BV_GOOGLE_CLIENT_FILE||'/var/opt/bimmervision-recorder/google-drive-client.json',viewerConnected:function(){return !!transfer&&transfer.viewerConnected()||tailnet.viewerConnected();},stationaryPermitted:function(){var now=recording.nowUs();return require("./backup-speed-policy").permitted(telemetry.snapshot(now).speed,now);},context:function(){return {library:library,guard:guard,recording:status(),readRecording:status};}});await backup.init();}}catch(e){backup=null;backupError='Remote backup unavailable; local recording unchanged';}
 await phoneLease.start();await controls.write(status());controlLoop();await loop();if(backup)backup.start();return {stop:stop,status:status};
}
if(require.main===module){var service=null,stopping=false;function stop(){stopping=true;if(service)service.stop().then(function(){process.exit(0);},function(){process.exit(1);});}process.on('SIGTERM',stop);process.on('SIGINT',stop);start().then(function(s){service=s;if(stopping)stop();},function(e){process.stderr.write(String(e.stack||e)+'\n');process.exitCode=1;});}
module.exports={preparePreferences:preparePreferences,prepareControls:prepareControls,prepareQrResource:prepareQrResource,start:start,enrollment:enrollment,Controls:Controls,wifiAddress:wifiAddress};
