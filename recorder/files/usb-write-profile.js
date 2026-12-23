'use strict';
// Estimate recording pressure without buffering a second copy of the test
// data. Model a 3 MB/s source and count a block only after fsync returns.
function Profile(start){
 this.last=start;this.pending=0;this.since=null;this.recovery=null;
 this.peak=0;this.worstWrite=0;this.worstFlush=0;this.worstBlock=0;this.stalls=0;
}
Profile.prototype.record=function(size,at,write,flush){
 var elapsed=at-this.last;
 this.last=at;
 this.worstWrite=Math.max(this.worstWrite,write);
 this.worstFlush=Math.max(this.worstFlush,flush);
 this.worstBlock=Math.max(this.worstBlock,elapsed);
 if(elapsed>=2000000)this.stalls++;
 this.pending+=3*elapsed;
 this.peak=Math.max(this.peak,this.pending);
 this.pending=Math.max(0,this.pending-size);
 if(this.pending>0&&this.since===null)this.since=at;
 if(!this.pending&&this.since!==null){
  this.recovery=Math.max(this.recovery||0,at-this.since);
  this.since=null;
 }
};
Profile.prototype.result=function(rate){
 return {worstWriteMs:Math.round(this.worstWrite/1000),worstFlushMs:Math.round(this.worstFlush/1000),
   worstBlockMs:Math.round(this.worstBlock/1000),stallCount:this.stalls,
   estimatedPeakBytes:Math.ceil(this.peak),estimatedRecoveryMs:this.recovery===null?null:Math.round(this.recovery/1000),
   backlogRemaining:this.pending>0,
   result:rate<3||this.peak>=64*1024*1024?'slow':rate<10||this.stalls||this.pending?'limited':'headroom'};
};
module.exports=Profile;
