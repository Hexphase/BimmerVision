'use strict';
// Read only RTP records in a bounded portion of a recording created/updated during this run.
const fs=require('fs'),path=require('path'),cp=require('child_process'),zlib=require('zlib');
const {promisify}=require('util'),read=promisify(fs.read);
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\.partial)?$/i;
const W=16,H=10;
function crc(data){let c=-1;for(const b of data){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^-1)>>>0;}
function chunk(name,body){const tag=Buffer.from(name),r=Buffer.alloc(12+body.length);r.writeUInt32BE(body.length);tag.copy(r,4);body.copy(r,8);r.writeUInt32BE(crc(Buffer.concat([tag,body])),8+body.length);return r;}
function png(gray){
 if(gray.length!==W*H)throw Error('Incomplete frame');
 const rows=Buffer.alloc((W+1)*H),info=Buffer.alloc(13);
 info.writeUInt32BE(W);info.writeUInt32BE(H,4);info[8]=8;
 for(let y=0;y<H;y++)for(let x=0;x<W;x++)rows[y*(W+1)+1+x]=(gray[y*W+x]>>6)*85;
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',info),chunk('IDAT',zlib.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
function ingest(map,b){
 if(b.length<13||b[0]>>>6!==2)return;
 let i=12+4*(b[0]&15),end=b.length;
 if(b[0]&16){if(i+4>end)return;i+=4+4*b.readUInt16BE(i+2);}
 if(b[0]&32)end-=b[end-1];if(i>=end)return;
 const id=b.readUInt32BE(8);
 if(!map.has(id)){if(map.size===8)return;map.set(id,{packets:0,timestampChanges:0,markers:0,discontinuities:0,lastTimestamp:null,parts:[],bytes:0,seq:null,fragment:null,sps:false,pps:false});}
 const s=map.get(id),seq=b.readUInt16BE(2);
 const timestamp=b.readUInt32BE(4);
 s.packets++;
 if(s.lastTimestamp!==null && timestamp!==s.lastTimestamp)s.timestampChanges++;
 s.lastTimestamp=timestamp;
 if(b[1]&128)s.markers++;
 if(s.seq!==null&&seq!==((s.seq+1)&65535)){s.discontinuities++;s.fragment=null;}
 s.seq=seq;
 if(s.bytes>=1024*1024)return;
 const data=b.subarray(i,end),type=data[0]&31;
 function add(n){const t=n[0]&31;if(![1,5,7,8].includes(t))return;if(t===7)s.sps=true;if(t===8)s.pps=true;if(!s.sps)return;s.parts.push(Buffer.from([0,0,0,1]),n);s.bytes+=4+n.length;}
 if(type===24){for(let j=1;j+2<=data.length;){const n=data.readUInt16BE(j);j+=2;if(!n||j+n>data.length)break;add(data.subarray(j,j+n));j+=n;}}
 else if(type===28&&data.length>2){
   if(data[1]&128)s.fragment={bytes:1,parts:[Buffer.from([(data[0]&224)|(data[1]&31)])]};
   if(!s.fragment)return;
   s.fragment.bytes+=data.length-2;if(s.fragment.bytes>512*1024){s.fragment=null;return;}
   s.fragment.parts.push(data.subarray(2));if(data[1]&64){add(Buffer.concat(s.fragment.parts));s.fragment=null;}
 }else add(data);
}
async function decode(stream){
 return new Promise(resolve=>{
  const ffmpeg=fs.existsSync('/usr/bin/ffmpeg');
  const child=cp.spawn(ffmpeg?'/usr/bin/ffmpeg':process.execPath,ffmpeg?['-nostdin','-v','error','-threads','1','-f','h264','-i','pipe:0','-frames:v','1','-vf','scale=16:10:flags=area,format=gray','-f','rawvideo','pipe:1']:[path.join(__dirname,'preview-worker.js')],{stdio:['pipe','pipe','ignore']});
  const timer=setTimeout(()=>child.kill('SIGKILL'),4000);let data=Buffer.alloc(0);
  child.on('error',()=>{clearTimeout(timer);resolve(null);});child.stdin.on('error',()=>{});
  child.stdout.on('data',b=>{if(data.length<=W*H)data=Buffer.concat([data,b]);});
  child.on('close',code=>{clearTimeout(timer);resolve(code===0&&data.length===W*H?png(data):null);});
  child.stdin.end(Buffer.concat(stream.parts));
 });
}
// Seek to a validated record just before the requested time in long active clips.
async function beforeInterval(fd, size, target) {
 let low=16, high=size;
 const block=Buffer.alloc(512*1024);
 while(high-low>2*block.length){
  const mid=low+Math.floor((high-low)/2);
  const n=(await read(fd,block,0,Math.min(block.length,size-mid),mid)).bytesRead;
  let at=-1, aligned=false;
  while((at=block.indexOf('BVRR',at+1,'ascii'))>=0 && at+24<n){
   const len=block.readUInt32LE(at+8),next=at+24+len;
   if((block[at+4]!==1 && block[at+4]!==2)||block.readUInt16LE(at+6)!==24||
      !len||len>262144||next+24>n||block.toString('ascii',next,next+4)!=='BVRR')continue;
   const time=block.readUInt32LE(at+16)*4294967296+block.readUInt32LE(at+12);
   if(time<target)low=mid+at;else high=mid;
   aligned=true;break;
  }
  if(!aligned)break;
 }
 return low;
}
async function scan(file,minUs,maxUs){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 const streams=new Map(),header=Buffer.alloc(24);
 try{
 const st=fs.fstatSync(fd);if(!st.isFile())return streams;
 if((await read(fd,header,0,16,0)).bytesRead!==16||header.toString('ascii',0,4)!=='BVR1')return streams;
 let bytes=0, block=Buffer.alloc(0), base=0;
 for(let off=await beforeInterval(fd,st.size,minUs),records=0;off+24<=st.size&&records++<80000&&bytes<12*1024*1024;){
  // One buffered USB read covers many short RTP records. Keep old buffers
  // immutable because the decoder can retain NAL slices across blocks.
  if(off<base || off+262144+24>base+block.length && base+block.length<st.size){
   base=off;const chunk=Buffer.alloc(Math.min(1048576,st.size-off));
   block=chunk.subarray(0,(await read(fd,chunk,0,chunk.length,off)).bytesRead);
  }
  const i=off-base;
  if(i+24>block.length||block.toString('ascii',i,i+4)!=='BVRR')break;
  const len=block.readUInt32LE(i+8),t=block.readUInt32LE(i+16)*4294967296+block.readUInt32LE(i+12);
  if(!len||len>262144||off+24+len>st.size||t>maxUs)break;
  if(i+24+len>block.length)break;
  if(block[i+4]===1&&len<=65536&&t>=minUs){ingest(streams,block.subarray(i+24,i+24+len));bytes+=len;}
  off+=24+len;
 }
 }finally{fs.closeSync(fd);}return streams;
}
async function evidence(drive,started,fromUs,toUs,images){
 const library=path.join(drive.root,'BimmerVision'),rows=[],files=[];
 if(!fs.lstatSync(library).isDirectory())throw Error('Library unavailable');
 for(const name of fs.readdirSync(library).filter(x=>uuid.test(x))){
  try{const dir=path.join(library,name);if(!fs.lstatSync(dir).isDirectory())continue;
   const file=path.join(dir,'capture.bvr'),s=fs.lstatSync(file);if(s.isFile()&&s.mtimeMs>=started-1000)files.push({file,time:s.mtimeMs});}catch(e){}
 }
 files.sort((a,b)=>b.time-a.time);
 for(const item of files.slice(0,3)){
  drive.check();let streams;try{streams=await scan(item.file,fromUs,toUs);}catch(e){continue;}
  let slot=0;for(const [ssrc,s] of streams){
   const row={archive:files.indexOf(item)+1,stream:++slot,ssrc,packets:s.packets,timestampChanges:s.timestampChanges,frameEndMarkers:s.markers,sequenceDiscontinuities:s.discontinuities,h264Sps:s.sps,h264Pps:s.pps};rows.push(row);
   if(images&&images.length<3&&s.sps&&s.pps){const image=await decode(s);if(image){images.push(image);row.preview=images.length;}}
  }
 }
 return rows;
}
module.exports={evidence,png,ingest};
