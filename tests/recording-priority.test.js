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
