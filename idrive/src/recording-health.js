'use strict';
var display=require('./health-display');
function RecordingHealth(){this.lastWarningMs=-Infinity;this.reset();}
RecordingHealth.prototype.reset=function(){
 this.retryAt=-Infinity;this.enabled=false;this.enabledSince=null;this.hadHealthy=false;
 this.unhealthySince=null;this.healthySince=null;this.warned=false;this.lastWrite=null;this.progressAt=-Infinity;
 this.lastDrops=null;this.dropPending=false;this.backlogSince=null;this.bufferRetryAt=-Infinity;
 this.lastQualityKind=null;this.lastQualityWarningMs=-Infinity;this.qualityRetryAt=-Infinity;this.reportedIssue=null;
};
// Quality alerts have their own cooldown/retry: they must never delay an outage.
RecordingHealth.prototype.quality=function(metrics,now){
 var drops=metrics.applicationDroppedPackets;
 if(Number.isFinite(drops)&&drops>=0){
  if(drops>(this.lastDrops===null?0:this.lastDrops))this.dropPending=true;
  this.lastDrops=drops;
 }
 if(!display.bufferNearlyFull(metrics))this.backlogSince=null;
 else if(this.backlogSince===null)this.backlogSince=now;
 if(now<this.qualityRetryAt||now-this.lastQualityWarningMs<120000)return null;
 if(this.dropPending){
  this.dropPending=false;this.lastQualityKind='dropped';this.lastQualityWarningMs=now;
 }else{
  // A buffer advisory must never silence a subsequent loss of video.
  if(this.backlogSince===null||now-this.backlogSince<2000||now<this.bufferRetryAt)return null;
  this.lastQualityKind='buffer';this.bufferRetryAt=now+120000;
 }
 var warning=this.lastQualityKind==='dropped'?display.droppedWarning:display.bufferWarning;
 return {kind:'degraded',message:'BimmerVision\n'+warning+'\nCheck Recording Health when parked.'};
};
RecordingHealth.prototype.update=function(status,intent,now){
 status=status||{};intent=intent||{};
 if(intent.continuous===false){this.reset();return null;}
 var deliberatePause=status.recordingPausedForSleep===true||
  status.recordingPausedForBackup===true&&status.backup&&status.backup.configured&&status.backup.autoUpload&&status.backup.pauseRecording;
 if(deliberatePause&&Number.isFinite(status.heartbeatMonotonicUs)&&now*1000>=status.heartbeatMonotonicUs&&now*1000-status.heartbeatMonotonicUs<=5000000){
  this.enabledSince=now;this.unhealthySince=null;this.healthySince=null;this.backlogSince=null;this.warned=false;return null;
 }
 if(intent.continuous===true&&!this.enabled){this.enabled=true;this.enabledSince=now;}
 if(!this.enabled)return null;
 if(status.setupPending&&!this.hadHealthy){this.enabledSince=now;return null;}
 var metrics=status.metrics||{},heartbeat=status.heartbeatMonotonicUs,write=metrics.lastVideoWriteMonotonicUs;
 var heartbeatAge=now*1000-heartbeat,writeAge=now*1000-write;
 var video=display.view(status,now);
 var healthy=(!video||video.saving)&&status.state==='Recording'&&!!status.activeId&&Number.isFinite(heartbeat)&&heartbeatAge>=0&&heartbeatAge<=5000000&&Number.isFinite(write)&&write>0&&writeAge>=0&&writeAge<3000000;
 if(healthy){
  this.hadHealthy=true;this.unhealthySince=null;
  if(this.healthySince===null)this.healthySince=now;
  if(video)write=status.videoHealth.lastFrameUs;
  if(write!==this.lastWrite){this.lastWrite=write;this.progressAt=now;}
  if(this.warned&&now>=this.retryAt&&now-this.healthySince>=3000&&now-this.progressAt<=1000){this.warned=false;return {kind:'restored',message:'BimmerVision\nRecording restored.\nVideo is being saved again.'};}
  if(!video||!video.warning)this.reportedIssue=null;
  if(video&&video.warning&&this.reportedIssue!==video.warning&&now>=this.qualityRetryAt&&now-this.lastQualityWarningMs>=120000){
   this.reportedIssue=video.warning;this.lastQualityWarningMs=now;this.lastQualityKind='video';
   return {kind:'degraded',message:'BimmerVision\n'+video.warning+'.\nCheck Recording Health when parked.'};
  }
  return this.quality(metrics,now);
 }
 this.backlogSince=null;
 this.healthySince=null;
 if(this.unhealthySince===null)this.unhealthySince=now;
 var since=this.hadHealthy?this.unhealthySince:this.enabledSince,grace=['Storage full','Drive unavailable','Waiting for USB','Select a USB drive'].indexOf(status.state)>=0?2000:this.hadHealthy?5000:20000;
 if(status.activeId&&!status.error&&metrics.usbGrace&&heartbeatAge>=0&&heartbeatAge<=5000000&&
    !metrics.writeErrors&&(video&&video.buffering))return null;
 if(this.warned||now<this.retryAt||now-since<grace||now-this.lastWarningMs<120000)return null;
 this.warned=true;this.lastWarningMs=now;
 var detail=status.state==='Storage full'?'Recording stopped: USB full.\nFree space when parked.':status.state==='Drive unavailable'||status.state==='Waiting for USB'||status.state==='Select a USB drive'?'Recording interrupted.\nCheck the USB drive when parked.':'Recording interrupted.\nTrying to restore camera video.';
 if(video&&status.activeId)detail=video.label+'.\nCheck Recording Health when parked.';
 if(!Number.isFinite(heartbeat)||heartbeatAge>5000000)detail='Recorder not responding.\nCheck BimmerVision when parked.';
 if(status.resourceWarning&&heartbeatAge>=0&&heartbeatAge<=5000000)detail+='\n'+status.resourceWarning;
 return {kind:'interrupted',message:'BimmerVision\n'+detail};
};
RecordingHealth.prototype.deliveryFailed=function(kind,now){
 if(kind==='degraded'){
  if(this.lastQualityKind==='buffer'){this.bufferRetryAt=now+10000;return;}
  if(this.lastQualityKind==='video')this.reportedIssue=null;
  else this.dropPending=true;
  this.lastQualityWarningMs=-Infinity;this.qualityRetryAt=now+10000;return;
 }
 this.retryAt=now+10000;
 if(kind==='interrupted'){this.warned=false;this.lastWarningMs=-Infinity;}
 else if(kind==='restored')this.warned=true;
};
module.exports={RecordingHealth:RecordingHealth};
