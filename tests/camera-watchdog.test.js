'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Watchdog}=require('../recorder/files/camera-watchdog');
const {CameraControl}=require('../recorder/files/camera-control');
const {Perception}=require('../recorder/files/perception');
const {EventEmitter}=require('events');

test('persistent factory parking while moving prompts a read without forcing a view',()=>{
 let us=0;
 const w=new Watchdog(),c=new CameraControl({nowMs:()=>us/1000,nowUs:()=>us});
 const commands=[]; c.start(x=>commands.push(x));w.start(us);
 for(;us<235000000;us+=500000){
   c.observe('010001');
   if(w.tick(us,c,{value:48,unit:'km/h',atUs:us,valid:true},{value:'D',valid:true,atUs:us})){
     const action=w.takeAction();
     assert.equal(action.type,'parking-recheck');c.recover();c.observe('010001','poll');
   }
   assert.equal(w.mode,us<10000000?'parking':'parking-moving');
 }
 assert.deepEqual(commands,['call 0x3003 1 17 1']);
 w.tick(us,c,{value:131,unit:'km/h',atUs:0,valid:true});
 assert.equal(w.mode,'parking');
 c.observe('323207');w.tick(us,c,null);
 assert.equal(w.mode,'mosaic');
});
test('parking and panoramic states allow fast retry only after a confirmed release',()=>{
 for(const park of ['010000','010001','020500']){
  let us=0;const commands=[],c=new CameraControl({nowMs:()=>us/1000,nowUs:()=>us});
  c.start(x=>{if(x.includes(' 20 1 '))commands.push(x);});
  const poll=hex=>{c.poll();c.observe(hex,'poll');};
  for(;us<=10000000;us+=1000000)poll('000000');
  poll('323207');c.observe(park);assert.equal(commands.length,1);
  us+=100000;poll('000000');assert.equal(commands.length,2);
  c.observe(park);poll('000000');assert.equal(commands.length,2);
 }
});
test('stale reader uses increasing backoff and resets after sustained fresh samples',()=>{
 const w=new Watchdog();w.start(0);
 assert.equal(w.tick(11999999,{}),false);
 assert.equal(w.tick(12000000,{}),true);w.start(12000000);
 assert.equal(w.tick(41000000,{}),false);
 assert.equal(w.tick(42000000,{}),true);w.start(42000000);
 assert.equal(w.tick(101000000,{}),false);
 for(let t=102000000;t<=132000000;t+=500000)w.tick(t,{observedAtUs:t,current:'010001'});
 assert.equal(w.failures,0);
});
test('real transport loop retires only the stale reader and ignores late replies',async t=>{
 let us=0,tick;const writes=[],children=[];
 t.mock.method(global,'setInterval',fn=>{tick=fn;return {};});
 const reader=new Perception({cameraOnly:true,nowMs:()=>us/1000,nowUs:()=>us,spawn(){
   const child=new EventEmitter();
   child.stdin=Object.assign(new EventEmitter(),{write:x=>writes.push(x),end(){}});
   child.stdout=new EventEmitter();child.stderr=new EventEmitter();
   child.kill=()=>child.emit('exit',0);children.push(child);return child;
 }});
 await reader.start();const old=children[0];
 old.stdout.emit('data','ok 010001\n');
 us=13000000;tick();assert.equal(reader.child,null);
 await reader.start();assert.equal(children.length,2);
 old.stdout.emit('data','ok 000000\n');assert.equal(reader.camera.current,null);
 children[1].stdout.emit('data','ok 323207\n');tick();
 assert.equal(reader.watch.mode,'mosaic');
 assert.equal(writes.some(x=>x.includes(' 20 1 ')),false);
 await reader.close();
});

function drive(w,ms,value,gear='D',current='010001',unit='km/h',age=0){
 const now=ms*1000,atUs=now-age;
 return w.tick(now,{current,observedAtUs:now},{value,unit,valid:true,atUs},{value:gear,valid:true,atUs});
}
test('G42 thresholds are strict, accept mph, and include the reverse parking state',()=>{
 const w=new Watchdog();w.start(0);
 assert.equal(drive(w,0,50),false);
 assert.equal(drive(w,500,90,'R'),false);
 assert.equal(drive(w,1000,90,'D','030000'),false);
 assert.equal(drive(w,4000,90,'D','010001','km/h',2100000),false);
 assert.equal(drive(w,4500,31,'D','010001','mph'),false);
 assert.equal(drive(w,5000,32,'D','010001','mph'),true);
 assert.equal(w.limit,'speed');
 w.start(5500);
 w.resetDrive();
 assert.equal(w.tick(5500*1000,{}),false);
 assert.equal(drive(w,9000,80),false);
 assert.equal(w.restarts,0);assert.equal(w.parkingChecks,1);
 drive(w,9500,0,'N');
 for(let i=0;i<=25;i++)assert.equal(drive(w,10000+i*1000,36),false);
 assert.equal(w.distance,250);
 assert.equal(drive(w,36000,36),true);
 assert.equal(w.limit,'distance');
 drive(w,37000,0,'R');
 drive(w,38000,36);drive(w,39000,36);drive(w,42000,36);
 assert.equal(w.distance,0);

 const reverse=new Watchdog();reverse.start(0);
 assert.equal(drive(reverse,0,0,'R','010100'),false);
 assert.equal(drive(reverse,1000,60,'D','010100'),true);
});
test('parking rechecks are rate limited across gear, telemetry and view changes',()=>{
 for(const [gear,hex,age] of [['R','010001',0],['P','010001',0],['D','010100',0],['D','030000',0],['D','010001',2100000]]){
  const w=new Watchdog();w.start(0);
  assert.equal(drive(w,0,55),true);
  assert.deepEqual(w.takeAction(),{type:'parking-recheck'});
  assert.equal(drive(w,1000,55,gear,hex,'km/h',age),false);
  assert.equal(w.takeAction(),null);
  assert.equal(drive(w,1500,55),false);
  assert.equal(w.takeAction(),null);
 }
});
test('issue 9 replay requests four-camera recovery without treating speed as release',()=>{
 // Synthetic inputs model the reported sequence without publishing trip data.
 const trace=Array.from({length:868},(_,i)=>[i*1000,
   i<16?'323207':i<153||i===165||i===169?'010001':'020500',
   i<14?'P':'D',i<56||i>=150&&i<186?10:55]);
 const w=new Watchdog(),refresh=[],writes=[];
 let us=0;
 const c=new CameraControl({nowMs:()=>us/1000,nowUs:()=>us});
 const start=()=>{w.start(us);c.start(x=>writes.push(x));};
 start();
 for(const [ms,hex,gear,speed] of trace){
   us=ms*1000;c.observe(hex);
   if(drive(w,ms,speed,gear,hex)){
     const action=w.takeAction();
     assert.equal(action.type,'parking-recheck');
     refresh.push([ms,hex,w.limit]);
     c.recover();
     c.observe(hex,'poll');
   }
 }
 assert.equal(trace.length,868);
 assert.deepEqual(refresh,[[56000,'010001','speed'],[186000,'020500','speed']]);
 assert.deepEqual(writes,Array(2).fill('call 0x3003 1 17 1'));
 // Simulated fresh idle after the trace, including the startup guard.
 for(let i=0;i<=10;i++){us+=1000000;c.poll();c.observe('000000','poll');}
 assert.deepEqual(writes.filter(x=>x.includes(' 20 1 ')),['call 0x3003 1 20 1 323207']);
 assert.equal(c.owned,false);
});
test('real reader waits for parking release, requests once and verifies four-camera recovery',async t=>{
 let us=0,tick;const writes=[],children=[];
 t.mock.method(global,'setInterval',fn=>{tick=fn;return {};});
 const reader=new Perception({cameraOnly:true,nowMs:()=>us/1000,nowUs:()=>us,
  speed:()=>({value:55,unit:'km/h',valid:true,atUs:us}),
  selector:()=>({value:'D',valid:true,atUs:us}),spawn(){
   const child=new EventEmitter();
   child.stdin=Object.assign(new EventEmitter(),{write:x=>writes.push(x),end(){}});
   child.stdout=new EventEmitter();child.stderr=new EventEmitter();
   child.kill=()=>child.emit('exit',0);children.push(child);return child;
 }});
 await reader.start();
 children[0].stdout.emit('data','ok 020500\n');tick();
 assert.equal(reader.child,children[0]);
 const reply=hex=>children[0].stdout.emit('data','ok '+hex+'\n');
 for(let i=0;i<15;i++){us+=1000000;tick();reply('020500');}
 assert.equal(reader.watch.restarts,0);
 assert.equal(reader.watch.parkingChecks,1);
 assert.ok(reader.watch.events.some(e=>e.kind==='still-parking'));
 assert.equal(writes.filter(x=>x.includes(' 20 1 ')).length,0);
 for(let i=0;i<=10;i++){us+=1000000;tick();reply('000000');}
 assert.equal(writes.filter(x=>x.includes(' 323207')).length,1);
 assert.equal(reader.camera.owned,false);
 us+=1000000;tick();reply('323207');tick();
 assert.equal(reader.watch.mode,'mosaic');
 assert.equal(reader.camera.owned,true);
 const done=reader.close();reply('323207');await done;
 assert.equal(writes.filter(x=>x.includes(' 20 1 000000')).length,1);
});
