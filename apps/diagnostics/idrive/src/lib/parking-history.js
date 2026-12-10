'use strict';
const fs=require('fs'),path=require('path');
const {openDrive,saveFile,prefix}=require('./drive');
const isClip=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\.partial)?$/i;
function recorderHistory(root){
 const dir=path.join(root,'BimmerVision-Logs'),sessions=[];
 const result={sessions,filesOmitted:0,unreadable:0};
 try{
  if(!fs.lstatSync(dir).isDirectory())throw Error();
  const names=fs.readdirSync(dir).filter(n=>/^bv-diagnostic-[0-9]+-[a-f0-9]+\.jsonl$/.test(n)).sort().reverse();
  result.filesOmitted=Math.max(0,names.length-12);
  for(const name of names.slice(0,12)){
   let fd;
   try{
    fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const st=fs.fstatSync(fd);if(!st.isFile())throw Error();
    const block=Buffer.alloc(Math.min(st.size,256*1024)),offset=st.size-block.length;
    const n=fs.readSync(fd,block,0,block.length,offset),lines=block.toString('utf8',0,n).split('\n');
    if(offset)lines.shift();
    const events=[];let firstHealth=null,lastHealth=null;
    for(const line of lines){
     let row;try{row=JSON.parse(line);}catch(_){continue;}
     if(!row||!Number.isSafeInteger(row.at)||!row.data)continue;
     const data=row.data;
     if(row.event==='health'){
      const sample={at:row.at,written:data.metrics&&Number.isSafeInteger(data.metrics.writtenVideoPackets)?data.metrics.writtenVideoPackets:null};
      if(!firstHealth)firstHealth=sample;lastHealth=sample;
     }else if(['session-start','session-stop','state','usb-attachment','usb-recovery'].includes(row.event)){
      events.push({at:row.at,event:row.event,enabled:typeof data.recordingEnabled==='boolean'?data.recordingEnabled:null,
       active:typeof data.recordingActive==='boolean'?data.recordingActive:null,error:!!data.error});
     }
    }
    sessions.push({file:name,tailOnly:offset>0,events,firstHealth,lastHealth});
   }catch(_){result.unreadable++;}finally{if(fd!==undefined)fs.closeSync(fd);}
  }
 }catch(_){result.unavailable=true;}
 return result;
}
function history(root){
 const lib=path.join(root,'BimmerVision');
 if(!fs.lstatSync(lib).isDirectory())throw Error('Recording library unavailable');
 const files=[];
 let skipped=0;
 for(const id of fs.readdirSync(lib).filter(id=>isClip.test(id))){
  try{
   const dir=path.join(lib,id),file=path.join(dir,'manifest.json');
   if(!fs.lstatSync(dir).isDirectory())throw Error();
   const st=fs.lstatSync(file);
   if(!st.isFile()||st.size>524288)throw Error();
   files.push({id,file,mtime:st.mtimeMs});
  }catch(_){skipped++;}
 }
 const clips=[],boots=new Map();
 for(const item of files.sort((a,b)=>b.mtime-a.mtime).slice(0,100).reverse()){
  let fd;
  try{
   fd=fs.openSync(item.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   const st=fs.fstatSync(fd);if(!st.isFile()||st.size>524288)throw Error();
   const bytes=Buffer.alloc(st.size);if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length)throw Error();
   const m=JSON.parse(bytes.toString());
   const boot=/^linux-[a-f0-9-]{36}$/i.test(m.timelineId||'')?m.timelineId:null;
   if(boot&&!boots.has(boot))boots.set(boot,boots.size+1);
   const num=k=>Number.isFinite(m[k])&&m[k]>=0?m[k]:null;
   clips.push({clip:item.id,start:m.startedAt&&Number.isFinite(Date.parse(m.startedAt))?new Date(m.startedAt).toISOString():null,
    verifiedClock:!!(m.clock&&m.clock.verified),startUs:num('startMonotonicUs'),endUs:num('endMonotonicUs'),
    boot:boot?boots.get(boot):null,packets:num('packets'),complete:m.complete===true,
    stopReason:typeof m.stopReason==='string'&&/^[a-z0-9 -]{1,64}$/i.test(m.stopReason)?m.stopReason:null});
  }catch(_){skipped++;}finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 return {schema:1,createdUtc:new Date().toISOString(),recorderHistory:recorderHistory(root),clips,distinctRecordedKernelBoots:boots.size,skipped,olderFilesOmitted:Math.max(0,files.length-100),
  interpretation:'Newest 100 manifests by file modification time. Different boot numbers show different kernel boots. A shutdown stop reason describes recorder shutdown. Vehicle sleep, wake source and alarm triggers are unavailable. Compare clip times to owner observations, using verifiedClock.'};
}
function save(){
 const drive=openDrive();try{const r=history(drive.root);
 saveFile(drive,prefix('PARKED-HISTORY',new Date())+'.json',Buffer.from(JSON.stringify(r)+'\n'));
 return 'Saved parked history to USB. '+r.clips.length+' clips across '+r.distinctRecordedKernelBoots+' identified kernel boot(s).';
 }finally{drive.close();}
}
module.exports={history,save};
