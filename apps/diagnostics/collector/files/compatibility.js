'use strict';
const fs=require('fs'),os=require('os'),o=require('./observe'),usb=require('./usb'),video=require('./previews');
function platform(){
 const folder7=fs.existsSync('/usr/lib/oap-mainapp'),folder8=fs.existsSync('/usr/lib/oap-mainapp21');
 let idrive=folder7!==folder8?(folder7?'ID7':'ID8'):null;
 if(!idrive){
  const found=new Set();
  try{for(const id of fs.readdirSync('/proc').filter(v=>/^\d+$/.test(v))){
   try{const name=fs.readFileSync('/proc/'+id+'/comm','utf8').trim();if(name==='HmiMain3D')found.add('ID7');if(name==='Hmi8')found.add('ID8');}catch(_){}
  }}catch(_){}
  if(found.size===1)idrive=Array.from(found)[0];
 }
 let firmware=null;try{const line=fs.readFileSync('/etc/os-release-id-dlt','utf8').split('\n')[0];if(/^[a-z0-9_. -]{1,120}$/i.test(line))firmware=line;}catch(_){}
 return {idrive,firmware,os:os.platform(),architecture:os.arch()};
}
function assess(r){
 const p=r.platform;
 if((p.idrive&&p.idrive!=='ID7')||p.os!=='linux'||p.architecture!=='x64')return {verdict:'Not compatible',reason:'This BimmerVision release requires iDrive 7 on Linux x86-64.'};
 if(p.idrive==='ID7'&&r.apps.bimmervision&&r.recorderVersion&&r.end.fresh&&r.end.usbReady&&r.videoWrites>0&&r.streams.some(s=>s.timestampChanges>0&&s.frameEndMarkers>0))
  return {verdict:'Compatible',reason:'BimmerVision wrote live camera frames to the recording USB during this check.'};
 return {verdict:'Unable to determine',reason:!p.idrive?'iDrive generation could not be identified.':!r.apps.bimmervision||!r.recorderVersion?'Install the BimmerVision app and recorder, then repeat.':!r.end.usbReady?'Connect the selected writable recording USB, then repeat.':!r.end.enabled?'Enable recording while parked and repeat.':'Live camera recording could not be verified. Check stream evidence and recorder status.'};
}
async function run(){
 const start=Date.now(),from=o.clockUs(),app=o.app('bimmervision'),first=o.status(app.uid),hardware=o.hardware();
 const r={schema:1,startedUtc:new Date(start).toISOString(),platform:platform(),hardware,apps:{},recorderVersion:o.recorderVersion(),streams:[],videoWrites:null};
 for(const name of ['bimmervision','bimmervision-diagnostics','oap_drive_recorder'])r.apps[name]=o.app(name).version||null;
 const mon=o.observe(()=>{});
 try{
  const settings=o.viewSettings();
  await new Promise(ok=>setTimeout(ok,5500));
  const to=o.clockUs(),cam=mon.read(to),end=o.status(app.uid);
  r.cameraState=cam?cam.hex:null;r.viewSettings=await settings;
  r.end={fresh:end.fresh,enabled:end.enabled,usbReady:end.usbReady,active:!!end.clipId,error:end.error};
  if(first.fresh&&end.fresh&&first.clipId&&first.clipId===end.clipId){
   const a=first.metrics.writtenVideoPackets,b=end.metrics.writtenVideoPackets;
   if(Number.isFinite(a)&&Number.isFinite(b)&&b>=a)r.videoWrites=b-a;
  }
  const drives=await usb.discover({remount:false});r.writableUsbCount=drives.length;
  if(drives.length===1){
   const drive=drives[0],guard=usb.verify(drive.mount);
   try{r.streams=await video.evidence({root:drive.mount,check:()=>guard.check()},start,from,to,null);}catch(_){r.archiveUnavailable=true;}
  }
  return Object.assign(r,assess(r));
 }finally{mon.close();}
}
module.exports={assess,run};
