'use strict';
const fs=require('fs');
const {Observer,filters}=require('./observer');
const {Sampler}=require('./resources');
const {resource}=require('./resource-schema');
const {openDrive,saveFile,prefix}=require('./drive');
const {evidence}=require('./previews');
function clock(){const t=process.hrtime();return t[0]+t[1]/1e9;}
class Diagnostics {
 constructor(options){this.phase='Select a diagnostic';this.options=options||{};}
 start(type,previews){
  if(this.job||!['UNIT','CAMERA'].includes(type))return;
  try{
   const drive=(this.options.openDrive||openDrive)();
   const j=this.job={drive,type,previews,started:clock(),date:new Date(),windows:[],counts:{},sampler:new Sampler()};
   j.base=prefix(type,j.date);
   if(type==='CAMERA'){
    let profile={};try{profile=JSON.parse(fs.readFileSync('/var/opt/id7-camera-diagnostics/profile.json','utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    j.monitors=Object.keys(filters(profile));j.observer=new Observer(profile,(k,n)=>{j.counts[k]=(j.counts[k]||0)+n;});j.observer.start();
   }
   this.phase=type==='CAMERA'?'Checking camera streams (90 seconds)':'Sampling unit resources (30 seconds)';this.sample();
  }catch(e){this.close();this.phase='Check USB, app permissions and camera profile.';}
 }
 sample(recorder){
  const j=this.job;if(!j||j.frozen)return;
  const second=Math.floor(clock()-j.started);
  const row={second};if(recorder)row.recorder=recorder;j.windows.push(row);
  if(j.observer){row.listening=Array.from(j.observer.live);row.counts=j.counts;j.counts={};}
  else if(!j.pending){row.resources=null;j.pending=j.sampler.run().then(v=>{if(resource(v))row.resources=v;}).catch(()=>{}).then(()=>{j.pending=null;});}
  if(second>=(j.observer?90:30))this.finish();
 }
 async finish(){
  const j=this.job;if(!j||j.saving)return;j.saving=true;
  this.phase='Saving to BimmerVision USB';
  try{
   if(!j.frozen){j.frozen=true;j.end=clock();
    if(j.observer){j.windows.push({second:Math.floor(j.end-j.started),listening:Array.from(j.observer.live),counts:j.counts});j.observer.close();}}
   if(j.pending)await j.pending;
   j.drive.check();
   if(!j.report){
    const images=[],r={schema:3,type:j.type,startedUtc:j.date.toISOString(),seconds:Math.floor(j.end-j.started),windows:j.windows};
    if(j.observer){r.monitors=j.monitors;r.coverage='Sample of up to three recent clips, 12 MiB and eight RTP sources per clip. Stream IDs can carry composite views. Unseen cameras have unknown status.';
     try{r.recordedStreams=await evidence(j.drive,j.date.getTime(),j.started*1e6,j.end*1e6,j.previews?images:null);}
     catch(e){r.recordedStreams=[];r.archiveUnavailable=true;}
     r.images=images.map((_,i)=>j.base+'-VIEW-'+(i+1)+'.png');
     r.previewStatus=!j.previews?'disabled':images.length?'available':'no-decodable-frame-or-decoder-unavailable';
    }
    j.images=images;j.written=0;j.report=r;
   }
   while(j.written<j.images.length){saveFile(j.drive,j.report.images[j.written],j.images[j.written]);j.written++;}
   saveFile(j.drive,j.base+'.log',Buffer.from(JSON.stringify(j.report)+'\n'));
   const r=j.report;
   const last=r.windows.filter(w=>w.resources).slice(-1)[0];
   this.result=j.type==='CAMERA' ?
     r.recordedStreams.filter(s=>s.timestampChanges>0).length+'/'+r.recordedStreams.length+' stream samples with advancing timestamps, '+r.images.length+' preview(s). Camera: '+(Array.from(new Set(r.windows.filter(w=>w.recorder&&w.recorder.camera).map(w=>w.recorder.camera.view))).join(', ')||'unavailable') :
     last ? 'CPU '+(last.resources.cpuPct==null?'unavailable':last.resources.cpuPct+'%')+'; '+last.resources.readPids+' processes sampled.' : 'Process samples unavailable.';
   this.phase='Saved '+j.type.toLowerCase()+' log to USB';this.close();
  }catch(e){this.phase='USB save failed. Check drive, then retry save.';}
  finally{j.saving=false;}
 }
 close(){const j=this.job;if(!j)return;if(j.observer)j.observer.close();j.drive.close();this.job=null;}
}
module.exports={Diagnostics};
