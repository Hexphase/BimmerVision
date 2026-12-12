'use strict';
// Exercise the real ID7 entry point and its buttons against a simulated SDK and local collector.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict');
const {EventEmitter}=require('events');
module.exports=async function testIdrive(){
  const elements={},sent=[],opened=[];let tracking=false,report=false,saved=false;let armed=false, captured=false, exported=false;
  const element=n=>{if(!elements[n]){const e=new EventEmitter();e.setValue=async(_row,_column,text)=>{e.text=text;};elements[n]=e;}return elements[n];};
  const app=new EventEmitter();app.startReason='ENTRY_POINT';app.start=async()=>{};
  app.rhmiApplication={mapEntryState:async()=>{},openEntryState:async()=>{},openState:async n=>opened.push(n),getByName:element};
  const response={message:'Ready',scenario:'Parking view',running:false,ready:false,next:''};
  const module={exports:{}};
  function mock(name){
    if(name==='./lib/drive')return {openDrive:()=>({root:'/fixture',close(){}}),prefix:()=>'test',saveFile:(drive,file,bytes)=>{assert.equal(file,'test.json');if(JSON.parse(bytes).records){saved=true;return;}assert(JSON.parse(bytes).parkedHistory);exported=true;}};
    if(name==='./lib/parking-history')return {history:()=>({clips:[]}),save:()=>'Saved parked history to USB.'};
    if(name==='./lib/run')return {Diagnostics:class {
      start(type,previews){this.job={started:0};this.phase=type+(previews?' + previews':'');}
      finish(){this.job=null;this.phase='Saved';} close(){} sample(){}
    }};
    if(name==='oap-sdk') return {OnlineApp:function(){return app;}};
    if(name==='../config/entry.json') return require('../idrive/config/entry.json');
    if(name==='net') return {createConnection:()=>{
      const socket=new EventEmitter();socket.setTimeout=()=>{};
      socket.write=cmd=>{const op=cmd.trim();sent.push(op);if(op==='start')Object.assign(response,{running:true,ready:true,next:'Confirm factory view closed'});if(op==='warning')Object.assign(response,{running:false,ready:false,next:''});
        if(op==='sleep-arm'){armed=true;captured=true;}if(op==='sleep-finish')armed=false;
        if(op==='recording-start'){tracking=true;report=true;}
        if(op==='recording-stop')tracking=false;
        const payload=op==='recording-report'?{report:{records:[]}}:op.startsWith('recording-')?{running:tracking,available:report}:op==='sleep-report'?{report:{kernelBootChanges:0,observedSuspendSeconds:60,alarmEvidence:{events:[{reportedTrigger:'tilt',at:1000}]},sleepEvidence:{finding:'Kernel logged deep suspend. Initiator unknown.'}}}:op.startsWith('sleep-')?{armed,available:captured}:response;
        socket.emit('data',Buffer.from(JSON.stringify(payload)+'\n'));socket.emit('end');};
      setImmediate(()=>socket.emit('connect'));return socket;
    }};
    throw Error(name);
  }
  mock.main=module;let poll;
  const p=path.join(__dirname,'../idrive/src/app.js');
  vm.runInNewContext(fs.readFileSync(p,'utf8'),{require:mock,module,Buffer,process:{argv:[],hrtime:process.hrtime},setInterval:f=>{poll=f;return 1;},clearInterval:()=>{},setTimeout});
  const flush=async()=>{for(let n=0;n<4;n++)await new Promise(r=>setImmediate(r));};
  await flush();assert.deepEqual(opened,['HOME']);assert.equal(elements.HOME_ALL.text,'Check car compatibility');
  async function press(name){elements[name].emit('action');await flush();}
  await press('HOME_ALL');assert.equal(sent.pop(),'compat-start');assert.match(elements.HOME_STATUS.text,/Unable to determine/);await press('HOME_ALL');
  assert.equal(elements.HOME_FRONT.text,'Alarm trigger monitor');
  assert.equal(elements.HOME_REAR.text,'Head-unit deep sleep monitor');
  await press('HOME_FRONT');assert.equal(elements.HOME_ALL.text,'Start alarm monitoring');
  await press('HOME_ALL');assert(armed);await press('HOME_FRONT');
  await press('HOME_REAR');assert.equal(elements.HOME_ALL.text,'Finish monitoring');
  await press('HOME_ALL');assert(!armed);assert.match(elements.HOME_STATUS.text,/Kernel logged deep suspend/);
  await press('HOME_ALL');assert.match(elements.HOME_STATUS.text,/60 s/);
  await press('HOME_FRONT');assert(exported);
  await press('HOME_REAR');assert.match(elements.HOME_STATUS.text,/replaces/);await press('HOME_FRONT');
  await press('HOME_LEFT');await press('HOME_FRONT');await press('HOME_ALL');assert.match(elements.HOME_STATUS.text,/Reported alarm trigger: tilt/);
  await press('HOME_LEFT');
  for(const [group,button,title] of [['HOME_LEFT','HOME_FRONT','CAMERA'],['HOME_LEFT','HOME_REAR','CAMERA + previews'],['HOME_MORE','HOME_REAR','UNIT']]){
    await press(group);await press(button);assert.ok(elements.HOME_STATUS.text.startsWith(title));await press('HOME_ALL');
    assert.match(elements.HOME_STATUS.text,/Saved/);await press('HOME_ALL');
  }
  await press('HOME_MORE');await press('HOME_FRONT');await press('HOME_ALL');assert.match(elements.HOME_STATUS.text,/Saved parked history/);await press('HOME_FRONT');
  await press('HOME_MORE');await press('HOME_ALL');assert.equal(sent[sent.length-1],'health');await press('HOME_ALL');
  await press('HOME_MORE');await press('HOME_LEFT');
  assert.equal(elements.HOME_ALL.text,'Start 30-minute monitor');await press('HOME_ALL');assert(tracking);
  await press('HOME_FRONT');await press('HOME_MORE');await press('HOME_LEFT');
  assert.equal(elements.HOME_ALL.text,'Stop and save report');await press('HOME_ALL');assert(!tracking);
  await press('HOME_ALL');assert(saved);await press('HOME_FRONT');assert.match(elements.HOME_STATUS.text,/Replace/);
  await press('HOME_FRONT');await press('HOME_REAR');
  await press('HOME_LEFT');await press('HOME_ALL');assert.equal(elements.HOME_ALL.text,'Start parked capture');
  elements.HOME_LEFT.emit('action');await flush();assert.match(elements.HOME_STATUS.text,/writable recording USB/);
  poll();await flush();assert.match(elements.HOME_STATUS.text,/writable recording USB/);
  for(let i=1;i<9;i++){elements.HOME_LEFT.emit('action');await flush();}
  assert.match(elements.HOME_STATUS.text,/evidence JSON/);
  for(const [button,cmd] of [['HOME_REAR','scenario'],['HOME_ALL','start'],['HOME_FRONT','confirm'],['HOME_REAR','warning'],['HOME_LEFT','status']]){
    elements[button].emit('action');await flush();assert.equal(sent[sent.length-1],cmd);
  }
  poll();await flush();assert.equal(sent[sent.length-1],'status');app.emit('shutdown');
};
