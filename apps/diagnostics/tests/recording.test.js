'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {Monitor,camera}=require('../collector/files/recording-monitor');
test('passive session records brief transitions once, auto stops and retains report',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bv-test-')),file=path.join(root,'report');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let us=100;
 const source={app:()=>({uid:12345}),clockUs:()=>us,recorderVersion:()=>null,status:()=>({fresh:true,
  watch:camera({mode:'parking-moving',hex:'010001',private:'secret',events:[
   {kind:'observed',seq:1,atUs:100,hex:'000000',token:'secret'},{kind:'secret',seq:2,atUs:100}]})})};
 const m=new Monitor(file,source,()=>({processes:1}));
 t.after(()=>m.finish('cleanup'));
 assert.equal(m.start().running,true);
 us+=1000000;m.sample();
 us+=1800000000;m.sample();
 assert.equal(m.running,false);
 const saved=new Monitor(file,source).report();
 assert.equal(saved.interrupted,false);
 assert.equal(saved.records[1].recorder.watch.events.length,1);
 assert.equal(saved.records[2].recorder.watch.events.length,0);
 assert.equal(saved.records[3].parkingAlerts,1);
 assert.doesNotMatch(JSON.stringify(saved),/secret/);
 assert.equal(m.start().running,false);
 assert.equal(m.start(true).running,true);
 m.finish('owner');
 fs.appendFileSync(file,'{"partial"');
 assert.equal(m.report().records.length,3);
});
test('coverage limits survive export without inferring screen visibility',()=>{
 const result=camera({mode:'parking',limit:'distance',forwardMeters:251,parkingUiActive:'unknown',
 events:[{seq:1,atUs:42,kind:'limit-distance'},{seq:2,atUs:43,kind:'reader-refresh'}]});
 assert.equal(result.limit,'distance');
 assert.equal(result.forwardMeters,251);
 assert.equal(result.parkingUiActive,null);
 assert.deepEqual(result.events.map(e=>e.kind),['limit-distance','reader-refresh']);
});
