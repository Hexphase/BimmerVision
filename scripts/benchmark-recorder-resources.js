'use strict';
// Run locally with two iDrive 7 recorder/files directories, baseline first.
// No network, car, real application registry or real USB access.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const dirs=process.argv.slice(2,4).map(d=>path.resolve(d)),pairs=Number(process.argv[4]||6);
assert(dirs.length===2&&Number.isInteger(pairs)&&pairs>0);
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-profile-'));
const proc=path.join(root,'proc'),registry=path.join(root,'registry'),deploy=path.join(root,'deploy.json');
const mount=path.join(root,'usb'),clip=path.join(mount,'BimmerVision','clip'),catalog=path.join(root,'oap_12203','someipInterfaces');
function file(p,x){fs.writeFileSync(p,typeof x==='string'?x:JSON.stringify(x));}
function prepare(){
 for(const d of [proc,registry,clip,catalog])fs.mkdirSync(d,{recursive:true});
 const ram=path.join(root,'ram');fs.mkdirSync(ram,{mode:0o700});
 fs.writeFileSync(path.join(ram,'recorder-control.json'),JSON.stringify({transfer:{visible:false}}),{mode:0o600});
 file(deploy,{apps:{test:{}}});file(path.join(registry,'test.json'),{userId:12205});
 file(path.join(proc,'stat'),'cpu 100 0 0 200 0 0 0 0\ncpu0 0\ncpu1 0\n');
 for(let p=1;p<=320;p++){
  const d=path.join(proc,String(p));fs.mkdirSync(d);
  const fields=Array(20).fill(0);fields[0]='S';fields[19]=1000;
  file(path.join(d,'stat'),p+' (synthetic) '+fields.join(' '));
  file(path.join(d,'status'),'State:\tS\nUid:\t'+(p%16===0?12205:0)+'\nVmRSS:\t256 kB\n');
 }
 for(let i=0;i<24;i++){
  const cfg={name:'mock',serviceId:14000+i,fields:{blindSpotWarning:{event:{id:3},schema:{}}},methods:{},events:{}};
  for(let k=0;k<40;k++)cfg.methods['other'+k]={params:['x'.repeat(120)]};
  file(path.join(catalog,'de_bmw_adas_Benchmark'+i+'.json'),cfg);
 }
}
async function timed(fn){
 const start=process.cpuUsage();
 const value=await fn(),cpu=process.cpuUsage(start);
 return {cpuUs:cpu.user+cpu.system,value};
}
const message=Buffer.from(('ev 0x3539 0x8001 '+'ab'.repeat(350)+'\r\n').repeat(8));
async function bench(d){
 const load=k=>require(path.join(d,k)),r={};
 const tel=new (load('telemetry').Telemetry)({needsTelemetry:()=>false,onEvent:()=>{}});
 const src=['speed','brake','steering','gas'].map(kind=>({kind,name:'test'}));
 const data=[{speed:0,speedUnit:'km/h'},{braking:false},{degrees:0,valid:true},{accelerator:false,percent:0}];
 r.idle=await timed(()=>{
  for(let i=0;i<50000;i++)tel.take(src[i%4],data[i%4],1000+i);
  return tel.snapshot(51000);
 });
 let bytes=0;
 const p=new (load('perception').Perception)({nowUs:()=>10,onEvent:e=>{if(e.type==='perception')bytes+=e.payload.length;}});
 r.perception=await timed(()=>{
  for(let i=0;i<1400;i++){p.feed(message.slice(0,513));p.feed(message.slice(513));}
  return [p.stats,bytes];
 });
 const adas=load('adas'),callbacks=[],configs=[];
 let sent=0;
 await adas.observe(root,{buildProxy:async cfg=>{
  configs.push(JSON.stringify(cfg));
  return {init:async()=>{},subscribe:async x=>callbacks.push(x.onReceive)};
 }},(e,size)=>{if(e.type==='adas-value')sent+=size||Buffer.byteLength(JSON.stringify(e));});
 assert.strictEqual(callbacks.length,24);
 r.adas=await timed(()=>{
  for(let i=0;i<18000;i++)callbacks[i%24]({sensor:[12,34,56],distance:i});
  return [sent,configs];
 });
 // Size of the retained discovery descriptions, independent of V8 object layout.
 r.descriptorBytes=Buffer.byteLength(JSON.stringify(Array.from(adas.discover(root).found.values())));
 const sampler=new (load('head-unit-resources').AppSampler)({proc,registry,deploy,helperPids:()=>({adas:31,receiver:95,perception:163,mirror:214,camera:319})});
 const originalRead=load('io').read,buffers=new Set();
 let allocation=0;
 load('io').read=function(fd,b){
  if(!buffers.has(b)){buffers.add(b);allocation+=b.length;}
  return originalRead.apply(this,arguments);
 };
 try{
  const sample=await sampler.sample();assert.strictEqual(sample.running[0].processes,20);
  r.scanBuffers=[buffers.size,allocation];
 }finally{load('io').read=originalRead;buffers.clear();}
 r.scan=await timed(async()=>{const s=await sampler.sample();return s.running;});
 const io=load('io'),usb=load('usb'),table='/dev/sda '+mount+' exfat rw 0 0\n';
 let reads=0;
 const g=usb.verify(mount,{mediaRoot:root,readMounts:()=>{reads++;return table;},deviceIdentity:()=>'/dev/sda',linkSpeed:()=>null});
 const fd=fs.openSync(clip,'r');
 try{
  r.checks=await timed(async()=>{
   for(let i=0;i<150;i++){await g.check(fd);await io.safePath(clip,'directory');}
   return reads;
  });
 }finally{fs.closeSync(fd);}
 // Simulate 30 seconds of the background lease, heartbeat and status paths.
 // No listeners are bound and no public network addresses are queried.
 const {Lease,ContinuousAccess}=load('phone-lease'),control=new (load('main').Controls)(path.join(root,'ram'),process.getuid(),()=>100);
 const policy=new ContinuousAccess();
 let now=100;
 const lease=new Lease({nowMs:()=>now,read:async()=>policy.select(await control.readLease(),now,true,false,false,true,false)});
 const server=new (load('transfer').Transfer)({nowMs:()=>now,lease:()=>lease.get()});
 await lease.poll();server.current=lease.get().visit;
 r.background=await timed(async()=>{
  let live=0,updates=0;
  for(let i=0;i<600;i++){
   now+=50;
   if(i%5===0){await lease.poll();if(server.info().on)updates++;}
   if(i%2===0&&server.alive())live++;
   if(i%10===0)server.heartbeat(server.current,now);
  }
  assert.strictEqual(live,300);assert.strictEqual(updates,120);
  return [live,updates];
 });
 await lease.stop();
 const web=load('browser'),lookup=web.assetInfo||web.asset;
 r.head=await timed(()=>{
  let length=0;
  for(let i=0;i<100;i++){
   const a=lookup('/app.js');length+=a.body?a.body.length:a.size;
   assert.strictEqual(lookup('/api/v1/status'),null);
  }
  return length;
 });
 return r;
}
(async()=>{
 try{
  prepare();
  for(let pass=0;pass<=pairs;pass++){
   const rows=[];
   for(const index of (pass%2?[1,0]:[0,1]))rows[index]=await bench(dirs[index]);
   for(const k of ['idle','perception','adas','scan','checks','background','head']){
    assert.deepStrictEqual(rows[0][k].value,rows[1][k].value,k);
    rows.forEach(row=>{row[k]=row[k].cpuUs;});
   }
   console.log(JSON.stringify({pass,baseline:rows[0],candidate:rows[1]}));
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
