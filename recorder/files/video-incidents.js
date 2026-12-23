'use strict';
const incidents=new Set(['usb-stalled','usb-pressure','limited-coverage','timestamp-stalled','write-lag','receiver-down',
 'no-input','camera-unavailable','possible-freeze','missing-recovery','camera-degraded','clip-check']);
const events=new Set(['mosaic-confirmed','mosaic-command','requested','observed','released','yielding','unavailable',
 'activation-unconfirmed','transport-error','read-timeout','service-unavailable','camera-gap','camera-off','camera-wake',
 'camera-sleep','release-skipped','parking-recheck','profile-verified','profile-save-failed','still-parking','release-confirmed','parking','parking-moving','other','idle','mosaic','stale','reconnecting','other-view']);
const hex=x=>typeof x==='string'&&/^[0-9a-f]{6}$/.test(x)?x:null;
function fields(o,keys){
 const out={};
 for(const k of keys)if(o&&Number.isFinite(o[k]))out[k]=o[k];
 return out;
}
function system(sample,previous){
 const sys=sample.system||{},out={},mem=sys.memoryBytes;
 if(mem&&Number.isFinite(mem.availableBytes))out.availableMiB=Math.round(mem.availableBytes/1048576);
 const t=sys.cpuTicks,old=previous&&previous.system.cpuTicks;
 if(t&&old){
  const delta=Object.keys(t).reduce((sum,k)=>sum+t[k]-old[k],0);
  const idle=t.idle-old.idle+t.ioWait-old.ioWait;
  if(delta>0&&idle>=0&&idle<=delta){
   out.cpuPercent=Math.round(100*(1-idle/delta));
   out.ioWaitPercent=Math.round(100*(t.ioWait-old.ioWait)/delta);
  }
 }
 return out;
}
// Aggregate short spikes between regular health records. Lifetime maxima
// belong in the diagnostics file, never in a current pressure decision.
class Incidents {
 constructor(){
  this.history=[];this.next=-Infinity;this.until=-Infinity;this.seq=0;
  this.prev=null;this.serial=0;this.active=false;this.busyUntil=-Infinity;
 }
 sample(s,now,sink,resources){
  const v=s.videoHealth||{},h=s.supervision||{},m=s.metrics||{},w=s.cameraWatchdog||{};
  const us=s.heartbeatMonotonicUs;
  const recent=at=>Number.isFinite(at)&&us>=at&&us-at<=5000000;
  if((recent(v.lastWriteUs)&&v.writeMs>=1000)||(recent(v.lastSyncUs)&&v.syncMs>=2000)||
   v.writePendingMs>=1000||v.syncPendingMs>=2000||h.throttle)this.busyUntil=now+5000;
  if(now<this.next)return;
  this.next=now+1000;
  const tr=s.transfer||{},dl=tr.viewerTraffic||tr.download||{},b=s.backup||{},p=s.parkedPlayback||{};
  const row=Object.assign({atMs:now,hex:hex(w.hex),issue:incidents.has(h.issue)?h.issue:null,
   coverage:['unknown','limited','mosaic','off','other'].includes(h.coverage)?h.coverage:null,
   healthy:h.healthy===true,stalled:v.stalledTimestamp===true,repeated:v.repeatedPicture===true,
   adas:Object.assign({running:!!(s.adas&&s.adas.running)},fields(s.adas,['launches','subscribed','samples','skipped'])),
   backup:b.state==='Uploading'||b.diagnosticPhase==='uploading'||b.state==='Verifying',
   playback:!!(p.playing||p.active||p.position!=null),downloadBps:dl.complete||dl.endedAtMs!=null?0:Number(dl.bytesPerSecond)||0,
   camera:fields(w.activation,['attempts','confirmations','preemptions','unconfirmed','transportErrors','stillOff','serviceUnavailable','readTimeouts','wakes']),
   timing:Object.assign({wake:!!(h.timing&&h.timing.wake)},fields(h.timing,['readMs','requestMs','confirmedMs','packetMs','incomingMs','savedMs'])),
   missingIntra:v.missingIntra===true,recovering:h.recovering===true,
   integrity:['sampled','no-frames','no-recovery','damaged','unverified'].includes(v.lastIntegrity)?v.lastIntegrity:null,
   faults:fields(s.degradation,['top','side','recorderRaw']),events:[]},
   fields(resources,['cpuPercent','availableMiB','ioWaitPercent','appSampleMs']),
   fields(h,['restarts','failures','retryMs','lastRestartUs','exits','exitFailures','lastExitUs']),
   fields(v,['startedUs','packetUs','incomingUs','lastFrameUs','lastIntraUs','flushedFrameUs','lastSyncUs','lastWriteUs','incomingFrames','recordedFrames','incomingFps','savedFps',
    'malformed','incomplete','missingSources','queueGrowthBps','gapCount','gapUs','writeMs','syncMs','writePendingMs','syncPendingMs']),
   fields(m,['packets','writtenVideoPackets','applicationDroppedPackets','observedSequenceGaps','queuedBytes','queueLimit','writeErrors']));
  if(v.lastGap)row.lastGap=fields(v.lastGap,['fromUs','toUs']);
  for(const name of ['receiver','cameraReader','mirror','perception'])row[name]=!!(s.helpers&&s.helpers[name==='cameraReader'?'camera':name]);
  for(const e of Array.isArray(w.events)?w.events.slice(-16):[]){
   if(!e||!Number.isSafeInteger(e.seq)||e.seq<=this.seq)continue;
   this.seq=e.seq;
   if(events.has(e.kind)&&Number.isSafeInteger(e.atUs))row.events.push({kind:e.kind,atUs:e.atUs,hex:hex(e.hex)});
  }
  const prev=this.prev;this.prev=row;
  const increased=key=>row[key]>((prev&&prev.startedUs===row.startedUs&&prev[key])||0);
  const outage=Number.isFinite(v.lastFrameUs)&&us-v.lastFrameUs>=3000000;
  const trigger=row.issue||(increased('exits')?'receiver-exit':outage?'frame-outage':
   increased('applicationDroppedPackets')?'dropped':
   increased('gapCount')?'frame-gap':increased('restarts')?'receiver-restart':
   increased('writeErrors')?'write-failure':increased('malformed')?'malformed':
   increased('observedSequenceGaps')?'rtp-gap':row.events.some(e=>e.kind==='activation-unconfirmed')?'activation-unconfirmed':null);
  const begin=trigger&&trigger!==this.lastTrigger;
  this.lastTrigger=trigger;
  this.history.push(row);
  while(this.history.length>61||now-this.history[0].atMs>60000)this.history.shift();
  if(this.active&&now>this.until)this.finish(sink,now);
  if(begin&&!this.active){
   this.active=true;this.serial++;this.until=now+30000;
   sink.log('incident-start',{serial:this.serial,reason:trigger,atMs:now});
   for(const r of this.history)sink.log('incident-sample',Object.assign({serial:this.serial},r));
  }else if(this.active){
   if(begin)this.until=now+30000;
   sink.log('incident-sample',Object.assign({serial:this.serial},row));
  }
  if(this.active&&now>=this.until)this.finish(sink,now);
 }
 finish(sink,now){
  if(this.active)sink.log('incident-end',{serial:this.serial,atMs:now,partial:now<this.until});
  this.active=false;
 }
}
module.exports={Incidents,system};
