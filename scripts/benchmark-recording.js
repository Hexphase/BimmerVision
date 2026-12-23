'use strict';
// Reproducible recording-path CPU comparison. No camera, network or vehicle access.
// node scripts/benchmark-recording.js [path/to/recorder/files] [seconds] [passes] [other/recorder/files]
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const dir=path.resolve(process.argv[2]||path.join(__dirname,'../recorder/files'));
const other=process.argv[5]?path.resolve(process.argv[5]):null;
const id7=fs.existsSync(path.join(dir,'perception.js'));
const frames=30*Number(process.argv[3]||20),runs=Number(process.argv[4]||5);
assert(Number.isInteger(frames)&&frames>=30&&frames<=1800&&Number.isInteger(runs)&&runs>0);
const packets=[];
let seq=0;
for(let frame=0;frame<frames;frame++){
 const chunks=[];
 function push(payload){
  const b=Buffer.alloc(20+payload.length);
  b.write('CAMP');b.writeUInt32LE(b.length-8,4);
  b[8]=128;b[9]=96;b.writeUInt16BE(++seq&65535,10);
  b.writeUInt32BE(frame*3000,12);b.writeUInt32BE(22,16);
  payload.copy(b,20);chunks.push(b);
 }
 if(frame%30===0){push(Buffer.from([103,66,224,34]));push(Buffer.from([104,210,24]));}
 for(let n=0;n<76;n++){
  const p=Buffer.alloc(1212,(frame+n)%256);
  p[0]=124;p[1]=(frame%30===0?5:1)|(n===0?128:n===75?64:0);p[2]=192;
  push(p);
 }
 chunks[chunks.length-1][9]|=128;
 const data=Buffer.concat(chunks);
 // Match the split reads from a receiver pipe.
 packets.push([data.slice(0,32768),data.slice(32768,65536),data.slice(65536)]);
}
const signals=id7?require(path.join(dir,'perception-schema.json')).streams:[];
const notifications=signals.map((s,i)=>Buffer.from('ev 0x'+s.serviceId.toString(16)+' 0x'+s.eventId.toString(16)+' '+Buffer.alloc(192+i,63+i).toString('hex')+'\n'));
const adas={type:'adas-value',topic:'side',service:46350,kind:'fields',source:'de_bmw_adas_SideProtection',signal:'objectDataSidePassenger',value:{dataUltrasoundSensorObjectMeasurementAvailibilityPassenger:'AVAILABLE',range:48}};
async function sample(n,version){
 const target=version==='base'?dir:other;
 const {Recorder}=require(path.join(target,'recorder'));
 const {Camp}=require(path.join(target,'rtp'));
 const {Telemetry}=require(path.join(target,'telemetry'));
 const archive=require(path.join(target,'archive'));
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-cpu-'));
 let now=1000000;
 const rec=new Recorder({root,guard:{check:async()=>{}},nowUs:()=>now,clock:()=>({iso:'2026-01-01T00:00:00Z'})});
 const pipe=new Camp((p,t)=>rec.packet(p,t),()=>assert.fail('framing error'),{borrow:true});
 const onEvent=(e,t,prefix)=>rec.event(e,t,prefix);
 const telemetry=new Telemetry({nowUs:()=>now,onEvent});
 const perception=id7?new (require(path.join(target,'perception')).Perception)({nowUs:()=>now,onEvent}):null;
 async function flush(){
  rec.kick(true);while(rec.running)await rec.running;
  assert(!rec.error,rec.error);
 }
 const start=process.cpuUsage();
 try{
  for(let i=0;i<frames;i++){
   now=1000000+Math.floor(i*1e6/30);
   for(const chunk of packets[i])pipe.push(chunk,now);
   if(perception)for(let k=0;k<12;k++)perception.feed(notifications[(i*12+k)%notifications.length]);
   if(i%30===0){
    telemetry.take({kind:'position',name:'mock'},{latitude:0,longitude:0},now);
    telemetry.take({kind:'lights',name:'mock'},{lowBeams:true,highBeams:false,headlights:true},now);
    telemetry.take({kind:'selection',name:'mock'},{selector:'D',gear:2},now);
   }
   telemetry.take({kind:'speed',name:'mock'},{speed:i%60,speedUnit:'km/h'},now);
   telemetry.take({kind:'gas',name:'mock'},{percent:i%37,accelerator:true},now);
   telemetry.take({kind:'steering',name:'mock'},{degrees:i%17,valid:true},now);
   telemetry.take({kind:'brake',name:'mock'},{braking:i%13===0},now);
   rec.event(adas,now);
   if(i%8===0)rec.status();
   if(i%3===2)await flush();
  }
  await rec.stop('benchmark');assert.equal(rec.error,null);
  const dt=process.cpuUsage(start);
  const r=rec.status();
  assert.equal(r.metrics.writtenVideoPackets,seq);assert.equal(r.metrics.applicationDroppedPackets,0);
  if(r.videoHealth)assert.equal(r.videoHealth.recordedFrames,frames);
  // The first record contains random IDs. Check its CRC, then compare all subsequent bytes.
  const folder=path.join(root,fs.readdirSync(root)[0]);
  const input=fs.readFileSync(path.join(folder,'capture.bvr'));
  const digest=crypto.createHash('sha256');
  let pos=16,metadata=0,video=0;
  while(pos<input.length){
   const h=archive.recordHeader(input.slice(pos,pos+24));
   const end=pos+24+h.payloadBytes;
   assert(end<=input.length);
   if(n===0)assert.equal(archive.crc32(input.slice(pos+24,end)),h.crc);
   if(h.type===1)video++;
   else metadata++;
   if(pos!==16)digest.update(input.slice(pos,end));
   pos=end;
  }
  assert.equal(video,seq);
  const hash=digest.digest('hex');
  console.log(JSON.stringify({version,pass:n,frames,video,metadata,writes:r.metrics.writeCalls,bytes:input.length,
   cpuMs:(dt.user+dt.system)/1000,hash}));
  return hash;
 }finally{
  await rec.stop('cleanup');
  for(const name of fs.readdirSync(root)){
   const folder=path.join(root,name);
   for(const leaf of fs.readdirSync(folder))fs.unlinkSync(path.join(folder,leaf));
   fs.rmdirSync(folder);
  }
  fs.rmdirSync(root);
 }
}
(async()=>{
 let expected;
 for(let i=0;i<=runs;i++){
  const order=other?(i%2?['candidate','base']:['base','candidate']):['base'];
  for(const version of order){
   const hash=await sample(i,version);
   if(!expected)expected=hash;
   assert.equal(hash,expected,'recorded payload, ordering or timestamp changed');
  }
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
