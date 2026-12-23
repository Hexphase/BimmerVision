'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os');
const {Recorder}=require('../recorder/files/recorder');
const {RecordingHealth}=require('../idrive/src/recording-health');
const {summary}=require('../idrive/src/home-widget');

function fixture(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-health-'));
 let us=10000000,seq=0;
 const r=new Recorder({root,guard:{check:async()=>{}},nowUs:()=>us});
 t.after(async()=>{await r.stop('end');fs.rmSync(root,{recursive:true,force:true});});
 async function packet(sec,type,timestamp=sec*90000,body=sec){
  us=10000000+sec*1000000;
  const b=Buffer.alloc(15);b[0]=128;b[1]=224;b.writeUInt16BE(++seq,2);
  b.writeUInt32BE(timestamp,4);b.writeUInt32BE(1,8);b[12]=type;b[13]=body;b[14]=0x81;
  r.packet(b,us);r.kick(true);while(r.running)await r.running;
  assert.equal(r.error,null);
 }
 return {root,r,packet,now:()=>us,async start(){
  await packet(0,103);await packet(0,104);await packet(0,101);
 },async end(){
  await r.stop('end');assert.equal(r.error,null);
  return JSON.parse(fs.readFileSync(path.join(root,fs.readdirSync(root)[0],'manifest.json')));
 }};
}
test('continuous writes without pictures never present healthy video in iDrive',async t=>{
 const f=fixture(t),alerts=new RecordingHealth(),seen=[];
 for(let i=0;i<=25;i++){
  await f.packet(i,9);
  const s={...f.r.status(),recordingEnabled:true,heartbeatMonotonicUs:f.now(),drive:{}};
  const a=alerts.update(s,{continuous:true},f.now()/1000);
  if(a)seen.push(a.kind);
  assert.notEqual(summary(s,f.now()/1000).status,'Recording');
  assert.notEqual(s.state,'Recording');
  if(i===18)assert.equal(s.videoHealth.missingIntra,true);
 }
 assert.deepEqual(seen,['interrupted']);
 assert.equal((await f.end()).quality.integrity,'no-frames');
});
test('saved segment counts complete frames, recovery points and exact gap bounds',async t=>{
 const f=fixture(t);await f.start();await f.packet(1,65);await f.packet(6,101);
 const h=f.r.status().videoHealth;
 assert.equal(h.recordedFrames,3);assert.equal(h.lastFrameUs,16000000);
 assert.equal(h.incomingFrames,3);assert.equal(h.syncPendingMs,null);
 const m=await f.end();
 assert.equal(m.quality.integrity,'sampled');
 assert.equal(m.quality.recoveryFrames,2);
 assert.equal(m.quality.gapUs,5000000);
 assert.deepEqual(m.quality.gaps,[{fromUs:11000000,toUs:16000000}]);
});
test('stalled RTP time and repeated compressed frames are separate warnings',async t=>{
 const f=fixture(t);await f.start();
 for(let i=1;i<=7;i++)await f.packet(i,65,1,42);
 const h=f.r.status().videoHealth;
 assert.ok(h.stalledTimestamp);assert.ok(h.repeatedPicture);
 await f.packet(8,65,2,43);
 assert.equal(f.r.status().videoHealth.stalledTimestamp,false);
 assert.equal(f.r.status().videoHealth.repeatedPicture,false);
});
test('a blocked flush is visible while still in flight',async t=>{
 const f=fixture(t);await f.start();
 const io=require('../recorder/files/io');let release;
 const mock=t.mock.method(io,'fsync',()=>new Promise(resolve=>{release=resolve;}));
 const sync=f.r.sync(f.r.current.fd);
 t.mock.method(f.r,'nowUs',()=>f.now()+5200000);
 try{assert.equal(f.r.status().videoHealth.syncPendingMs,5200);}
 finally{release();await sync;mock.mock.restore();}
});
test('drive summaries preserve unavailable history and aggregate verified clips',()=>{
 const {driveQuality}=require('../recorder/files/capture-health');
 assert.equal(driveQuality([{}]),null);
 assert.equal(driveQuality([{quality:{recordedFrames:0,recoveryFrames:0}}]),null);
 const row={quality:{recordedFrames:12,recoveryFrames:2,gapUs:3000000,integrity:'sampled',gapCount:1}};
 const q=driveQuality([row,{},row]);
 assert.equal(q.checked,2);assert.equal(q.gapSeconds,6);assert.equal(q.unknown,1);
});

function scenario(){
 const {Supervisor}=require('../recorder/files/video-supervisor');
 const supervisor=new Supervisor(),m={queuedBytes:0,queueLimit:64000000,applicationDroppedPackets:0};
 const v={startedUs:0},camera={hex:'323207',activation:{phase:'confirmed'}};
 const read=sec=>supervisor.sample(sec*1000000,v,m,camera,true,{value:60,unit:'km/h',valid:true,atUs:sec*1000000});
 read(0);
 return {supervisor,m,v,camera,read};
}
test('watchdog isolates reception after five seconds and waits for sustained frames to restore',()=>{
 const {read,v,supervisor}=scenario();
 assert.equal(read(3).issue,'no-input');assert.equal(read(4).restart,false);
 assert.equal(read(5).restart,true);assert.equal(read(6).restart,false);
 for(let i=7;i<=10;i++){
  v.incomingUs=v.lastFrameUs=i*1000000;
  assert.equal(read(i).healthy,i===10);
 }
 assert.equal(supervisor.restarts,1);
});
test('an exited receiver invalidates recent frames and counts its recovery separately',()=>{
 const {supervisor,v,camera,m}=scenario();
 v.lastFrameUs=v.incomingUs=1000000;
 supervisor.exited(1100000);
 const lost=supervisor.sample(1200000,v,m,camera,false);
 assert.equal(lost.healthy,false);assert.equal(lost.exits,1);assert.equal(lost.retryMs,900);
 assert.equal(supervisor.sample(2200000,v,m,camera,true).healthy,false);
 for(let i=3;i<=6;i++){
  v.incomingUs=v.lastFrameUs=i*1000000;
  assert.equal(supervisor.sample(i*1000000,v,m,camera,true).healthy,i===6);
 }
});
test('receiver retries back off and never run on OFF, parking, crash, missing reads or another app',()=>{
 const {read,camera}=scenario();
 assert.equal(read(5).restart,true);assert.equal(read(12).restart,false);
 assert.equal(read(15).restart,true);assert.equal(read(25).restart,false);
 for(const hex of [null,'010001','333207','343207','000000','323201']){
  camera.hex=hex;assert.equal(read(40).restart,false);
 }
 camera.hex='010001';read(42);assert.equal(read(54).issue,'limited-coverage');
 camera.hex='323207';camera.activation.phase='yielding';
 assert.equal(read(60).restart,false);
});
test('storage faults and a live input stream never trigger receiver restarts',()=>{
 const {read,v,m}=scenario();
 v.incomingUs=6000000;assert.equal(read(6).restart,false);
 v.syncPendingMs=4100;assert.equal(read(10).issue,'usb-stalled');
 assert.equal(read(12).restart,false);
 v.syncPendingMs=null;m.queuedBytes=50000000;
 assert.equal(read(20).throttle,true);assert.equal(read(21).restart,false);
});
test('native mode and frame health independently gate coverage and recording',()=>{
 const {read,v,camera}=scenario();
 v.lastFrameUs=v.incomingUs=4000000;camera.hex='323201';
 assert.equal(read(4).coverage,'limited');
 v.lastFrameUs=v.incomingUs=16000000;assert.equal(read(16).issue,'limited-coverage');
 camera.hex='343207';assert.equal(read(17).coverage,'other');
 assert.equal(read(18).restart,false);
});

test('camera fault fields reject partial, unset or unrecognised data',()=>{
 const {decode}=require('../recorder/files/camera-degradation');
 assert.deepEqual(decode('ok 00\nok 01\nok 03\n'),{top:0,side:1,recorderRaw:3});
 assert.equal(decode('ok 01\nok 00\n'),null);
 assert.deepEqual(decode('ok ff\nok 09\nok ff\n'),{top:null,side:null,recorderRaw:null});
 assert.equal(decode('error service not there\nok 01\nok 01\n'),null);
});
test('capture pressure restricts transfers before ordinary budgets',()=>{
 const Budget=require('../recorder/files/recording-read-budget').RecordingReadBudget;
 const budget=new Budget();
 assert.ok(budget.currentLimit({activeId:'test',capturePressure:true},123)>0);
 assert.ok(budget.currentLimit({activeId:'test',capturePressure:true},123)<1048576);
});

test('Recording Health has its own native screen and suppresses false REC',async()=>{
 const {UI}=require('../idrive/src/native-ui');
 const data=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json');
 const xml=fs.readFileSync(path.join(__dirname,'../idrive/rhmiData/uiDescriptions/ID7/application.xml'),'utf8');
 const labels={},states=[];
 const desk={recordingEnabled:true,state:'Recording',activeId:'test',drive:{},heartbeatMonotonicUs:12000000,
  videoHealth:{lastFrameUs:null,incomingFps:0,savedFps:0},supervision:{issue:'no-input',healthy:false,coverage:'mosaic'},
  metrics:{lastVideoWriteMonotonicUs:12000000,queuedBytes:5,queueLimit:10}};
 const ui=new UI({recording:{read:()=>desk,intent:()=>({continuous:true})},monotonicMs:()=>12000,
  rhmi:{getByName:name=>({setValue:async(r,col,v)=>{labels[name]=v;}}),openState:async s=>states.push(s)}});
 ui.visible=true;await ui.render();
 assert.doesNotMatch(labels.HOME_TITLE,/REC/);
 assert.equal(labels.HOME_HEALTH,'Recording Health');
 await ui.press('HOME_HEALTH');
 assert.equal(states[0],'RECORDING_HEALTH');
 assert.match(labels.HEALTH_VIDEO,/frames/i);assert.match(labels.HEALTH_USB,/50%/);
 assert.equal(data.containers[1100].name,'RECORDING_HEALTH');
 for(const id of Object.keys(data.containers[1100].components))assert.ok(xml.includes('<component id="'+id+'"'));
 await ui.back();assert.equal(ui.page,'home');
});
test('widget and notifications hold restoration through an input outage and cooldown',()=>{
 const a=new RecordingHealth(),s={activeId:'clip',state:'Recording',drive:{},recordingEnabled:true,videoHealth:{lastFrameUs:null},
  metrics:{},supervision:{issue:'no-input',healthy:false}};
 function tick(ms){
  s.heartbeatMonotonicUs=s.metrics.lastVideoWriteMonotonicUs=ms*1000;
  return a.update(s,{continuous:true},ms);
 }
 tick(1);assert.equal(tick(21000).kind,'interrupted');
 s.videoHealth.lastFrameUs=22000000;s.supervision={healthy:false,recovering:true};
 assert.equal(tick(22000),null);
 assert.notEqual(summary(s,22000).status,'Recording');
 s.supervision={healthy:true,coverage:'mosaic'};
 for(const ms of [23000,24000,25000]){s.videoHealth.lastFrameUs=ms*1000;assert.equal(tick(ms),null);}
 s.videoHealth.lastFrameUs=26000000;assert.equal(tick(26000).kind,'restored');
 assert.equal(summary(s,26000).status,'Recording');
});

test('incident snapshots retain one minute before and 30 seconds after a fault with allowlisted data',()=>{
 const {Incidents}=require('../recorder/files/video-incidents');
 const ring=new Incidents(),rows=[];
 const sink={log:(event,data)=>{rows.push({event,data});return true;}};
 for(let i=0;i<=110;i++){
  const status={heartbeatMonotonicUs:i*1000000,recordingEnabled:true,videoHealth:{incomingFps:30,savedFps:30,private:'sensitive'},
   cameraWatchdog:{hex:'323207',events:[{seq:i,kind:'observed',hex:'323207',atUs:i*1000000,private:'sensitive'}]},
   supervision:{healthy:i!==70,issue:i===70?'usb-stalled':null},metrics:{applicationDroppedPackets:0,private:'sensitive'},
   helpers:{receiver:true},transfer:{url:'sensitive',viewerTraffic:{bytesPerSecond:1024}},backup:{state:'Uploading',token:'sensitive'}};
  ring.sample(status,i*1000,sink,{cpuPercent:60,ignored:'sensitive'});
 }
 const points=rows.filter(x=>x.event==='incident-sample').map(x=>x.data);
 assert.equal(points.length,91);assert.equal(points[0].atMs,10000);assert.equal(points.at(-1).atMs,100000);
 assert.equal(points[60].issue,'usb-stalled');assert.equal(points[60].cpuPercent,60);
 assert.equal(points[60].receiver,true);assert.equal(points[60].downloadBps,1024);
 assert.equal(points[60].events[0].kind,'observed');
 assert.doesNotMatch(JSON.stringify(rows),/sensitive/);
 assert.equal(rows.filter(x=>x.event==='incident-start').length,1);
 assert.ok(ring.history.length<=61);
});
test('an outage while yielding to another camera view still records a diagnostic window',()=>{
 const ring=new (require('../recorder/files/video-incidents').Incidents)(),events=[];
 const sink={log:(kind,data)=>{if(kind==='incident-start')events.push(data.reason);}};
 for(let i=1;i<=6;i++)ring.sample({heartbeatMonotonicUs:i*1000000,videoHealth:{lastFrameUs:1000000},
  supervision:{coverage:'other',healthy:i<4}},i*1000,sink,{});
 assert.deepEqual(events,['frame-outage']);
});
test('ordinary health records include video, wake timing and recovery metrics without arbitrary data',()=>{
 const {DiagnosticSession}=require('../recorder/files/diagnostic-session');
 const s=new DiagnosticSession({enabled:true});let health;
 s.logger={log:(kind,o)=>{if(kind==='health')health=o;return false;}};
 s.observe({recordingEnabled:true,videoHealth:{savedFps:29,flushedFrameUs:130,lastIntraUs:119,detail:'secret-data'},
  supervision:{healthy:true,coverage:'mosaic',restarts:2,timing:{wake:true,savedMs:3000,private:'secret-data'}}});
 assert.equal(health.video.savedFps,29);assert.equal(health.video.flushedFrameUs,130);
 assert.equal(health.video.restarts,2);assert.equal(health.video.timing.savedMs,3000);
 assert.equal(health.video.timing.wake,true);assert.doesNotMatch(JSON.stringify(health),/secret-data/);
});
test('historic slow flush ages out of current CPU versus storage attribution',()=>{
 const {DiagnosticSession}=require('../recorder/files/diagnostic-session');
 let ms=10000;
 const s=new DiagnosticSession({enabled:true,nowMs:()=>ms});
 s.logger={log:()=>false};
 const d={recordingEnabled:true,metrics:{maxSyncUs:3000000,queueLimit:1000,queuedBytes:0},videoHealth:{
  syncMs:3000,lastSyncUs:10000000},heartbeatMonotonicUs:10000000};
 s.observe(d);assert.equal(s.lastAnalysis.writePressure,true);
 ms+=15000;d.heartbeatMonotonicUs=ms*1000;
 s.observe(d);assert.equal(s.lastAnalysis.writePressure,false);
});

test('sustained loss of one simultaneous source is detected without counting a single mosaic as four cameras',()=>{
 const {Progress,segment}=require('../recorder/files/capture-health');
 const p=new Progress(0),c={manifest:{quality:segment()},coverage:'mosaic'};
 const frame=(id,t)=>p.recorded(c,{atUs:t,rtpTimestamp:t,signature:t,ssrc:id});
 for(let i=0;i<36;i++){frame(1,i*500000);if(i>=8&&i<21)frame(2,i*500000);
  const h=p.snapshot(i*500000,0);
  if(i===7)assert.equal(h.missingSources,0);
 }
 assert.equal(p.snapshot(17500000,0).missingSources,1);
 c.coverage='limited';frame(1,18000000);
 assert.equal(p.snapshot(18000000,0).missingSources,0);
});
test('post-write corruption flags a clip while retaining the recording',async t=>{
 const f=fixture(t);await f.start();await f.packet(1,65);
 const c=f.r.current;
 const fd=fs.openSync(path.join(c.dir,'capture.bvr'),'r+');
 try{fs.writeSync(fd,Buffer.from([255]),0,1,c.lastVideoPacket+24);}
 finally{fs.closeSync(fd);}
 assert.equal((await f.end()).quality.integrity,'damaged');
});
test('the Recording Health screen links to the selected drive quality history',()=>{
 const d=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json').containers;
 assert.ok(Object.values(d[1100].components).some(x=>x.name==='HEALTH_HISTORY'));
 assert.equal(d[400].properties.ParentState.value,1100);
});

test('a growing queue during a slow sync yields optional work before the stall alarm',()=>{
 const {read,v,m}=scenario();
 m.queuedBytes=3*1024*1024;
 v.incomingUs=1980000;v.lastFrameUs=800000;v.syncPendingMs=1100;
 const early=read(2);
 assert.equal(early.throttle,true);
 assert.equal(early.issue,null);
 assert.equal(early.healthy,true);
 assert.equal(early.restart,false);
 v.syncPendingMs=3100;v.incomingUs=3980000;
 assert.equal(read(4).issue,'usb-stalled');
 v.syncPendingMs=null;m.queuedBytes=1000;
 v.incomingUs=v.lastFrameUs=5000000;
 assert.equal(read(5).throttle,false);
});
