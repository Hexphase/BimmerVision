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

test('camera lifecycle diagnostics expose bounded counters and no arbitrary fields',()=>{
 const report=camera({mode:'idle',parkingChecks:2,activation:{phase:'retry',lastFailure:'activation-unconfirmed',
  attempts:4,unconfirmed:3,readTimeouts:1,preemptions:0,transportErrors:0,wakes:2,verifiedProfile:'323207',secret:'private'},
  events:[{kind:'activation-unconfirmed',atUs:100,seq:1},{kind:'camera-wake',atUs:101,seq:2}]});
 assert.equal(report.parkingChecks,2);
 assert.equal(report.activation.unconfirmed,3);
 assert.equal(report.activation.lastFailure,'activation-unconfirmed');
 assert.equal(report.activation.verifiedProfile,'323207');
 assert.equal(report.events.length,2);
 const invalid=camera({mode:'parking',activation:{phase:'private',lastFailure:'private',attempts:-1,verifiedProfile:'private'}});
 assert.doesNotMatch(JSON.stringify([report,invalid]),/private/);
 assert.equal(invalid.activation.attempts,null);
});
