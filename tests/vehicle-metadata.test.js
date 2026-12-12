'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {VehicleMetadata,decode}=require('../recorder/files/vehicle-metadata');
function parse(kind,values){
 const e=Object.keys(values).map(n=>({n,t:'Enum',e:{[values[n]]:1}}));
 return decode(kind,{e},values);
}
test('P R N and D are separate from numbered gears and S/M programs',()=>{
 const m=new VehicleMetadata();
 for(const selection of ['P','R','N','_1','_8']){
   m.take('selection',parse('selection',{statusGearSelectionDrive:selection}),100);
   for(const program of ['S','M']){
     m.take('gearDisplay',parse('gearDisplay',{dummy2:program+'_MINUS_PROGRAMM'}),100);
     const r=m.snapshot(101),drive=selection.startsWith('_');
     assert.equal(r.selector.value,drive?'D':selection);
     assert.equal(r.gear?.value,drive?Number(selection[1]):undefined);
     assert.equal(r.transmissionProgram?.value,drive?program:undefined);
   }
 }
 assert.equal(parse('selection',{statusGearSelectionDrive:'NP'}),null);
 assert.deepEqual(m.snapshot(2100000),{});
});
test('drive mode cannot set a transmission program, Headlight flasher counts as high beam',()=>{
 const m=new VehicleMetadata();
 m.take('experience',parse('experience',{actualValueModeDrivingExperience:'SPORT_DYNAMIC'}),1);
 m.take('selection',parse('selection',{statusGearSelectionDrive:'_4'}),1);
 const lights={statusLightStatusError:'LAMPENZUSTANDS_MINUS_SIGNALE_SIND_IN_ORDNUNG',statusDippedBeam:'AUS',statusMainBeam_headlightFlasher:'EIN'};
 m.take('lights',parse('lights',lights),1);
 const r=m.snapshot(2);
 assert.equal(r.transmissionProgram,undefined);assert.equal(r.driveMode.value,'Sport');
 assert.equal(r.highBeams.value,true);assert.equal(r.lowBeams.value,false);assert.equal(r.headlights.value,true);
 assert.equal(parse('lights',{...lights,statusLightStatusError:'SIGNAL_UNGUELTIG'}),null);
 assert.equal(parse('experience',{actualValueModeDrivingExperience:'INITIALISIERUNG'}),null);
 assert.equal(parse('experience',{actualValueModeDrivingExperience:'ECO_PRO_EFFICIENT'}).driveMode,'Eco Pro');
 assert.equal(parse('experience',{actualValueModeDrivingExperience:'COMFORT_PLUS'}).driveMode,'Comfort Plus');
});
test('telemetry includes unchanged signals on later samples, omits expired and invalid readings',()=>{
 const {Telemetry}=require('../recorder/files/telemetry');
 const rows=[],t=new Telemetry({onEvent:e=>rows.push(e)});
 const source={kind:'selection'};
 t.take(source,{selector:'D',gear:4},0);t.take(source,{selector:'D',gear:4},500000);
 assert.equal(rows.length,1);
 t.take({kind:'brake'},{braking:false},600000);
 assert.equal(rows[1].fields.gear.value,4);assert.equal(rows[1].fields.gear.ageUs,100000);
 t.take(source,null,700000);assert.equal(rows[2].fields.gear,undefined);
});
