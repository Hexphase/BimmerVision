'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const MiB=1048576,GB=1e9;
const guard={check:async()=>{}};
function tmp(t){
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-write-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return root;
}
for(const [edition,dir] of [['7','../recorder/files'],['8','../apps/idrive8/recorder/files']]){
 const {Recorder}=require(dir+'/recorder'),io=require(dir+'/io'),{Library}=require(dir+'/library');
 const label='iDrive '+edition+' ';
 function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-replay-')));
  let now=1e6;
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const r=new Recorder({root,guard,nowUs:()=>now});
  t.after(async()=>{try{await r.stop();}finally{fs.rmSync(root,{recursive:true,force:true});}});
  function advance(ms){now+=ms*1000;t.mock.timers.tick(ms);}
  async function drain(){do{r.kick(true);if(r.running)await r.running;assert.ifError(r.error);}while(r.canDrain());}
  let seq=0;
  function send(n){
   for(let i=0;i<n;i++){
    const b=Buffer.alloc(1212,1);b[0]=128;b[1]=224;b.writeUInt16BE(++seq,2);
    b.writeUInt32BE(seq*3000,4);b[12]=0x65;b[13]=0x80;
    assert.equal(r.packet(b,now),true);
   }
  }
  return {r,root,advance,drain,send};
 }
 test(label+'a 5.316 s flush drains waiting packets before the next flush and never syncs idle data',async t=>{
  const {r,send,drain,advance}=fixture(t);
  send(1);await drain();
  const syncs=[],sync=io.fsync;
  t.mock.method(io,'fsync',async fd=>{
   if(r.current&&fd===r.current.fd){
    syncs.push(r.status().metrics.writtenVideoPackets);
    if(syncs.length===1){advance(5316);send(12000);}
   }
   return sync(fd);
  });
  advance(1000);await drain();
  assert.deepEqual(syncs,[1,12001]);
  assert.equal(r.status().metrics.applicationDroppedPackets,0);
  assert.ok(r.status().metrics.maxBacklogBytes>13*MiB);
  assert.equal(r.status().metrics.slowSyncCount,1);
  assert.ok(r.status().metrics.writeCalls<30,'catch-up uses larger bounded batches');
  advance(3000);await drain();assert.deepEqual(syncs,[1,12001]);
  send(1);await drain();advance(1000);await drain();assert.deepEqual(syncs,[1,12001,12002]);
  await r.stop();assert.equal(syncs.length,4,'stop flushes the final record');
 });
 test(label+'persistent backlog gets a checkpoint by three seconds of writing',async t=>{
  const {r,send,drain,advance}=fixture(t);
  send(1);await drain();let ms=0;
  const times=[],write=io.writeAll,sync=io.fsync;
  t.mock.method(io,'writeAll',async(...args)=>{
   if(r.current&&args[0]===r.current.fd){advance(250);ms+=250;}
   return write(...args);
  });
  t.mock.method(io,'fsync',async fd=>{if(r.current&&fd===r.current.fd)times.push(ms);return sync(fd);});
  send(20000);await drain();
  assert.equal(times[0],3000);
  assert.ok(times.length>=2);
  assert.equal(r.status().metrics.writtenVideoPackets,20001);
 });
 test(label+'stop during a slow sync drains queued packets and durably closes the clip',async t=>{
  const {r,root,send,drain,advance}=fixture(t);
  send(1);await drain();
  const id=r.current.id,sync=io.fsync;
  let stopping,calls=0;
  t.mock.method(io,'fsync',async fd=>{
   if(r.current&&fd===r.current.fd&&++calls===1){
    advance(3126);send(1800);stopping=r.stop('paused');
   }
   return sync(fd);
  });
  advance(1000);await drain();await stopping;
  assert.equal(calls,2);
  const m=JSON.parse(fs.readFileSync(path.join(root,id,'manifest.json')));
  assert.equal(m.complete,true);assert.equal(m.packets,1801);
  assert.equal(m.applicationDroppedPackets,0);
 });
 test(label+'repeated slow flushes each trigger catch-up for newly arrived packets',async t=>{
  const {r,send,drain,advance}=fixture(t);
  send(1);await drain();
  const sync=io.fsync,points=[];
  t.mock.method(io,'fsync',async fd=>{
   if(r.current&&fd===r.current.fd){
    points.push(r.status().metrics.writtenVideoPackets);
    if(points.length<3){advance(1841);send(2500);}
   }
   return sync(fd);
  });
  advance(1000);await drain();
  assert.deepEqual(points,[1,2501,5001]);assert.equal(r.status().metrics.slowSyncCount,2);
 });
 test(label+'reserve grows with capacity and checks free space again before removal',async t=>{
  const root=tmp(t),lib=new Library(root,{guard});
  const ids=[];
  for(let i=0;i<5;i++){
   const id='12345678-abcd-4000-8000-12345678900'+i;
   const base=path.join(root,id);ids.push(id);fs.mkdirSync(base);
   fs.writeFileSync(path.join(base,'manifest.json'),JSON.stringify({schemaVersion:1,format:"bvr1",id,startedAt:new Date(i*1000).toISOString(),complete:true,locked:i===0,requiresPrevious:false}));
   fs.writeFileSync(path.join(base,'capture.bvr'),'data');
  }
  lib.readers[ids[1]]=1;
  const trim=(total,free)=>lib.trimOldest(async()=>({total,free}));
  assert.equal(await trim(123*GB,12.31*GB),null);
  assert.equal(await trim(500*GB,17*GB),null);
  let calls=0;
  assert.equal(await lib.trimOldest(async()=>({total:123*GB,free:++calls===1?10*GB:14*GB})),null);
  let reads=0;
  await assert.rejects(lib.trimOldest(async()=>{reads++;return {total:123*GB,free:10*GB};},
    ()=>{throw Error('Recording paused');}),/Recording paused/);
  assert.ok(fs.existsSync(path.join(root,ids[2])));
  assert.equal(reads,2,'avoid repeated drive probes for every protected clip');
  assert.equal(await trim(123*GB,12.3*GB),ids[2]);
  assert.equal(await trim(500*GB,16*GB),ids[3]);
  assert.equal(await trim(32*GB,5*GB),ids[4]);
  assert.equal(await trim(32*GB,4*GB),null);
  for(const id of ids.slice(0,2))assert.ok(fs.existsSync(path.join(root,id)));
 });
}

for(const dir of ['../recorder/files','../apps/idrive8/recorder/files']){
 test(dir+' gradual reserve cleanup yields to a busy writer and checks the emergency floor',()=>{
  const reserve=require(dir+'/storage-reserve');
  const volume={total:123*GB,free:7*GB};
  assert.equal(reserve.target(volume.total),12.3*GB);
  assert.equal(reserve.needed({total:4*GB,free:1*GB}),false);
  assert.equal(reserve.needed({total:123*GB,free:-1}),false);
  assert.equal(reserve.needed({total:Infinity,free:1}),false);
  assert.equal(reserve.canTrim(volume,1e6,false,false),false);
  assert.equal(reserve.canTrim(volume,1e6,true,false),false);
  assert.equal(reserve.canTrim(volume,31e6,true,true),false);
  assert.equal(reserve.canTrim(volume,31e6,true,false),true);
  assert.equal(reserve.canTrim({total:123*GB,free:4*GB},1e6,true,false),true);
  assert.equal(reserve.canTrim({total:123*GB,free:4*GB},1e6,true,true),false);
  assert.equal(reserve.canTrim({total:123*GB,free:300*MiB},1e6,true,true),true);
 });
}
