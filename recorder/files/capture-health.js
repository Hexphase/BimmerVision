'use strict';
// Frame timestamps come from capture, including when a USB write completes late.
const io=require('./io'),fs=require('fs'),archive=require('./archive'),path=require('path');
const SECOND=1000000;
function age(now,t){return t==null||t>now?null:Math.round((now-t)/1000);}
function segment(){
 return {recordedFrames:0,recoveryFrames:0,gapCount:0,gapUs:0,gaps:[],limitedUs:0,unknownUs:0,mosaicUs:0};
}
function gap(q,fromUs,toUs){
 if(fromUs==null||toUs-fromUs<=SECOND)return;
 q.gapCount++;q.gapUs+=toUs-fromUs;
 if(q.gaps.length<64)q.gaps.push({fromUs,toUs});
 else q.gapsTruncated=true;
}
function driveQuality(clips){
 const out={checked:0,unknown:0,issues:0,frames:0,gapCount:0,gapSeconds:0,limitedSeconds:0,unknownSeconds:0};
 for(const m of clips){
  const q=m.quality;
  if(!q||!q.integrity||!Number.isSafeInteger(q.recordedFrames)||q.recordedFrames<0){out.unknown++;continue;}
  out.checked++;
  if(q.integrity!=='sampled'||!q.recoveryFrames)out.issues++;
  out.frames+=q.recordedFrames;
  for(const pair of [['gapCount','gapCount'],['gapUs','gapSeconds'],['limitedUs','limitedSeconds'],['unknownUs','unknownSeconds']]){
   const v=q[pair[0]];
   if(Number.isSafeInteger(v)&&v>0)out[pair[1]]+=v/(pair[0]==='gapCount'?1:SECOND);
  }
 }
 return out.checked?out:null;
}
// A bounded readback of actual records, in addition to parsing every written
// batch. Never load a full clip into memory or report a full decode.
async function checkSegment(c,guard){
 const q=c.manifest.quality;
 if(!q.recordedFrames)return 'no-frames';
 if(!q.recoveryFrames)return 'no-recovery';
 let fd;
 try{
  await guard.check();
  fd=await io.open(path.join(c.dir,'capture.bvr'),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  await guard.check(fd);
  if((await io.fstat(fd)).size!==c.bytes||archive.checkHeader(await io.readAt(fd,16,0)))return 'damaged';
  for(const offset of new Set([c.firstRecoveryPacket,c.lastVideoPacket])){
   if(!Number.isSafeInteger(offset)||offset<16)return 'unverified';
   const h=archive.recordHeader(await io.readAt(fd,24,offset));
   if(h.type!==1)return 'damaged';
   const data=await io.readAt(fd,h.payloadBytes,offset+24);
   if(data.length!==h.payloadBytes||archive.crc32(data)!==h.crc)return 'damaged';
  }
  return 'sampled';
 }catch(e){return 'unverified';}
 finally{if(fd!=null)await io.close(fd);}
}

class Progress {
 constructor(start){
  this.start=start;
  this.input=0;this.output=0;this.malformed=0;this.incomplete=0;
  this.lastFrame=this.lastInput=this.lastPacket=this.lastIntra=null;
  this.firstPacket=this.firstInput=this.firstFrame=null;
  this.lastSync=this.lastWrite=this.pendingWrite=this.pendingSync=null;
  this.flushedFrame=null;
  this.window=[];this.quality=null;this.gapCount=0;this.gapUs=0;
  this.sources=new Map();
  this.expected=0;this.candidate=0;this.countSince=0;this.missing=0;this.nextCount=0;
 }
 packet(at){
  this.lastPacket=at;
  if(this.firstPacket==null)this.firstPacket=at;
 }
 received(unit){
  this.input++;
  if(this.firstInput==null)this.firstInput=unit.atUs;
  this.lastInput=Math.max(this.lastInput||0,unit.atUs);
 }
 lost(reason){
  if(reason==='malformed-rtp'||reason==='invalid-nal'||reason==='malformed-fu'||reason==='malformed-stap')this.malformed++;
  else if(reason!=='rtp-sequence-gap'&&reason!=='ssrc-retired')this.incomplete++;
 }
 recorded(c,unit){
  const t=unit.atUs,q=c.manifest.quality;
  const from=this.lastFrame==null?c.manifest.startMonotonicUs:this.lastFrame;
  if(t-from>SECOND){
   gap(q,from,t);this.gapCount++;this.gapUs+=t-from;this.lastGap={fromUs:from,toUs:t};
  }
  const duration=Math.max(0,Math.min(SECOND,t-from));
  q[c.coverage==='mosaic'&&!this.missing?'mosaicUs':c.coverage==='limited'||this.missing?'limitedUs':'unknownUs']+=duration;
  if(this.firstFrame==null)this.firstFrame=t;
  this.lastFrame=Math.max(this.lastFrame||0,t);
  this.output++;q.recordedFrames++;
  if(unit.idr){
   this.lastIntra=t;q.recoveryFrames++;
   if(c.firstRecoveryPacket==null)c.firstRecoveryPacket=c.lastVideoPacket;
  }
  // Compare compressed slice bytes only. Repetition is a suspicion, never
  // proof of a frozen scene or grounds to commandeer a different view.
  let s=this.sources.get(unit.ssrc);
  if(!s){
   if(this.sources.size>=8)this.sources.delete(this.sources.keys().next().value);
   s={timeAt:t,changeAt:t};this.sources.set(unit.ssrc,s);
  }
  if(c.coverage!=='mosaic'){
   this.expected=0;this.candidate=0;this.missing=0;this.nextCount=0;
  }
  if(s.timestamp!==unit.rtpTimestamp||t-s.seen>SECOND)s.timeAt=t;
  s.timestamp=unit.rtpTimestamp;
  if(s.previous!==unit.signature&&s.prior!==unit.signature||t-s.seen>SECOND)s.changeAt=t;
  s.prior=s.previous;s.previous=unit.signature;s.seen=t;
  // Learn concurrent RTP sources only after a sustained overlap. A single
  // composite source cannot identify the individual camera lenses.
  if(c.coverage==='mosaic'&&t>=this.nextCount){
   this.nextCount=t+500000;
   let count=0;
   for(const source of this.sources.values())if(t-source.seen<=SECOND)count++;
   if(this.candidate!==count){this.countSince=t;this.candidate=count;}
   if(t-this.countSince>=5*SECOND){
    this.expected=Math.max(count,this.expected);
    this.missing=this.expected-count;
   }else if(count>=this.expected)this.missing=0;
  }
 }
 snapshot(now,queued){
  const a=this.window;
  if(!a.length||now-a[a.length-1].t>=500000){
   a.push({t:now,i:this.input,o:this.output,q:queued});
   while(a.length>1&&now-a[0].t>5000000)a.shift();
  }
  const dt=(now-a[0].t)/SECOND;
  const rate=n=>dt>=1?Math.round(n*10/dt)/10:null;
  let stalled=false,repeated=false;
  for(const s of this.sources.values()){
   if(now-s.seen>SECOND)continue;
   if(s.seen-s.timeAt>=3*SECOND)stalled=true;
   if(s.seen-s.changeAt>=5*SECOND)repeated=true;
  }
  return {startedUs:this.start,firstPacketUs:this.firstPacket,firstInputUs:this.firstInput,firstFrameUs:this.firstFrame,
   packetUs:this.lastPacket,incomingUs:this.lastInput,lastFrameUs:this.lastFrame,lastIntraUs:this.lastIntra,
   incomingFrames:this.input,recordedFrames:this.output,incomingFps:rate(this.input-a[0].i),savedFps:rate(this.output-a[0].o),
   malformed:this.malformed,incomplete:this.incomplete,missingSources:this.missing,stalledTimestamp:stalled,repeatedPicture:repeated,
   missingIntra:this.firstPacket!=null&&now-(this.lastIntra==null?this.firstPacket:this.lastIntra)>15*SECOND,
   writePendingMs:age(now,this.pendingWrite),syncPendingMs:age(now,this.pendingSync),lastSyncUs:this.lastSync,
   flushedFrameUs:this.flushedFrame,queueGrowthBps:rate(queued-a[0].q),writeMs:this.writeMs,syncMs:this.syncMs,
   lastWriteUs:this.lastWrite,gapCount:this.gapCount,gapUs:this.gapUs,lastGap:this.lastGap,lastIntegrity:this.quality};
 }
}
module.exports={Progress,segment,gap,driveQuality,checkSegment};
