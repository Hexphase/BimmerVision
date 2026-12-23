'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('path'),os=require('os'),fs=require('fs'),http=require('http');
const bases=['../recorder/files/','../apps/idrive8/recorder/files/'];
function temp(t){
 const d=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-metrics-'));
 t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 return d;
}
for(const base of bases){
 test(base+' idle telemetry updates live fields, horn and recording boundaries without redundant snapshots',()=>{
  const {Telemetry}=require(base+'telemetry');
  let recording=false,calls=0,events=[];
  const tel=new Telemetry({needsTelemetry:()=>recording,onEvent:e=>events.push(e)});
  const snapshot=tel.snapshot.bind(tel);
  tel.snapshot=t=>{calls++;return snapshot(t);};
  function take(kind,v,t){tel.take({kind,name:'mock'},v,t);}
  take('speed',{speed:0,speedUnit:'km/h'},1000);
  take('steering',{degrees:12,valid:true},1001);
  if(tel.vehicle)take('selection',{selector:'P',gear:1},1002);
  assert.equal(calls,0);
  assert.equal(snapshot(1010).speed.atUs,1000);
  take('horn',{horn:true},1020);
  assert.equal(events.pop().fields.horn.value,true);
  recording=true;
  take('speed',{speed:7,speedUnit:'km/h'},1040);
  assert.equal(events[0].fields.speed.value,7);
  assert.equal(events[0].fields.steeringAngleDeg.value,12);
  recording=false;take('speed',{speed:2,speedUnit:'km/h'},1041);
  assert.equal(events.length,1);
  assert.equal(snapshot(1050).speed.value,2);
 });
 test(base+' helper resources reuse process scan and reject PID reuse, missing and stale counters',async t=>{
  const {AppSampler}=require(base+'head-unit-resources'),dir=temp(t),proc=path.join(dir,'proc');
  fs.mkdirSync(proc);fs.mkdirSync(path.join(proc,'2718'));fs.mkdirSync(path.join(proc,'2719'));
  const deploy=path.join(dir,'deploy.json');
  fs.writeFileSync(deploy,'{"apps":{"sample":{}}}');
  fs.writeFileSync(path.join(dir,'sample.json'),'{"userId":13000}');
  let pids={adas:2718,receiver:2719,privateName:2718};
  const sampler=new AppSampler({proc,registry:dir,deploy,helperPids:()=>pids});
  function write(ticks,started){
   fs.writeFileSync(path.join(proc,'stat'),'cpu '+ticks+' 0 0 '+ticks+' 0 0 0 0\ncpu0 0\ncpu1 0\n');
   for(const [pid,uid] of [[2718,0],[2719,13000]]){
    const fields=Array(20).fill(0);fields[0]='S';fields[11]=ticks/10;fields[19]=started;
    fs.writeFileSync(path.join(proc,String(pid),'stat'),pid+' (secret)) '+fields.join(' '));
    fs.writeFileSync(path.join(proc,String(pid),'status'),'Name:\tprivateName\nState:\tS\nUid:\t'+uid+'\nVmRSS:\t32 kB\n');
   }
  }
  write(1000,2);
  let r=await sampler.sample();
  assert.equal(r.helpers.adas.cpuPercent,null);
  assert.equal(r.running.length,1);assert.equal(r.running[0].app,'sample');
  write(1100,2);r=await sampler.sample();
  assert.deepEqual(r.helpers.adas,{rssBytes:32768,cpuPercent:10});
  assert.equal(r.helpers.receiver.cpuPercent,10);assert.equal(r.running[0].cpuPercent,10);
  assert.doesNotMatch(JSON.stringify(r),/271[89]|privateName|secret/);
  write(1200,3);r=await sampler.sample();assert.equal(r.helpers.adas.cpuPercent,null);
  fs.unlinkSync(path.join(proc,'2718/stat'));
  r=await sampler.sample();assert.equal(r.helpers.adas.cpuPercent,null);
  assert.equal(r.helpers.adas.rssBytes,null);
  write(1300,3);r=await sampler.sample();assert.equal(r.helpers.adas.cpuPercent,null);
  let calls=0;sampler.helperPids=()=>++calls===1?pids:{receiver:2719};
  write(1400,3);r=await sampler.sample();
  assert.equal(r.helpers.adas,undefined);assert.equal(r.helpers.receiver.cpuPercent,10);
  assert.equal(await sampler.sample(()=>false),null);
 });
 test(base+' ADAS discovery only retains the selected notifications and exact IPC sizes',async t=>{
  const {discover,observe}=require(base+'adas'),dir=temp(t);
  const files=path.join(dir,'oap_12203/someipInterfaces');fs.mkdirSync(files,{recursive:true});
  fs.writeFileSync(path.join(files,'de_bmw_adas_Test.json'),JSON.stringify({serviceId:46350,name:'test',methods:{privateMethod:{}},
   fields:{statusPDCDistanceFront2:{event:{id:4},getter:1,schema:{a:1}},unused:{getter:{}}},events:{objectDataSideDriver:{id:9}}}));
  const items=[...discover(dir).found.values()];
  assert.equal(items.length,2);
  for(const x of items){
   assert.equal(x.cfg.name,'test');
   assert.equal(Object.keys(x.cfg.events).length+Object.keys(x.cfg.fields).length,1);
   assert.doesNotMatch(JSON.stringify(x.cfg),/getter|unused|privateMethod/);
  }
  let count=0;
  await observe(dir,{buildProxy:async()=>({init:async()=>{},subscribe:async o=>o.onReceive({state:'GOOD',n:3,gps:12})})},(e,size)=>{
   if(e.type==='adas-value'){count++;assert.equal(size,Buffer.byteLength(JSON.stringify(e)));}
  });
  assert.equal(count,2);
 });
 test(base+' static HEAD avoids file body, streamed GET matches asset and rejects traversal',async t=>{
  const web=require(base+'browser'),route='/app.js',expected=web.asset(route);
  assert.equal(web.assetInfo('/../main.js'),null);
  assert.equal(web.assetInfo('/api/v1/status'),null);
  const info=web.assetInfo(route);
  assert.equal(info.size,expected.body.length);assert.equal(info.type,expected.type);
  assert.equal(info.body,undefined);
  let reads=0;const original=fs.createReadStream;
  t.mock.method(fs,'createReadStream',function(file,o){reads++;assert.ok(o.highWaterMark<=65536);return original(file,o);});
  const server=http.createServer((req,res)=>web.serve(req,res,info));t.after(()=>server.close());
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  function fetch(method){return new Promise((resolve,reject)=>{
   http.request({host:'127.0.0.1',port:server.address().port,path:route,method},res=>{
    const data=[];res.on('data',c=>data.push(c));res.on('end',()=>resolve({body:Buffer.concat(data),length:Number(res.headers['content-length'])}));
   }).on('error',reject).end();
  });}
  const head=await fetch('HEAD');assert.equal(head.length,expected.body.length);assert.equal(head.body.length,0);assert.equal(reads,0);
  assert.deepEqual((await fetch('GET')).body,expected.body);assert.equal(reads,1);
 });
}

test('perception messages keep split lines, CRLF, event order and malformed counts',()=>{
 const {Perception}=require('../recorder/files/perception'),events=[];
 const p=new Perception({nowUs:()=>123,onEvent:e=>events.push(e)});
 p.feed(Buffer.from('ev 0x3539 0x8001 01ab\r'));
 p.feed(Buffer.from('\nev 0x3539 0x8001 FF\nev 0x3539 0x8001 1\nev 0x3539 0x8001 0'));
 p.feed(Buffer.from('0\n'+'x'.repeat(131201)));
 p.feed(Buffer.from('ev 0x3539 0x8001 ff\nev 0x3539 0x8001 11\n'));
 assert.deepEqual(events.filter(e=>e.type==='perception').map(e=>e.payload),['Aas=','/w==','AA==','EQ==']);
 assert.deepEqual(p.stats,{notifications:4,payloadBytes:5,malformedLines:2});assert.equal(p.bufferedBytes,0);
});
for(const base of bases)test(base+' filesystem checks revalidate every parent, mount, device and descriptor',async t=>{
 const io=require(base+'io'),usb=require(base+'usb'),dir=temp(t),mount=path.join(dir,'mnt');
 const data=path.join(mount,'nested','data');fs.mkdirSync(data,{recursive:true});
 let table='/dev/sda '+mount+' exfat rw 0 0\n',identity='a';
 const g=usb.verify(mount,{mediaRoot:dir,readMounts:()=>table,deviceIdentity:()=>identity,linkSpeed:()=>null});
 const fd=fs.openSync(data,'r');t.after(()=>fs.closeSync(fd));
 await io.safePath(data,'directory');await g.check(fd);
 const original=table;
 table=original.replace(' rw ',' ro ');assert.throws(()=>g.check(),/Writable/);
 table=original+original;assert.throws(()=>g.check(),/Writable/);
 table=original;identity='b';assert.throws(()=>g.check(),/replaced/);
 identity='a';const stat=io.fstat;io.fstat=async()=>({dev:-1});
 try{await assert.rejects(g.check(fd),/descriptor/);}finally{io.fstat=stat;}
 fs.renameSync(path.dirname(data),path.join(mount,'old'));
 fs.symlinkSync('old',path.dirname(data));await assert.rejects(io.safePath(data,'directory'),/Symlink/);
 fs.renameSync(mount,path.join(dir,'other'));fs.symlinkSync('other',mount);assert.throws(()=>g.check(),/Symlink/);
});

for(const base of bases)test(base+' default mount reader handles short reads, a table over 32 KiB and a shorter replacement',t=>{
 const usb=require(base+'usb'),dir=temp(t),mount=path.join(dir,'disk'),table=path.join(dir,'table');
 fs.mkdirSync(mount);
 const valid='/dev/sda '+mount+' exfat rw 0 0\n';
 fs.writeFileSync(table,valid);
 const open=fs.openSync,read=fs.readSync;
 let opens=0;
 t.mock.method(fs,'openSync',function(file,flags,mode){
  if(file==='/proc/mounts'){opens++;return open(table,flags);}
  return open(file,flags,mode);
 });
 t.mock.method(fs,'readSync',function(fd,b,offset,length,pos){
  return read(fd,b,offset,Math.min(length,971),pos);
 });
 const g=usb.verify(mount,{mediaRoot:dir,deviceIdentity:()=>1,linkSpeed:()=>null});
 const other='/dev/other /elsewhere exfat ro 0 0\n'.repeat(1200);
 fs.writeFileSync(table,other+valid);g.check();
 fs.writeFileSync(table,valid+other+valid);
 assert.throws(()=>g.check(),/Writable/);
 fs.writeFileSync(table,valid);g.check();
 fs.writeFileSync(table,'');assert.throws(()=>g.check(),/Writable/);
 assert.equal(opens,5);
});
