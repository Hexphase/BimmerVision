'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {UI}=require('../idrive/src/native-ui'),display=require('../idrive/src/health-display');
const data=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json').containers;
const xml=fs.readFileSync(path.join(__dirname,'../idrive/rhmiData/uiDescriptions/ID7/application.xml'),'utf8');
const pause=()=>new Promise(resolve=>setImmediate(resolve));
test('the rotary selector follows three compact lines and keeps the selected section across refresh and Back',async()=>{
 const health=xml.split('<container id="1100"')[1].split('</container>')[0];
 const list=health.split('name="List">')[1].split('</layoutGroup>')[0];
 assert.equal((list.match(/widget="LT_Label_1Row"/g)||[]).length,3);
 assert.doesNotMatch(list,/4Row|3Row/);
 const components=[...list.matchAll(/<component id="(\d+)"/g)].map(m=>data[1100].components[m[1]]);
 assert.deepEqual(components.filter(x=>x.properties.Focusable.value===3).map(x=>x.name),['HEALTH_SECTION','HEALTH_HISTORY','HEALTH_BACK']);
 const menu=components[3];
 assert.deepEqual(menu.rows.map(row=>row.ItemText.value),display.sections);
 const rhmi=new EventEmitter(),controls={},values={},selected=[],opened=[],commands=[];
 const desk={state:'Recording',recordingEnabled:true,drive:{},volumeToken:'usb',activeId:'active',heartbeatMonotonicUs:12000000,
  videoHealth:{lastFrameUs:11950000,lastIntraUs:11800000,incomingFps:30.1,savedFps:30,gapCount:2,writeMs:4,syncMs:120},
  metrics:{lastVideoWriteMonotonicUs:11997000,queuedBytes:5,queueLimit:10},supervision:{coverage:'mosaic',healthy:true},
  recordedDrives:{volumeToken:'usb',total:2,page:0,pageCount:1,drives:[
   {id:'one',totalClips:5,lockedClips:1,quality:{checked:4,issues:1,unknown:1,gapSeconds:2.3,limitedSeconds:12}},
   {id:'two',totalClips:3,lockedClips:0,quality:null}]}};
 const ids={HOME:1,RECORDING_HEALTH:1100,RECORDED_DRIVES:400};
 rhmi.getByName=name=>{
  if(controls[name])return controls[name];
  const c=controls[name]=new EventEmitter();
  c.getId=()=>ids[name]||name;c.setValue=async(r,k,v)=>{if(r==='SelectedItem')selected.push(k);else values[name]=v;};
  c.setEnabled=async v=>{values[name+'.enabled']=v;};c.updateResources=async()=>{};return c;
 };
 rhmi.mapEntryState=async()=>{};
 rhmi.openState=async s=>{opened.push(s);rhmi.emit('applicationStackChanged',{ROOT_APP:s==='RECORDED_DRIVES'?[1,1100,400]:s==='RECORDING_HEALTH'?[1,1100]:[1]});};
 const ui=new UI({rhmi,recording:{read:()=>desk,intent:()=>({continuous:true}),update:v=>{
  if(v.driveCommand){commands.push(v.driveCommand);desk.recordedDrives.commandId=v.driveCommand.id;}
 }},monotonicMs:()=>12000});
 await ui.initialize();ui.visible=true;await ui.press('HOME_HEALTH');
 assert.match(values.HEALTH_VIDEO,/Recording/);assert.match(values.HEALTH_USB,/50%/);
 for(let row=1;row<display.sections.length;row++){
  controls.HEALTH_SECTION.emit('action',{row});await pause();
  assert.equal(ui.healthSection,row);
  for(const k of ['HEALTH_VIDEO','HEALTH_CAMERA','HEALTH_USB']){
   assert.doesNotMatch(values[k],/\n|undefined|NaN/);assert.ok(values[k].length<=48,values[k]);
  }
 }
 const changes=selected.length;
 await ui.render();await ui.render();assert.equal(selected.length,changes);
 controls.HEALTH_SECTION.emit('action',{row:99});await pause();
 assert.equal(ui.healthSection,display.sections.length-1);
 desk.capturePressure=true;await ui.render();controls.HEALTH_HISTORY.emit('action');await pause();
 assert.equal(commands.length,0);assert.equal(values['HEALTH_HISTORY.enabled'],false);
 desk.capturePressure=false;await ui.render();controls.HEALTH_HISTORY.emit('action');await pause();
 assert.equal(opened.at(-1),'RECORDED_DRIVES');assert.equal(commands[0].action,'list');
 assert.match(values.DRIVES_TITLE,/health/i);assert.match(values.DRIVES_STATUS,/4 checked/);assert.match(values.DRIVES_STATUS,/1 flagged/);
 assert.match(values.DRIVES_STATUS,/2.3s/);assert.match(values.DRIVES_STATUS,/12s/);
 controls.DRIVES_LIST.emit('action',{row:1});await pause();
 assert.match(values.DRIVES_STATUS,/no health data/i);assert.doesNotMatch(values.DRIVES_STATUS,/flagged/);
 assert.equal(commands.length,1);
 rhmi.emit('applicationStackChanged',{ROOT_APP:[1,1100]});await pause();
 assert.equal(ui.healthSection,display.sections.length-1);assert.equal(ui.recordedDrivesUI.active,false);
 controls.HEALTH_BACK.emit('action');await pause();assert.equal(ui.page,'home');
 await ui.press('HOME_HEALTH');assert.equal(ui.healthSection,0);
});
