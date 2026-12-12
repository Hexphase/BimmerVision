'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const {readSignal,SOURCES}=require('../recorder/files/oem-signals');
const {Telemetry}=require('../recorder/files/telemetry');
const {BvrParser}=require('../recorder/files/mobile-web/bvr-parser');
const gas={e:[{n:'actualValueAngleAcceleratorPedal',t:'UInt16',bw:12},
  {n:'qualifierActualValueAngleAcceleratorPedal',e:{SIGNALWERT_IST_GUELTIG_UND_ABGESICHERT_UND_PLAUSIBILISIERT:1,RESERVIERT:2}}]};
const angle=(x,q=1)=>readSignal('gas',gas,{actualValueAngleAcceleratorPedal:x,qualifierActualValueAngleAcceleratorPedal:q});
const level=x=>readSignal('driverBrake',{e:[{n:'statusBrakingDriver',t:'UInt8',bw:6}]},{statusBrakingDriver:x});
test('valid actual pedal angle, including zero, and no invented values for reserved inputs',()=>{
 assert.equal(angle(0).percent,0);assert.equal(angle(1200).percent,30);assert.equal(angle(4000).percent,100);
 for(const v of [-1,4001,4095,NaN])assert.equal(angle(v),null);
 assert.equal(angle(123,2),null);
});
test('driver brake status is ordinal, never a linear pressure percentage',()=>{
 assert.equal(SOURCES.filter(x=>x.kind==='driverBrake').length,1);
 assert.deepEqual([16,17,19,23,24].map(x=>level(x).stage),[0,1,2,3,0]);
 assert.equal(level(18).stage,null);assert.equal(level(63),null);
});
test('retain legacy switches, bound unchanged chassis samples and expire readings',()=>{
 let packets=0;
 const t=new Telemetry({onEvent:()=>packets++});
 const take=(kind,data,at=0)=>t.take(SOURCES.find(s=>s.kind===kind),data,at);
 take('gas',angle(1100));take('brake',{braking:true});
 for(let i=0;i<100;i++)take('driverBrake',level(19),i*10000);
 assert.equal(packets,3);
 const p=new BvrParser(new ArrayBuffer(0));
 function get(now,sec=1){p.telemetryRecords=[{atUs:now,fields:t.snapshot(now)}];return p.getTelemetryAtTime(sec,0);}
 const r=get(1000000);assert.equal(r.acceleratorPositionPct,27.5);assert.equal(r.brakeStage,2);
 assert.equal(t.fields.accelerator.value,true);assert.equal(t.fields.brake.value,true);
 assert.equal(get(1000000,4).brakeStage,null);assert.equal(get(1000000,4).acceleratorPositionPct,null);
 take('driverBrake',level(20),1000000);take('gas',{accelerator:true},1000000);
 const legacy=get(1000000);assert.equal(legacy.brakeStage,null);assert.equal(legacy.acceleratorPositionPct,null);assert(legacy.gasPressed);
});
