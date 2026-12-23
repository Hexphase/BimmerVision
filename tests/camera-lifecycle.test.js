'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {CameraControl,profileResult,activationResult}=require('../recorder/files/camera-control');
const {Perception}=require('../recorder/files/perception');
const {EventEmitter}=require('events');
const OFF='000100',STANDBY='323207',ACTIVE='333207';
function harness(options={}){
 let ms=0;
 const events=[],commands=[];
 const c=new CameraControl({wallMs:()=>ms,...options,nowUs:()=>ms*1000,onEvent:e=>events.push(e.state)});
 c.start(line=>commands.push(line));
 const at=(t,state)=>{ms=t;c.tick();c.poll();c.observe(state,'poll');};
 const run=(from,to,state)=>{for(let t=from;t<=to;t+=1000)at(t,state);};
 return {c,at,run,events,commands,changes:()=>commands.filter(x=>x.includes(' 20 1 ')).map(x=>x.slice(-6))};
}

test('startup requires ten seconds of ready OFF, then exact readback and no keepalive writes',()=>{
 const h=harness();
 h.run(0,12000,'0001ff');
 h.run(13000,22000,OFF);
 assert.deepEqual(h.changes(),[]);
 h.at(23000,OFF);
 assert.equal(h.c.owned,false);
 assert.ok(h.c.pending);
 h.at(23100,OFF);
 h.at(23200,STANDBY);
 assert.equal(h.c.owned,true);
 assert.equal(h.c.pending,null);
 h.run(24000,49000,STANDBY);
 assert.deepEqual(h.changes(),[STANDBY]);
 assert.equal(h.events.filter(e=>e==='mosaic-confirmed').length,1);
});
test('an intervening view cancels a pending request and a matching foreign view stays unowned',async()=>{
 for(const other of ['010100','020500','030000','343207',ACTIVE,'323205','fffffe','0001ff']){
  const h=harness();h.run(0,10000,OFF);
  h.at(10200,other);h.at(10500,STANDBY);
  assert.equal(h.c.owned,false);assert.equal(h.c.pending,null);
  assert.equal(await h.c.stop(),false);
  assert.deepEqual(h.changes(),[STANDBY]);
 }
});
test('ignored requests back off, distinguish timeouts from transport failures and never grant ownership',()=>{
 const h=harness();h.run(0,34000,OFF);
 assert.deepEqual(h.changes(),[STANDBY,STANDBY,STANDBY]);
 assert.equal(h.c.owned,false);
 assert.equal(h.c.status().unconfirmed,3);
 assert.equal(h.c.status().stillOff,3);
 h.at(35000,OFF);
 assert.equal(h.changes().length,4);
 h.c.transportError();
 assert.equal(h.c.status().transportErrors,1);
 assert.equal(h.c.pending,null);
});
test('an observation gap restarts the guard and continuous OFF after a confirmed session uses wake timing',()=>{
 const h=harness();h.run(0,10000,OFF);h.at(10500,STANDBY);
 h.run(11000,15000,OFF);assert.equal(h.changes().length,1);
 h.at(16000,OFF);assert.equal(h.changes().length,2);
 h.at(16500,STANDBY);h.run(55000,64000,OFF);
 assert.equal(h.c.owned,false);assert.equal(h.changes().length,2);
 h.at(65000,OFF);assert.equal(h.changes().length,3);
 assert.ok(h.events.includes('camera-gap'));assert.ok(h.events.includes('camera-off'));
});
test('release requires a fresh poll and leaves parking or crash recording alone',async()=>{
 for(const response of [STANDBY,'010001','343207']){
  const h=harness();h.run(0,10000,OFF);h.at(10100,STANDBY);
  const stopping=h.c.stop();
  assert.match(h.commands.at(-1),/ 17 1$/);
  assert.deepEqual(h.changes(),[STANDBY]);
  h.c.observe(STANDBY,'notification');
  assert.deepEqual(h.changes(),[STANDBY]);
  h.c.observe(response,'poll');
  assert.equal(await stopping,response===STANDBY);
  assert.deepEqual(h.changes(),response===STANDBY?[STANDBY,OFF]:[STANDBY]);
 }
});
test('late application is checked once after 700ms and missing shutdown reads time out safely',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=harness();h.run(0,10000,OFF);
 const stop=h.c.stop();h.c.observe(OFF,'poll');
 const count=h.commands.length;
 t.mock.timers.tick(699);assert.equal(h.commands.length,count);
 t.mock.timers.tick(1);assert.equal(h.commands.length,count+1);
 h.c.observe(STANDBY,'poll');assert.equal(await stop,true);
 assert.deepEqual(h.changes(),[STANDBY,OFF]);
 const silent=harness();silent.run(0,10000,OFF);silent.at(10100,STANDBY);
 const timeout=silent.c.stop();t.mock.timers.tick(2000);
 assert.equal(await timeout,false);assert.deepEqual(silent.changes(),[STANDBY]);
});
test('only a confirmed profile with subsequent video is remembered',()=>{
 let video=0;const saved=[];
 const h=harness({videoAtUs:()=>video,saveProfile:p=>saved.push(p)});
 h.run(0,10000,OFF);video=10050000;h.at(10100,STANDBY);
 assert.deepEqual(saved,[]);
 video=10500000;h.at(11000,STANDBY);h.at(12000,STANDBY);
 assert.deepEqual(saved,[STANDBY]);
});
test('offline DR_ACTIVE replay needs an exact match plus video and cannot enable a live profile',()=>{
 for(const target of [STANDBY,ACTIVE]){
  const request={at:0,restore:OFF,target};
  assert.equal(activationResult(request,OFF,500000,true),'pending');
  assert.equal(activationResult(request,target,1000000,false),'pending');
  assert.equal(activationResult(request,target,2000000,true),'confirmed');
  assert.equal(activationResult(request,target,3100000,true),'unconfirmed');
  assert.equal(activationResult(request,OFF,3100000,true),'unconfirmed');
  for(const other of ['010001','343207','333205','333201'])
   assert.equal(activationResult(request,other,1200000,true),'yielding');
  assert.equal(profileResult(target,target,100,101),'verified');
  assert.equal(profileResult(target,target,100,99),'no-video');
  for(const other of ['343207','333201','333205',target===ACTIVE?STANDBY:ACTIVE])
   assert.equal(profileResult(target,other,100,101),'mismatch');
 }
 const h=harness({profile:ACTIVE});h.run(0,10000,OFF);
 assert.deepEqual(h.changes(),[STANDBY]);
});
test('shutdown keeps the transport alive, drains an older poll, and sends one release',async t=>{
 let now=0,tick;const writes=[];
 t.mock.method(global,'setInterval',fn=>{tick=fn;return {};});
 const child=new EventEmitter();
 child.stdin=Object.assign(new EventEmitter(),{write:line=>writes.push(line.trim()),end(){}});
 child.stdout=new EventEmitter();child.stderr=new EventEmitter();
 child.kill=()=>child.emit('exit',0);
 const reader=new Perception({cameraOnly:true,nowMs:()=>now,nowUs:()=>now*1000,spawn:()=>child});
 await reader.start();
 const reply=s=>child.stdout.emit('data','ok '+s+'\n');
 for(now=0;now<=10000;now+=1000){if(now)tick();reply(OFF);}
 tick();reply(STANDBY);assert.equal(reader.camera.owned,true);
 now+=1000;tick();
 const done=reader.stop();
 assert.equal(reader.stop(),done);
 reply(STANDBY);assert.match(writes.at(-1),/ 17 1$/);
 reply(STANDBY);await done;
 assert.deepEqual(writes.filter(s=>s.includes(' 20 1 ')).map(s=>s.slice(-6)),[STANDBY,OFF]);
 assert.equal(reader.child,null);
});

test('notifications cannot grant ownership or turn a superseded OFF reply into a command',()=>{
 const h=harness();h.run(0,9000,OFF);
 h.c.poll();h.c.observe('010001','notification');h.c.observe(OFF,'poll');
 assert.equal(h.c.current,'010001');
 h.run(10000,20000,OFF);
 assert.deepEqual(h.changes(),[STANDBY]);
 h.c.observe(STANDBY,'notification');h.c.observe(STANDBY,'poll');
 assert.equal(h.c.owned,false);
 h.at(21000,STANDBY);
 assert.equal(h.c.owned,true);
 h.c.poll();h.c.observe('343207','notification');h.c.observe(STANDBY,'poll');
 assert.equal(h.c.owned,false);assert.equal(h.c.current,'343207');
});
test('a stalled getter is drained without accepting late evidence, even with notifications',()=>{
 let us=0;
 const c=new CameraControl({nowUs:()=>us,wallMs:()=>us/1000});
 c.start(()=>{});c.tick();c.observe(OFF,'poll');
 for(;us<=10000000;us+=1000000){c.tick();c.observe(OFF,'poll');}
 assert.ok(c.pending);
 c.tick();us+=3000000;c.observe(STANDBY,'notification');c.tick();
 assert.equal(c.status().readTimeouts,1);
 assert.equal(c.status().lastFailure,'read-timeout');
 assert.equal(c.stateUnavailable,true);
 c.observe(STANDBY,'poll');assert.equal(c.current,null);
 c.tick();c.observe(STANDBY,'poll');assert.equal(c.owned,false);
 assert.equal(c.status().gaps,1);assert.equal(c.status().wakes,0);
});
test('possible suspend during a confirmed session invalidates ownership before shutdown',async()=>{
 let clock=0;
 const h=harness({wallMs:()=>clock});
 for(let t=0;t<=10000;t+=1000){clock=t;h.at(t,OFF);}
 clock=11000;h.at(11000,STANDBY);assert.equal(h.c.owned,true);
 clock+=120000;
 assert.equal(await h.c.stop(),false);
 assert.deepEqual(h.changes(),[STANDBY]);
});
test('sleep stops the reader and wake requires a fresh startup guard',async t=>{
 let us=0,tick;const writes=[],children=[];
 t.mock.method(global,'setInterval',fn=>{tick=fn;return {};});
 const reader=new Perception({cameraOnly:true,nowUs:()=>us,spawn(){
  const child=new EventEmitter();
  child.stdin=Object.assign(new EventEmitter(),{write:s=>writes.push(s.trim()),end(){}});
  child.stdout=new EventEmitter();child.stderr=new EventEmitter();
  child.kill=()=>child.emit('exit',0);children.push(child);return child;
 }});
 await reader.start();
 const sample=()=>{tick();children.at(-1).stdout.emit('data','ok '+OFF+'\n');us+=1000000;};
 for(let i=0;i<9;i++)sample();
 reader.setSleeping(true);await reader.stop();await reader.start();
 assert.equal(children.length,1);
 reader.setSleeping(false);await reader.start();
 assert.equal(children.length,2);
 assert.equal(reader.camera.status().wakes,1);
 assert.ok(reader.watch.events.some(e=>e.kind==='camera-sleep'));
 for(let i=0;i<10;i++)sample();
 assert.equal(writes.some(s=>s.includes(' 20 1 ')),false);
 sample();assert.equal(writes.at(-1).slice(-6),STANDBY);
 await reader.stop(false);
});
test('head unit remembers only a verified standby profile and never restores ownership on load',async t=>{
 const fs=require('fs'),os=require('os'),path=require('path');
 const {CameraProfile}=require('../recorder/files/camera-profile');
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-profile-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=new CameraProfile(dir,123);
 assert.equal(await store.load(),null);
 const h=harness({videoAtUs:()=>11500000,saveProfile:p=>store.save(p)});
 h.run(0,10000,OFF);h.at(11000,STANDBY);h.at(12000,STANDBY);
 await h.c.saving;
 const profile=await new CameraProfile(dir,123).load();
 assert.equal(profile,STANDBY);
 assert.equal(fs.statSync(store.file).mode&0o777,0o600);
 const next=harness({profile});next.at(0,STANDBY);
 assert.equal(next.c.owned,false);assert.deepEqual(next.changes(),[]);
 await assert.rejects(store.save(ACTIVE));
 for(const data of ['{',JSON.stringify({schema:1,profile:ACTIVE}),JSON.stringify({schema:1,profile,owned:true})]){
  fs.writeFileSync(store.file,data);
  assert.equal(await store.load(),null);
 }
});

test('profile evidence follows complete recorded frames even when earlier video is written late',async t=>{
 const {Recorder}=require('../recorder/files/recorder');
 const fs=require('fs'),os=require('os'),path=require('path');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-camera-video-')));
 const rec=new Recorder({root,guard:{check:async()=>{}},nowUs:()=>12500000,reorderWindow:0});
 t.after(async()=>{await rec.stop('test');fs.rmSync(root,{recursive:true,force:true});});
 const h=harness({videoAtUs:()=>rec.lastRecordedFrameUs});
 h.run(0,10000,OFF);h.at(11000,STANDBY);
 let sequence=0;
 async function frame(atUs){
  for(const type of [0x67,0x68,0x65]){
   const p=Buffer.alloc(14);p[0]=128;p[1]=type===0x65?224:96;
   p.writeUInt16BE(++sequence,2);p.writeUInt32BE(atUs,4);p.writeUInt32BE(1,8);
   p[12]=type;p[13]=0x88;rec.packet(p,atUs);
  }
  if(atUs===12000000){
   assert.ok(rec.queuedBytes>0);
   h.at(12600,STANDBY);
   assert.equal(h.c.verifiedProfile,null);
  }
  rec.kick(true);
  while(rec.running)await rec.running;
  assert.equal(rec.error,null);
 }
 await frame(10500000);h.at(12500,STANDBY);
 assert.equal(rec.lastRecordedFrameUs,10500000);
 assert.equal(h.c.verifiedProfile,null);
 await frame(12000000);assert.equal(rec.lastRecordedFrameUs,12000000);h.at(13000,STANDBY);
 assert.equal(h.c.verifiedProfile,STANDBY);
});

test('shutdown drains a getter superseded by a matching notification before checking the ECU',async()=>{
 const h=harness();h.run(0,10000,OFF);
 h.c.poll();h.c.observe(STANDBY,'notification');
 assert.equal(h.c.owned,false);
 const count=h.commands.length,stop=h.c.stop();
 h.c.observe(OFF,'poll');
 assert.equal(h.commands.length,count+1);
 assert.match(h.commands.at(-1),/ 17 1$/);
 h.c.observe(STANDBY,'poll');
 assert.equal(await stop,true);
 assert.deepEqual(h.changes(),[STANDBY,OFF]);
});
test('a parking takeover during delayed shutdown cancels the follow-up and release',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=harness();h.run(0,10000,OFF);
 const stop=h.c.stop();h.c.observe(OFF,'poll');
 const count=h.commands.length;
 h.c.observe('010001','notification');t.mock.timers.tick(2000);
 assert.equal(await stop,false);
 assert.equal(h.commands.length,count);
 assert.deepEqual(h.changes(),[STANDBY]);
});

test('an absent XView3D service on the head unit is distinct from an ignored activation',()=>{
 const reader=new Perception({cameraOnly:true,nowUs:()=>1000000});
 const sent=[];reader.camera.start(cmd=>sent.push(cmd));reader.camera.tick();
 reader.feed(Buffer.from('error service 0x3003.1 not there\n'));
 const s=reader.camera.status();
 assert.equal(s.lastFailure,'service-unavailable');
 assert.equal(s.serviceUnavailable,1);
 assert.equal(s.transportErrors,0);
 assert.equal(s.unconfirmed,0);
 assert.equal(s.attempts,0);
 assert.equal(reader.camera.stateUnavailable,true);
 assert.equal(reader.camera.read,null);
 assert.deepEqual(sent,['call 0x3003 1 17 1']);
 reader.feed(Buffer.from('error unspecified\n'));
 assert.equal(reader.camera.status().transportErrors,1);
});

test('parked handoff replay handles OFF with retained mosaic mode and perspective',async()=>{
 // Measured transitions on iDrive 7. Intermediate one-second polls are simulated.
 let ms=0;
 const c=new CameraControl({nowUs:()=>ms*1000,wallMs:()=>ms}),changes=[];
 c.start(cmd=>{if(cmd.includes(' 20 1 '))changes.push([ms,cmd.slice(-6)]);});
 function poll(at,state){ms=at;c.poll();c.observe(state,'poll');}
 function notice(at,state){ms=at;c.observe(state,'notification');}
 poll(89,'003207');
 for(let t=1054;t<=11054;t+=1000)poll(t,'003207');
 notice(11162,STANDBY);assert.equal(c.owned,false);
 for(let t=12055;t<=35055;t+=1000)poll(t,STANDBY);
 assert.equal(c.owned,true);
 notice(35637,'010000');assert.equal(c.owned,false);
 for(let t=36055;t<=44055;t+=1000)poll(t,'010000');
 notice(44850,'000000');
 assert.deepEqual(changes,[[11054,STANDBY]]);
 poll(45062,'000000');
 notice(45223,STANDBY);assert.equal(c.owned,false);
 poll(46559,STANDBY);assert.equal(c.owned,true);
 for(let t=47559;t<=51559;t+=1000)poll(t,STANDBY);
 ms=52240;const stop=c.stop();
 ms=52249;c.observe(STANDBY,'poll');
 assert.equal(await stop,true);
 assert.deepEqual(changes,[[11054,STANDBY],[45062,STANDBY],[52249,'000000']]);
 assert.equal(c.status().preemptions,1);assert.equal(c.status().confirmations,2);
});
