'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
for(const root of ['..','../apps/idrive8']){
 const {BackupService}=require(root+'/recorder/files/backup-service');
 const {RecordingPolicy}=require(root+'/recorder/files/backup-recording-policy');
 async function service(t){
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-priority-'));
  const b=await new BackupService({directory:dir,context:()=>({}),network:{close(){},snapshot:async()=>({eligible:true})}}).init();
  t.after(async()=>{await b.close();fs.rmSync(dir,{recursive:true,force:true});});
  const d=b.worker.data;
  d.account={generation:'test-account'};
  Object.assign(d.settings,{backupMethod:'idriveWifi',autoUpload:true,pauseRecording:true});
  d.queue=[{manual:true,done:false,excluded:false}];
  return b;
 }
 test(root+' recording blocks car Wi-Fi work without removing manual jobs or disabling mobile backup',async t=>{
  const b=await service(t);
  const context=b.context();
  assert.equal(context.uploadPermitted(),true);
  b.setRecordingEnabled(true);
  assert.equal(b.status().wifiBlockedByRecording,true);
  assert.equal(b.status().pauseRecording,false);
  assert.equal(b.transport.requestPermitted(),false);
  assert.equal(b.transport.uploadPermitted(),false);
  assert.equal(context.uploadPermitted(),false);
  assert.equal(b.hasWork(),false);
  assert.equal(b.uploadAllowed(),true,'separate phone permission remains available');
  await b.tick();assert.equal(b.wifiProbeCount,0);
  b.worker.data.settings.autoUpload=false;
  assert.equal(b.hasWork(),false);
  b.setRecordingEnabled(false);
  assert.equal(b.hasWork(),true);
  assert.equal(b.worker.data.queue[0].done,false);
  assert.equal(b.transport.requestPermitted(),true);
  assert.equal(b.status().wifiBlockedByRecording,false);
  if(root!=='..')return; // The beta has only the car Wi-Fi method.
  b.worker.data.settings.backupMethod='mobile';
  b.setRecordingEnabled(true);
  assert.equal(b.status().wifiBlockedByRecording,true);
  assert.match(b.status().state,/mobile/i);
  await assert.rejects(b.command({id:'wifi-switch',action:'method',backupMethod:'idriveWifi'},()=>{}),{statusCode:409});
  assert.equal(b.worker.data.settings.backupMethod,'mobile');
 });
 test(root+' enabling recording cancels Wi-Fi in flight and fences late network completions',async t=>{
  const b=await service(t);
  let resolve;
  b.network.snapshot=()=>new Promise(r=>{resolve=r;});
  const pending=b.tick();
  const generation=b.worker.cancelGeneration;
  b.setRecordingEnabled(true);b.setRecordingEnabled(true);
  resolve({eligible:true});await pending;
  assert.equal(b.worker.cancelGeneration,generation+1);
  assert.equal(b.worker.lastContext==null,true);
  assert.equal(b.status().wifi.eligible,false);
  assert.equal(b.status().diagnosticPhase,'off');
  await assert.rejects(b.command({id:'wifi-start',action:'setup'},()=>{}),{statusCode:409});
  assert.equal(b.worker.data.settings.autoUpload,true);
 });
 test(root+' an old Wi-Fi pause preference cannot interrupt recording',()=>{
  const result=new RecordingPolicy().evaluate({intent:{continuous:true},backup:{
   configured:true,backupMethod:'idriveWifi',pending:true,autoUpload:true,pauseRecording:true,
   stationaryPermitted:true,wifi:{eligible:true},state:'Preparing'}});
  assert.equal(result.temporaryPause,false);assert.equal(result.effectiveContinuous,true);
 });
}
for(const root of ['..','../apps/idrive8']){
 const {RecordingHealth}=require(root+'/idrive/src/recording-health');
 const {Recorder}=require(root+'/recorder/files/recorder');
 const intent={continuous:true};
 function sample(ms,queue,extra={}){
  return Object.assign({heartbeatMonotonicUs:ms*1000,recordingEnabled:true,state:'Recording',drive:{},activeId:'test',
   metrics:{lastVideoWriteMonotonicUs:ms*1000,applicationDroppedPackets:0,queueLimit:64*1048576,queuedBytes:queue*1048576,usbGrace:true}},extra);
 }
 test(root+' brief startup and later buffering do not chime, real drops still do',()=>{
  const h=new RecordingHealth();
  const initial=sample(1000,0);h.update(initial,intent,1000);
  for(const t of [5000,9000,14000,21500,29900]){
   assert.equal(h.update(sample(t,34),intent,t),null);
  }
  const flushed=sample(31000,0);flushed.metrics.usbGrace=false;
  assert.equal(h.update(flushed,intent,31000),null);
  for(const t of [60000,65000,68000])assert.equal(h.update(sample(t,37),intent,t),null);
  const loss=sample(69000,37);loss.metrics.applicationDroppedPackets=1;
  assert.equal(h.update(loss,intent,69000).kind,'degraded');
 });
 test(root+' reserve alert grace ends on sustained pressure, near-full queue or a stopped writer',async t=>{
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-grace-'));
  let now=1000000;
  const r=new Recorder({root:dir,guard:{check:async()=>{}},nowUs:()=>now});
  t.after(async()=>{r.queuedBytes=0;await r.stop();fs.rmSync(dir,{recursive:true,force:true});});
  r.packet(Buffer.from([128,224,0,1,0,0,0,1,0,0,0,1,101,128]),now);
  while(r.running)await r.running;
  function observe(ms,mib,stopped=0){
   now=ms*1000;r.lastVideoWriteUs=now-stopped*1000;r.queuedBytes=mib*1048576;
   return r.status();
  }
  assert.equal(observe(3000,35).storageWarning,'');
  assert.equal(observe(27000,35).metrics.usbGrace,true);
  assert.match(observe(32000,35).storageWarning,/falling behind/i);
  observe(33000,0);
  assert.equal(observe(60000,34).metrics.usbGrace,true);
  assert.equal(observe(69900,34).metrics.usbGrace,true);
  assert.equal(observe(70000,34).metrics.usbGrace,false);
  observe(80000,0);
  assert.equal(observe(81000,50).metrics.usbGrace,false);
  assert.equal(observe(91000,22,10500).metrics.usbGrace,false);
 });
}
test('a recovering write stall stays visible as buffering without announcing an outage or restoration',()=>{
 const {RecordingHealth}=require('../idrive/src/recording-health');
 const display=require('../idrive/src/health-display');
 const h=new RecordingHealth();
 function tick(ms,age,issue,grace){
  const s={state:age?'USB writes stalled':'Recording',activeId:'a',drive:{},heartbeatMonotonicUs:ms*1000,
   videoHealth:{incomingUs:ms*1000,lastFrameUs:(ms-age)*1000,syncPendingMs:age},
   supervision:{issue,healthy:!age},metrics:{lastVideoWriteMonotonicUs:(ms-age)*1000,usbGrace:grace}};
  if(grace&&age)assert.match(display.view(s,ms).label,/buffering/i);
  return h.update(s,{continuous:true},ms);
 }
 assert.equal(tick(40000,0,null,false),null);
 assert.equal(tick(43500,3500,'write-lag',true),null);
 assert.equal(tick(49000,9000,'usb-stalled',true),null);
 assert.equal(tick(50000,0,null,false),null);
 assert.equal(tick(54000,0,null,false),null);
 assert.equal(tick(61000,4000,'usb-stalled',true),null);
 assert.equal(tick(68000,11000,'usb-stalled',false).kind,'interrupted');
});

function recordingSample(ms,percent){
 const us=ms*1000;
 const videoHealth={startedUs:0,lastFrameUs:us,incomingUs:us,queueGrowthBps:1000000};
 const metrics={lastVideoWriteMonotonicUs:us,queueLimit:64000000,queuedBytes:percent*640000,usbGrace:false,applicationDroppedPackets:0};
 const {Supervisor}=require('../recorder/files/video-supervisor');
 const supervision=new Supervisor().sample(us,videoHealth,metrics,{hex:'323207'},true);
 return {activeId:'clip',state:'Recording',drive:{},recordingEnabled:true,heartbeatMonotonicUs:us,
  videoHealth,metrics,supervision,storageWarning:percent>=50?'Recording writes are falling behind.':''};
}
test('iDrive 7 keeps moderate queue growth in diagnostics while saving and throttling transfers',()=>{
 const {RecordingHealth}=require('../idrive/src/recording-health');
 const {summary}=require('../idrive/src/home-widget');
 const {details}=require('../idrive/src/health-display');
 const health=new RecordingHealth();
 for(const [ms,percent] of [[40000,25],[41000,50],[44000,65],[55000,74]]){
  const s=recordingSample(ms,percent);
  assert.equal(s.supervision.throttle,true);
  assert.equal(health.update(s,{continuous:true},ms),null);
  assert.equal(summary(s,ms).status,'Recording');
  assert.equal(summary(s,ms).detail,undefined);
  const lines=details(s,ms);
  assert.match(lines.HEALTH_VIDEO,/Recording/);
  assert.ok(lines.HEALTH_USB.includes(percent+'%'));
 }
});
test('iDrive 7 only chimes for sustained near-full buffering and still announces actual loss',()=>{
 const {RecordingHealth}=require('../idrive/src/recording-health');
 const health=new RecordingHealth();
 function tick(ms,percent,drops=0){
  const s=recordingSample(ms,percent);
  s.metrics.applicationDroppedPackets=drops;
  return health.update(s,{continuous:true},ms);
 }
 assert.equal(tick(40000,82),null);
 assert.equal(tick(41000,30),null);
 assert.equal(tick(42000,75),null);
 assert.equal(tick(43999,79),null);
 const risk=tick(44000,80);
 assert.equal(risk.kind,'degraded');
 assert.match(risk.message,/buffer nearly full/i);
 assert.doesNotMatch(risk.message,/USB|pressure/i);
 assert.equal(tick(44500,82),null);
 const loss=tick(45000,90,1);
 assert.equal(loss.kind,'degraded');
 assert.match(loss.message,/dropped/i);
 assert.doesNotMatch(loss.message,/USB|pressure/i);
 assert.equal(tick(46000,0,1),null);
});
test('iDrive 7 cancels a failed buffer alert after recovery and resets the timer on sleep',()=>{
 const {RecordingHealth}=require('../idrive/src/recording-health');
 const health=new RecordingHealth();
 const tick=(ms,percent,extra)=>health.update(Object.assign(recordingSample(ms,percent),extra),{continuous:true},ms);
 assert.equal(tick(40000,80),null);
 assert.equal(tick(40500,0,{recordingPausedForSleep:true}),null);
 assert.equal(tick(60000,80),null);
 assert.equal(tick(62000,80).kind,'degraded');
 health.deliveryFailed('degraded',62000);
 assert.equal(tick(63000,80),null);
 assert.equal(tick(64000,0),null);
 assert.equal(tick(72000,50),null);
 assert.equal(tick(74000,80),null);
 assert.equal(tick(76000,80).kind,'degraded');
 assert.equal(tick(77000,0),null);
 assert.equal(tick(78000,80),null);
 assert.equal(tick(80000,80),null);
});
