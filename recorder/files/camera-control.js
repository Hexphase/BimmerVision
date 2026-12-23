'use strict';
const {TARGET}=require('./camera-profile');
var READ='call 0x3003 1 17 1',CHANGE='call 0x3003 1 20 1 ';
var definition={source:'ICAM.XView3D',serviceId:12291,instanceId:1,majorVersion:1,currentStateGetter:17,stateEvent:32777,changePerspectiveMethod:20,requestedStateHex:TARGET,pollIntervalMs:1000,requestIntervalMs:5000,profile:'iDrive7 Surround View, live-verified native DR_STANDBY/MODE_MOSAIK/perspective7',entitlementIndependence:'Not verified on an unentitled car; no entitlement or provisioning is modified.'};
const GUARD_US=10000000, FRESH_US=2500000, CONFIRM_US=3000000;
const RETRY_US=5000000, BACKOFF_US=15000000, LATE_MS=700;
const MODES=new Set([0,1,2,3,4,5,6,7,8,9,10,11,12,13,20,30,40,50,60]);
function ready(hex){
 return typeof hex==='string' && /^[0-9a-f]{6}$/.test(hex) && !hex.startsWith('ff') &&
   !hex.endsWith('ff') && MODES.has(parseInt(hex.slice(2,4),16));
}
// Evaluate simulated profiles with exactly the same deadlines and takeover
// rules as the recorder. Only a getter sent after the request can confirm it.
function activationResult(request,state,now,postRequestRead){
 if(!ready(state))return 'unavailable';
 if(state!==request.target && state!==request.restore)return 'yielding';
 if(now<request.at||now-request.at>CONFIRM_US)return 'unconfirmed';
 return state===request.target && postRequestRead?'confirmed':'pending';
}
// Pure evidence check, also used by offline replays. A match alone says
// nothing about video delivery. This function never chooses a wire command.
function profileResult(target,state,confirmedUs,videoUs){
 if(state!==target || !Number.isSafeInteger(confirmedUs))return 'mismatch';
 return Number.isSafeInteger(videoUs)&&videoUs>confirmedUs?'verified':'no-video';
}

class CameraControl {
 constructor(o={}){
  this.nowUs=o.nowUs||(o.nowMs?()=>o.nowMs()*1000:require('./recorder').nowUs);
  this.wallMs=o.wallMs||Date.now;
  this.onEvent=o.onEvent||function(){};
  this.videoAtUs=o.videoAtUs||(()=>null);
  this.saveProfile=o.saveProfile||function(){};
  this.verifiedProfile=o.profile===TARGET?TARGET:null;
  this.counters={attempts:0,confirmations:0,unconfirmed:0,stillOff:0,preemptions:0,
   transportErrors:0,serviceUnavailable:0,readTimeouts:0,wakes:0,gaps:0,viewLosses:0};
  this.send=null;
  this.closing=null;
  this.observations=[];
  this.reset();
 }
 reset(){
  this.current=null;
  this.observedAtUs=null;
  this.stateUnavailable=true;
  this.read=null;
  this.nextPoll=0;
  this.lastFast=null;
  this.wallOffset=null;
  this.resumePending=false;
  this.recovery=false;
  this.guard();
 }
 guard(){
  this.disown();
  this.offSince=null;
  this.settled=false;
  this.misses=0;
  this.nextRequest=0;
 }
 disown(){
  this.owned=false;
  this.pending=null;
  this.confirmedUs=null;
  this.restore=null;
 }
 start(send,waking=false){
  if(this.closing)this.finishClose(false);
  this.reset();
  this.observations=[];
  this.send=send;
  if(waking)this.wake();
 }
 wake(gap=false){
  this.guard();
  this.resumePending=false;
  if(gap){
   this.counters.gaps++;
   this.emit('camera-gap','Waiting for stable OFF after a state or clock gap');
  }else{
   this.counters.wakes++;
   this.emit('camera-wake','Waiting for stable OFF after recording sleep');
  }
 }
 // hrtime can pause during suspend. A jump in the wall clock is reason
 // to discard old ownership, never evidence that the camera is free.
 checkGap(now){
  const offset=this.wallMs()-now/1000;
  const jumped=this.wallOffset!=null&&Math.abs(offset-this.wallOffset)>2500;
  this.wallOffset=offset;
  if(jumped || (!this.stateUnavailable&&this.observedAtUs!=null && (now<this.observedAtUs||now-this.observedAtUs>FRESH_US))){
   this.resumePending=true;
   if(this.read)this.read.discard=true;
   this.invalidate('Camera observation or clock gap');
  }
 }
 stalled(now){
  if(!this.read||now-this.read.at<=FRESH_US)return false;
  if(!this.read.expired){
   this.read.expired=true;
   this.counters.readTimeouts++;
   this.lastFailure='read-timeout';
   this.resumePending=true;
   this.emit('read-timeout','Camera getter did not answer in time');
   this.invalidate('Camera read timed out');
  }
  return true;
 }
 status(){
  const phase=!this.send?'inactive':this.closing?'closing':this.stateUnavailable?'unavailable':
    this.pending?'pending':this.owned?'confirmed':this.current&&this.current.startsWith('00')?
    (this.misses?'retry':'waiting'):'yielding';
  return Object.assign({phase,verifiedProfile:this.verifiedProfile,lastFailure:this.lastFailure||null},this.counters);
 }
 emit(state,reason){
  const event={type:'camera-control',schemaVersion:1,source:definition.source,state,reason,
    currentStateHex:this.current,requestOwned:this.owned,requestPending:!!this.pending};
  if(state==='requested')event.requestedStateHex=TARGET;
  try{this.onEvent(event,this.nowUs());}catch(ignore){}
 }
 invalidate(reason){
  this.guard();
  this.recovery=false;
  this.current=null;
  // Keep the last good timestamp for stale-reader backoff, never for ownership.
  this.stateUnavailable=true;
  this.remember(null);
  this.emit('unavailable',reason);
  if(this.closing)this.finishClose(false);
 }
 transportError(serviceMissing=false){
  if(serviceMissing)this.counters.serviceUnavailable++;
  else this.counters.transportErrors++;
  this.lastFailure=serviceMissing?'service-unavailable':'transport-error';
  this.read=null;
  this.emit(this.lastFailure,serviceMissing?'XView3D service unavailable':'Camera transport reported a failure');
  this.invalidate('Cannot establish camera state');
 }
 write(command){
  if(!this.send)return false;
  try{this.send(command);return true;}catch(e){this.transportError();return false;}
 }
 poll(){
  if(this.read||!this.send)return;
  const now=this.nowUs();
  this.read={at:now,closing:this.closing,request:this.pending};
  this.nextPoll=now+1000000;
  this.write(READ);
 }
 // A distance/speed threshold can prompt a fresh read. It cannot establish
 // whether the driver still has a factory view open.
 recover(){
  if(!this.send||this.closing||this.stateUnavailable||this.pending||this.owned)return;
  this.recovery=true;
  this.emit('parking-recheck','Waiting for the camera to report OFF');
  this.poll();
 }
 tick(){
  if(!this.send||this.closing)return;
  const now=this.nowUs();
  this.checkGap(now);
  // No call IDs. Drain a late reply or let the stale reader restart.
  if(this.stalled(now))return;
  if(now>=this.nextPoll)this.poll();
 }
 observe(value,source){
  if(!this.send)return;
  const now=this.nowUs(),hex=typeof value==='string'?value.toLowerCase():'';
  this.checkGap(now);
  const read=source==='poll'?this.read:null;
  if(source==='poll'&&!read)return;
  const stalled=this.stalled(now);
  if(read)this.read=null;
  if(stalled || !this.send)return;
  // During shutdown, drain superseded regular polls too. checkClose
  // requires a separate getter started in this shutdown generation.
  if(read&&read.discard&&!this.closing)return;
  if(!ready(hex)){this.invalidate('Camera state unavailable or still initializing');return;}
  if(this.closing){this.checkClose(hex,read);return;}
  if(this.resumePending)this.wake(true);
  const previous=this.current;
  // A newer notification can supersede an in-flight getter. In particular
  // an old OFF reply must never undo an intervening parking notification.
  if(!read&&this.read&&hex!==previous)this.read.discard=true;
  this.current=hex;
  this.observedAtUs=now;
  this.stateUnavailable=false;
  this.remember(hex,now);
  const changed=previous!==hex;
  if(this.pending){
   const result=activationResult(this.pending,hex,now,read&&read.request===this.pending);
   if(result==='unconfirmed'){
    if(read&&read.request===this.pending&&hex===this.pending.restore)this.counters.stillOff++;
    this.ignored();
   }
   else if(result==='confirmed')this.confirm(now);
   else if(result==='yielding'){
    this.counters.preemptions++;
    this.disown();
   }
  }
  if(hex===TARGET){
   if(this.owned&&read)this.verifyVideo(now);
   this.offSince=null;
  }else if(!hex.startsWith('00')){
   if(this.owned)this.counters.preemptions++;
   this.disown();
   this.offSince=null;
   this.misses=0;
   if(changed)this.emit('yielding','Another camera view is active');
  }else{
   if(this.owned){
    this.disown();
    this.counters.viewLosses++;
    this.nextRequest=now+RETRY_US;
    this.emit('camera-off','Recorder view returned to OFF');
   }
   if(changed||this.offSince==null)this.offSince=now;
   const parkingReleased=this.settled && previous && /^(01|02|03)/.test(previous);
   if(parkingReleased&&(this.lastFast==null||now-this.lastFast>=RETRY_US)){
    this.nextRequest=now;
    this.lastFast=now;
   }
   if(read && !this.pending && (this.settled||now-this.offSince>=GUARD_US) && now>=this.nextRequest){
    this.activate(now);
   }
  }
  if(changed)this.emit('observed','Camera state notification/getter');
 }
 activate(now){
  if(this.closing||this.pending||this.owned||!ready(this.current)||!this.current.startsWith('00'))return;
  this.restore=this.current;
  // A saved profile is evidence only. The sole permitted live target is standby.
  this.pending={at:now,target:TARGET,restore:this.restore};
  this.counters.attempts++;
  this.nextRequest=now+(this.misses>=2?BACKOFF_US:RETRY_US);
  if(this.write(CHANGE+TARGET)){
   this.emit('requested',this.recovery?'Parking view released, awaiting readback':'Awaiting camera readback');
   this.recovery=false;
  }
 }
 confirm(now){
  this.pending=null;
  this.owned=true;
  this.settled=true;
  this.confirmedUs=now;
  this.misses=0;
  this.lastFailure=null;
  this.counters.confirmations++;
  this.emit('mosaic-confirmed','Requested camera state read back');
 }
 ignored(){
  this.disown();
  this.misses++;
  this.counters.unconfirmed++;
  this.lastFailure='activation-unconfirmed';
  this.emit('activation-unconfirmed','No matching camera readback before deadline');
 }
 verifyVideo(now){
  if(this.verifiedProfile)return;
  const at=this.videoAtUs();
  if(at>now||profileResult(TARGET,this.current,this.confirmedUs,at)!=='verified')return;
  this.verifiedProfile=TARGET;
  this.emit('profile-verified','Matching camera readback followed by recorded video');
  try{
   this.saving=Promise.resolve(this.saveProfile(TARGET)).catch(()=>this.emit('profile-save-failed','Could not persist camera profile'));
  }catch(e){this.emit('profile-save-failed','Could not persist camera profile');}
 }
 // Read through the existing transport. An outstanding regular getter must
 // drain before a new getter can authorize restoration. Never restore a
 // parking view, a guessed OFF value, or a cached state on timeout.
 stop(release=true){
  if(this.closing){
   const done=this.closing.done;
   if(!release)this.finishClose(false);
   return done;
  }
  const now=this.nowUs();
  if(this.send)this.checkGap(now);
  if(this.pending && now-this.pending.at>CONFIRM_US)this.ignored();
  if(!release||!this.send||(!this.pending&&!this.owned)||this.stateUnavailable||
      this.observedAtUs==null||now<this.observedAtUs||now-this.observedAtUs>FRESH_US||
      !this.restore||!this.restore.startsWith('00')){
   this.send=null;this.disown();return Promise.resolve(false);
  }
  const close={};
  close.done=new Promise(resolve=>{close.resolve=resolve;});
  this.closing=close;
  close.timeout=setTimeout(()=>{
   this.emit('release-skipped','No fresh camera response before shutdown');
   this.finishClose(false);
  },1400);
  this.poll();
  return close.done;
 }
 checkClose(hex,read){
  const close=this.closing;
  if(hex!==TARGET && !(this.pending&&hex===this.restore)){
   this.emit('release-skipped','Camera view changed during shutdown');
   this.finishClose(false);return;
  }
  if(!read)return;
  if(read.closing!==close){this.poll();return;}
  if(hex===TARGET){
   this.current=hex;
   if(this.pending){
    const now=this.nowUs();
    if(activationResult(this.pending,hex,now,read.request===this.pending)!=='confirmed'){
     this.ignored();this.finishClose(false);return;
    }
    this.confirm(now);
   }
   const sent=this.write(CHANGE+this.restore);
   if(sent)this.emit('released','Sent previously observed OFF state after fresh readback');
   this.finishClose(sent);
  }else if(!close.late){
   close.late=setTimeout(()=>{if(this.closing===close)this.poll();},LATE_MS);
  }else this.finishClose(false);
 }
 finishClose(sent){
  const close=this.closing;
  if(!close)return;
  clearTimeout(close.timeout);clearTimeout(close.late);
  this.closing=null;
  this.send=null;
  this.disown();
  close.resolve(sent);
 }
}
CameraControl.prototype.remember=function(hex,atUs){this.observations.push({hex:hex,atUs:atUs==null?this.nowUs():atUs});if(this.observations.length>128)this.observations.shift();};
CameraControl.prototype.snapshot=function(atUs){var sample=null;for(var i=this.observations.length-1;i>=0;i--){if(this.observations[i].atUs<=atUs){sample=this.observations[i];break;}}var valid=this.send&&sample&&sample.hex&&atUs-sample.atUs<=2500000;return {type:'camera-control',schemaVersion:1,source:definition.source,state:'snapshot',reason:valid?'Camera state at segment start':'No fresh camera state at segment start',currentStateHex:valid?sample.hex:null,observedAtUs:valid?sample.atUs:null};};
module.exports={CameraControl,definition,profileResult,activationResult};
