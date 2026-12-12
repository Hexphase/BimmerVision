'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Watchdog}=require('../recorder/files/camera-watchdog');
const {CameraControl}=require('../recorder/files/camera-control');
const {Perception}=require('../recorder/files/perception');
const {EventEmitter}=require('events');

test('persistent factory parking while moving flags coverage without a perspective request',()=>{
 let us=0;
 const w=new Watchdog(),c=new CameraControl({nowMs:()=>us/1000,nowUs:()=>us});
 const commands=[]; c.start(x=>commands.push(x));w.start(us);
 for(;us<235000000;us+=500000){
   c.observe('010001');
   assert.equal(w.tick(us,c,{value:48,unit:'km/h',atUs:us,valid:true}),false);
   assert.equal(w.mode,us<10000000?'parking':'parking-moving');
 }
 assert.equal(commands.length,0);
 w.tick(us,c,{value:131,unit:'km/h',atUs:0,valid:true});
 assert.equal(w.mode,'parking');
 c.observe('323207');w.tick(us,c,null);
 assert.equal(w.mode,'mosaic');
});
test('both parking states allow fast retry only after a confirmed release',()=>{
 for(const park of ['010000','010001']){
  let us=0;const commands=[],c=new CameraControl({nowMs:()=>us/1000,nowUs:()=>us});
  c.start(x=>commands.push(x));
  for(;us<=10000000;us+=1000000)c.observe('000000');
  c.observe('323207');c.observe(park);assert.equal(commands.length,1);
  us+=100000;c.observe('000000');assert.equal(commands.length,2);
  c.observe(park);c.observe('000000');assert.equal(commands.length,2);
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
