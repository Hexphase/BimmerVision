'use strict';
var MAX=8*1024*1024;
function parsePacket(b) {
 if(!Buffer.isBuffer(b)||b.length<12||b.length>65536||b[0]>>>6!==2)throw new Error('Malformed RTP header');
 var count=b[0]&15,off=12+count*4,end=b.length,csrc=[];
 if(off>end)throw new Error('Truncated RTP CSRC');for(var i=0;i<count;i++)csrc.push(b.readUInt32BE(12+i*4));
 var extension=null;if(b[0]&16){if(off+4>end)throw new Error('Truncated RTP extension');var size=b.readUInt16BE(off+2)*4;if(off+4+size>end)throw new Error('Truncated RTP extension data');extension={profile:b.readUInt16BE(off),data:b.slice(off+4,off+4+size)};off+=4+size;}
 var padding=0;if(b[0]&32){padding=b[end-1];if(!padding||padding>end-off)throw new Error('Invalid RTP padding');end-=padding;}
 if(off>=end)throw new Error('Empty RTP payload');
 return {sequence:b.readUInt16BE(2),timestamp:b.readUInt32BE(4),ssrc:b.readUInt32BE(8),marker:!!(b[1]&128),payloadType:b[1]&127,csrc:csrc,extension:extension,padding:padding,payload:b.slice(off,end),raw:b};
}
// Recorder-owned BVR data already contains the 24-byte record header.
// Parse ordinary RTP directly from that immutable backing store. Complex
// RTP headers still go through the full padding, CSRC and extension checks.
function archivedPacket(data) {
 if(data.length>36&&data.length<=65560&&data[24]===128){
  return {sequence:data.readUInt16BE(26),timestamp:data.readUInt32BE(28),
   ssrc:data.readUInt32BE(32),marker:!!(data[25]&128),payload:data.slice(36)};
 }
 return parsePacket(data.slice(24));
}
// This camera sends intra pictures as non-IDR NAL type 1 with slice_type I.
// Type 5 remains a sync point. A predicted slice still depends on an earlier picture.
function rbsp(nal){var out=[],i;for(i=1;i<nal.length;i++){if(i+2<nal.length&&nal[i]===0&&nal[i+1]===0&&nal[i+2]===3){out.push(0,0);i+=2;}else out.push(nal[i]);}return Buffer.from(out);}
function golomb(buf){var bit=0;function read(){if(bit>>3>=buf.length)throw Error('short');var v=(buf[bit>>3]>>(7-(bit&7)))&1;bit++;return v;}function ue(){var z=0;while(read()===0){z++;if(z>31)throw Error('short');}var v=1,n;for(n=0;n<z;n++)v=(v<<1)|read();return v-1;}return ue;}
function intraSlice(nal){var t=nal[0]&31;if(t===5)return true;if(t!==1)return false;try{var ue=golomb(rbsp(nal.slice(0,32)));ue();var slice=ue();return slice===2||slice===4||slice===7||slice===9;}catch(e){return false;}}
function syncNal(nal){return !!(nal&&nal.length&&intraSlice(nal));}
function eachNal(payload,fn){if(!payload||!payload.length)return;var t=payload[0]&31;if(t>=1&&t<=23){fn(payload);return;}if(t===28&&payload.length>=2){if(!(payload[1]&128))return;fn(Buffer.concat([Buffer.from([(payload[0]&224)|(payload[1]&31)]),payload.slice(2,33)]));return;}if(t===24){var off=1;while(off+2<=payload.length){var n=payload.readUInt16BE(off);off+=2;if(!n||off+n>payload.length)return;fn(payload.slice(off,off+n));off+=n;}}}
function syncPayload(payload){if(payload && (payload[0]&31)===28 && !(payload[1]&128))return false;var found=false;eachNal(payload,function(n){if(syncNal(n))found=true;});return found;}
function opensPredicted(payload){var found=false;eachNal(payload,function(n){var t=n[0]&31;if(t>=1&&t<=5&&!syncNal(n))found=true;});return found;}
function AccessUnits(onUnit,onEvent,options){this.onUnit=onUnit;this.onEvent=onEvent||function(){};this.streams={};this.window=(options&&options.window)||64;this.maxStreams=8;this.metadataOnly=!!(options&&options.metadataOnly);}
AccessUnits.prototype.loss=function(s,reason,packets,atUs){s.au=null;s.fu=null;s.ready=false;s.sps=null;s.pps=null;this.onEvent({type:'discontinuity',reason:reason,packets:packets||0,ssrc:s.ssrc,atUs:atUs});};
AccessUnits.prototype.push=function(packet,atUs){
 var p;try{p=Buffer.isBuffer(packet)?parsePacket(packet):packet;if(!p||!Buffer.isBuffer(p.payload))throw Error('Malformed RTP packet');}catch(e){this.onEvent({type:'discontinuity',reason:'malformed-rtp',atUs:atUs});Object.keys(this.streams).forEach(function(k){var s=this.streams[k];s.au=null;s.fu=null;s.ready=false;s.sps=null;s.pps=null;},this);return;}
 // Camera packets normally arrive consecutively from the same SSRC.
 var s=this.lastStream;
 if(s && s.ssrc===p.ssrc && s.next===p.sequence && s.count===0){
  s.lastAt=atUs;s.candidate=null;s.next=(s.next+1)&65535;
  this.consume(s,p,atUs);
  return;
 }
 var key=String(p.ssrc);s=this.streams[key];
 if(!s){if(Object.keys(this.streams).length>=this.maxStreams){var oldest=Object.keys(this.streams).sort(function(a,b){return this.streams[a].lastAt-this.streams[b].lastAt;}.bind(this))[0];this.loss(this.streams[oldest],'ssrc-retired',0,atUs);delete this.streams[oldest];}s=this.streams[key]={ssrc:p.ssrc,next:p.sequence,pending:{},count:0,au:null,fu:null,sps:null,pps:null,ready:false,lastAt:atUs};}
 this.lastStream=s;
 var delta=(p.sequence-s.next+65536)%65536;s.lastAt=atUs;
 // RFC3550-style two-packet probation distinguishes large restarts from late packets.
 if(delta>3000&&delta<65436){if(s.candidate&&p.sequence===(s.candidate.p.sequence+1)%65536){var candidate=s.candidate;s.pending={};s.count=0;this.loss(s,'rtp-sequence-restart',0,atUs);s.next=candidate.p.sequence;s.pending[s.next]=candidate;s.count=1;s.candidate=null;}else{s.candidate={p:p,t:atUs};return;}}else{s.candidate=null;if(delta>=32768)return;}
 // An in-order packet with an empty reorder queue can go directly to the decoder.
 if(p.sequence===s.next && s.count===0){
  s.next=(s.next+1)%65536;
  this.consume(s,p,atUs);
  return;
 }
 if(s.pending[p.sequence])return;
 s.pending[p.sequence]={p:p,t:atUs};s.count++;
 if(delta>this.window||s.count>this.window)this.drain(s,true);
 this.drain(s,false);
};
AccessUnits.prototype.drain=function(s,force){
 while(s.count){var item=s.pending[s.next];if(!item){if(!force)return;var nearest=65536;Object.keys(s.pending).forEach(function(k){nearest=Math.min(nearest,(Number(k)-s.next+65536)%65536);});this.loss(s,'rtp-sequence-gap',nearest,s.pending[(s.next+nearest)%65536].t);s.next=(s.next+nearest)%65536;continue;}
 delete s.pending[s.next];s.count--;s.next=(s.next+1)%65536;this.consume(s,item.p,item.t);}
};
AccessUnits.prototype.flush=function(){Object.keys(this.streams).forEach(function(k){this.drain(this.streams[k],true);var s=this.streams[k];if(s.au||s.fu)this.loss(s,'incomplete-access-unit',0,s.lastAt);},this);};
AccessUnits.prototype.consume=function(s,p,atUs){
 if(s.au&&s.au.timestamp!==p.timestamp)this.loss(s,'missing-access-unit-marker',0,atUs);
 if(!s.au)s.au={timestamp:p.timestamp,nals:[],bytes:0,atUs:atUs,idr:false};
 // Sample the coded video payload, excluding RTP sequence numbers/timestamps.
 // Only the input parser used by the writer needs this bounded fingerprint.
 if(this.fingerprint){
  let hash=s.au.signature||2166136261,b=p.payload;
  hash=Math.imul(hash^b.length,16777619);
  for(let k=0;k<b.length;k+=Math.max(1,b.length>>3))hash=Math.imul(hash^b[k],16777619);
  s.au.signature=hash;
 }
 // Middle FU-A fragments cannot add a new NAL or change the 32-byte
 // metadata prefix. Keep the full decoder for all boundaries and errors.
 var payload=p.payload,fu=s.fu;
 if(this.metadataOnly&&fu&&!p.marker&&fu.bytes>=32&&payload.length>=3&&
    payload[0]===((fu.nal&224)|28)&&payload[1]===(fu.nal&31)&&
    payload[1]!==7&&payload[1]!==8&&fu.parts.length<8192&&fu.bytes+payload.length-2<=MAX){
  fu.bytes+=payload.length-2;
  return;
 }
 this.consumeNal(s,p,atUs);
};
AccessUnits.prototype.consumeNal=function(s,p,atUs){
 var self=this;
 function retain(n){var type=n[0]&31;return self.metadataOnly&&type!==7&&type!==8?Buffer.from(n.slice(0,32)):Buffer.from(n);}
 function add(n,originalLength){if(!n.length||(originalLength||n.length)>MAX||(n[0]&128)||(n[0]&31)===0||(n[0]&31)>=24)throw Error('invalid-nal');s.au.bytes+=originalLength||n.length;if(s.au.bytes>MAX)throw Error('access-unit-limit');if(s.au.nals.length>=8192)throw Error('access-unit-limit');s.au.nals.push(n);if((n[0]&31)===7)s.sps=Buffer.from(n);if((n[0]&31)===8)s.pps=Buffer.from(n);if(syncNal(n))s.au.idr=true;}
 try{
  var b=p.payload,type=b[0]&31;
  if(b[0]&128)throw Error('invalid-nal');
  if(type>=1&&type<=23){if(s.fu)throw Error('interrupted-fragment');add(retain(b),b.length);}
  else if(type===24){if(s.fu)throw Error('interrupted-fragment');var off=1;while(off<b.length){if(off+2>b.length)throw Error('malformed-stap');var n=b.readUInt16BE(off);off+=2;if(!n||off+n>b.length)throw Error('malformed-stap');add(retain(b.slice(off,off+n)),n);off+=n;}if(off===1)throw Error('empty-stap');}
  else if(type===28){
   if(b.length<3 || (b[1]&32) || !(b[1]&31) || (b[1]&31)>=24)throw Error('malformed-fu');
   var start=b[1]&128,end=b[1]&64,nal=(b[0]&224)|(b[1]&31);
   if(start && end)throw Error('malformed-fu');
   var prefixOnly=self.metadataOnly && (nal&31)!==7 && (nal&31)!==8;
   if(start){
    if(s.fu)throw Error('interrupted-fragment');
    s.fu={parts:[Buffer.from([nal]),Buffer.from(b.slice(2,prefixOnly?33:b.length))],bytes:b.length-1,nal:nal};
   }else{
    if(!s.fu || s.fu.nal!==nal)throw Error('orphan-fragment');
    var previousBytes=s.fu.bytes;
    s.fu.bytes+=b.length-2;
    if(s.fu.bytes>MAX || s.fu.parts.length>=8192)throw Error('nal-limit');
    // Metadata-only decoding retains precisely the first 32 original bytes.
    // Once the prefix is full, continuation packets need no buffer operations.
    if(!prefixOnly || previousBytes<32)
     s.fu.parts.push(Buffer.from(b.slice(2,prefixOnly?2+32-previousBytes:b.length)));
   }
   if(end){var f=s.fu;s.fu=null;add(Buffer.concat(f.parts),f.bytes);}
  }
  else throw Error('unsupported-h264-packet');
  if(p.marker){if(s.fu)throw Error('incomplete-fragment');var au=s.au;s.au=null;if(au.idr&&s.sps&&s.pps)s.ready=true;if(s.ready&&au.nals.some(function(n){return (n[0]&31)<=5;}))self.onUnit({signature:au.signature,ssrc:s.ssrc,rtpTimestamp:au.timestamp,atUs:au.atUs,nals:au.nals,idr:au.idr,sps:Buffer.from(s.sps),pps:Buffer.from(s.pps)});}
 }catch(e){this.loss(s,e.message,0,atUs);}
};
// CAMP framing is supplied by the enrolled receiver; no alternate ABI is invented.
function Camp(onPacket,onEvent,options){this.borrow=!!(options&&options.borrow);this.buffer=Buffer.alloc(65544);this.length=0;this.onPacket=onPacket;this.onEvent=onEvent||function(){};}
Camp.prototype.push=function(chunk,atUs){
 var pos=0;
 while(pos<chunk.length){
  // Finish a split packet, then immediately return to the source chunk.
  // Only borrowed callbacks may receive a view, valid until they return.
  if(this.length||chunk.length-pos<8){
   var take=Math.min(8-this.length,chunk.length-pos);
   if(take>0){
    chunk.copy(this.buffer,this.length,pos,pos+take);
    pos+=take;this.length+=take;
   }
   if(this.length<8)return;
   var length=this.buffer.readUInt32LE(4);
   if(this.buffer.readUInt32LE(0)!==0x504d4143||length<12||length>65536){
    if(this.buffer.readUInt32LE(0)===0x504d4143)this.onEvent({type:'discontinuity',reason:'malformed-camp',atUs:atUs});
    this.buffer.copy(this.buffer,0,1,8);this.length=7;
    continue;
   }
   take=Math.min(8+length-this.length,chunk.length-pos);
   if(take>0){
    chunk.copy(this.buffer,this.length,pos,pos+take);
    pos+=take;this.length+=take;
   }
   if(this.length<8+length)return;
   var packet=this.buffer.slice(8,this.length);
   this.length=0;
   this.onPacket(this.borrow?packet:Buffer.from(packet),atUs);
   continue;
  }
  if(chunk.readUInt32LE(pos)!==0x504d4143){pos++;continue;}
  var size=chunk.readUInt32LE(pos+4),end=pos+8+size;
  if(size<12||size>65536){
   this.onEvent({type:'discontinuity',reason:'malformed-camp',atUs:atUs});
   pos++;continue;
  }
  if(end>chunk.length){
   this.length=chunk.copy(this.buffer,0,pos);
   return;
  }
  var view=chunk.slice(pos+8,end);
  this.onPacket(this.borrow?view:Buffer.from(view),atUs);
  pos=end;
 }
};
module.exports={parsePacket:parsePacket,archivedPacket:archivedPacket,AccessUnits:AccessUnits,Camp:Camp,syncNal:syncNal,syncPayload:syncPayload,opensPredicted:opensPredicted};
