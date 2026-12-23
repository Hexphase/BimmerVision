'use strict';
const {validSpeed}=require('./recording-sleep');
const S=1000000;
function coverage(hex){
 if(!hex)return 'unknown';
 if(hex.startsWith('00'))return 'off';
 if(/^3432/.test(hex))return 'other';
 if(/^(32|33)32(07|09|0a)$/.test(hex))return 'mosaic';
 if(/^(01|02|03|32|33)/.test(hex))return 'limited';
 return 'other';
}
function current(control,now){
 const age=now-control.observedAtUs;
 return control.send&&!control.stateUnavailable&&age>=0&&age<=2500000?coverage(control.current):'unknown';
}
function elapsed(start,end){return Number.isFinite(end)&&end>=start?Math.round((end-start)/1000):null;}
class Supervisor {
 constructor(waking){
  this.waking=!!waking;
  this.restarts=0;this.failures=0;this.retryAt=0;this.lastRestart=null;
  this.goodSince=null;this.failed=false;this.viewSince=null;this.limitedSince=null;
  this.firstRead=null;this.firstConfirm=null;this.firstRequest=null;
  this.exits=0;this.exitFailures=0;this.exitRetryAt=0;this.lastExit=null;
 }
 exited(now){
  this.exits++;this.lastExit=now;this.failed=true;this.goodSince=null;
  this.exitRetryAt=now+Math.min(60,Math.pow(2,Math.min(6,this.exitFailures++)))*S;
 }
 sample(now,v,m,w,live,speed,degradation){
  const view=coverage(w.hex),own=w.hex==='323207'&&w.activation&&w.activation.phase==='confirmed';
  if(w.hex&&this.firstRead==null)this.firstRead=now;
  if(w.activation&&w.activation.phase==='pending'&&this.firstRequest==null)this.firstRequest=now;
  if(own){
   if(this.firstConfirm==null)this.firstConfirm=now;
   if(this.viewSince==null)this.viewSince=now;
  }else this.viewSince=null;
  const moving=validSpeed(speed,now)&&speed.value*(speed.unit==='mph'?1.609344:1)>=15;
  if(view==='limited'&&moving){
   if(this.limitedSince==null)this.limitedSince=now;
  }else this.limitedSince=null;
  const prolonged=this.limitedSince!=null&&now-this.limitedSince>=10*S;
  const age=t=>now-(t==null?v.startedUs:t);
  const fill=m.queueLimit>0?m.queuedBytes/m.queueLimit:0;
  const blocked=v.writePendingMs>=3000||v.syncPendingMs>=3000||
    (v.firstFrameUs!=null&&age(v.lastFrameUs)<3*S&&age(Math.max(v.firstFrameUs,v.lastSyncUs||0))>6*S);
  // Back off transfers while there is still ample buffer. A short burst
  // should not report a failed recording or trigger camera recovery.
  const pressure=blocked||fill>=0.5||fill>=0.25&&v.queueGrowthBps>0;
  const throttle=pressure||(m.queuedBytes>=2*1024*1024&&
    (v.writePendingMs>=1000||v.syncPendingMs>=1000));
  const inputLost=age(v.incomingUs)>=3*S;
  const savedLost=age(v.lastFrameUs)>=3*S;
  const stalled=!!v.stalledTimestamp;
  const frames=live&&v.lastFrameUs!=null&&!savedLost&&!stalled&&!blocked&&
   (this.lastExit==null||v.lastFrameUs>this.lastExit);
  const stable=frames&&!inputLost;
  if(!stable)this.goodSince=null;
  else if(this.goodSince==null)this.goodSince=now;
  if(this.goodSince!=null&&now-this.goodSince>=3*S)this.failed=false;
  if(this.goodSince!=null&&now-this.goodSince>=30*S){this.failures=0;this.exitFailures=0;}
  const healthy=frames&&!this.failed;
  let issue=null;
  if(blocked)issue='usb-stalled';
  else if(pressure)issue='usb-pressure';
  else if(prolonged||view==='mosaic'&&v.missingSources>0)issue='limited-coverage';
  else if(stalled)issue='timestamp-stalled';
  else if(savedLost&&!inputLost)issue='write-lag';
  else if(!live)issue='receiver-down';
  else if(inputLost&&own)issue='no-input';
  else if(inputLost&&view==='unknown')issue='camera-unavailable';
  else if(inputLost&&view==='off')issue='waiting-camera';
  else if(v.repeatedPicture)issue='possible-freeze';
  else if(v.missingIntra)issue='missing-recovery';
  else if(degradation&&(degradation.top===1||degradation.side===1))issue='camera-degraded';
  else if(v.lastIntegrity&&v.lastIntegrity!=='sampled')issue='clip-check';
  if(blocked||stalled||savedLost&&v.lastFrameUs!=null)this.failed=true;

  // Wait a full five seconds after the latest handoff. Never reset the
  // camera client, take over another view or restart for a slow writer.
  const since=Math.max(this.viewSince||0,v.incomingUs==null?v.startedUs:v.incomingUs);
  const restart=!!(live&&own&&inputLost&&now-since>=5*S&&now>=this.retryAt&&
   !throttle&&!m.writeErrors&&!v.writePendingMs&&!v.syncPendingMs&&fill<0.125&&
   !(v.queueGrowthBps>0&&m.queuedBytes>1024*1024));
  if(restart){
   this.restarts++;this.lastRestart=now;this.failed=true;
   this.retryAt=now+Math.min(120,10*Math.pow(2,Math.min(this.failures++,4)))*S;
  }
  const start=v.startedUs;
  return {healthy,issue,coverage:view,prolonged,throttle,restart,receiverUp:live,
   restarts:this.restarts,lastRestartUs:this.lastRestart,failures:this.failures,
   exits:this.exits,lastExitUs:this.lastExit,exitFailures:this.exitFailures,
   retryMs:Math.max(0,Math.ceil((Math.max(this.retryAt,this.exitRetryAt)-now)/1000)),
   recovering:this.failed&&!healthy,goodSinceUs:this.goodSince,
   timing:{wake:this.waking,readMs:elapsed(start,this.firstRead),requestMs:elapsed(start,this.firstRequest),
    confirmedMs:elapsed(start,this.firstConfirm),packetMs:elapsed(start,v.firstPacketUs),
    incomingMs:elapsed(start,v.firstInputUs),savedMs:elapsed(start,v.firstFrameUs)}};
 }
}
module.exports={Supervisor,coverage,current};
