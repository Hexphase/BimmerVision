'use strict';
const fs=require('fs'), obs=require('./observe');
const file='/var/opt/bimmervision-diagnostics-collector/recording-session.jsonl';
const limit=3500000;
const modes=['inactive','waiting','stale','reconnecting','parking','parking-moving','mosaic','idle','other'];
const kinds=modes.concat(['still-parking','release-confirmed','mosaic-confirmed','other-view','limit-speed','limit-distance','reader-refresh','mosaic-command','observed','requested','released','unavailable','yielding','transport-error','service-unavailable','subscribing',
  'activation-unconfirmed','read-timeout','release-skipped','camera-sleep','camera-wake','camera-off','camera-gap','parking-recheck','profile-verified','profile-save-failed']);
const number=n=>Number.isSafeInteger(n)&&n>=0?n:null;
const hex=h=>typeof h==='string'&&/^[a-f0-9]{6}$/.test(h)?h:null;

// Only export known fields. The full recorder status contains pairing and location data.
function activation(a){
  if(!a)return null;
  const phase=['inactive','closing','unavailable','pending','confirmed','retry','waiting','yielding'];
  const failures=['service-unavailable','transport-error','activation-unconfirmed','read-timeout'];
  return {phase:phase.includes(a.phase)?a.phase:null,verifiedProfile:a.verifiedProfile==='323207'?a.verifiedProfile:null,
    lastFailure:failures.includes(a.lastFailure)?a.lastFailure:null,attempts:number(a.attempts),
    confirmations:number(a.confirmations),unconfirmed:number(a.unconfirmed),transportErrors:number(a.transportErrors),
    serviceUnavailable:number(a.serviceUnavailable),stillOff:number(a.stillOff),gaps:number(a.gaps),viewLosses:number(a.viewLosses),
    readTimeouts:number(a.readTimeouts),preemptions:number(a.preemptions),wakes:number(a.wakes)};
}
function camera(w){
  if(!w||!modes.includes(w.mode))return null;
  const events=Array.isArray(w.events)?w.events.slice(-16).filter(e=>e&&kinds.includes(e.kind)&&
    number(e.atUs)!=null&&number(e.seq)!=null).map(e=>({atUs:e.atUs,seq:e.seq,kind:e.kind,hex:hex(e.hex)})):[];
  return {forwardMeters:number(w.forwardMeters),limit:['speed','distance'].includes(w.limit)?w.limit:null,
    parkingUiActive:typeof w.parkingUiActive==='boolean'?w.parkingUiActive:null,
    parkingChecks:number(w.parkingChecks),activation:activation(w.activation),
    polls:number(w.polls),notifications:number(w.notifications),requests:number(w.requests),mode:w.mode,sinceUs:number(w.sinceUs),ageMs:number(w.ageMs),source:['notification','poll'].includes(w.source)?w.source:null,
    hex:hex(w.hex),speedKmh:number(w.speedKmh),restarts:number(w.restarts),events};
}

// Aggregate only the installed BimmerVision app UID, never process names or command lines.
function appUsage(uid){
  if(!uid)return null;
  let processes=0,rssKiB=0,ticks=0;
  try{
    for(const pid of fs.readdirSync('/proc').filter(p=>/^\d+$/.test(p))){
      try{
        const root='/proc/'+pid;
        if(fs.statSync(root).uid!==uid)continue;
        const status=fs.readFileSync(root+'/status','utf8'),stat=fs.readFileSync(root+'/stat','utf8');
        if(Number((/^Uid:\s+(\d+)/m.exec(status)||[])[1])!==uid)continue;
        const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
        ticks+=Number(fields[11])+Number(fields[12]);
        rssKiB+=Number((/^VmRSS:\s+(\d+)/m.exec(status)||[])[1]||0);
        processes++;
      }catch(_){}
    }
    return {processes,rssKiB,ticks};
  }catch(_){return null;}
}

class Monitor {
  constructor(path=file,source=obs,usage=appUsage){
    this.path=path;this.source=source;this.usage=usage;
    this.running=false;this.available=fs.existsSync(path);
  }
  write(row,first){
    const data=JSON.stringify(row)+'\n';
    if(this.bytes+Buffer.byteLength(data)>limit)return false;
    const f=fs.constants;
    const fd=fs.openSync(this.path,f.O_WRONLY|f.O_NOFOLLOW|f.O_CREAT|(first?f.O_TRUNC:f.O_APPEND),384);
    try{
      fs.writeFileSync(fd,data);
      if(row.type!=='sample'||this.samples%15===0)fs.fsyncSync(fd);
    }finally{fs.closeSync(fd);}
    this.bytes+=Buffer.byteLength(data);return true;
  }
  start(replace){
    if(this.running||(this.available&&!replace))return this.status();
    const app=this.source.app('bimmervision');
    if(!app.uid)return {message:'Install BimmerVision before monitoring.'};
    this.uid=app.uid;this.startUs=this.source.clockUs();this.samples=0;this.bytes=0;
    this.lastSeq=0;this.flagged=0;this.mode=null;this.message='';
    this.write({type:'start',schema:1,startedUtc:new Date().toISOString(),startUs:this.startUs,
      appVersion:app.version,recorderVersion:this.source.recorderVersion()},true);
    this.running=true;this.available=true;
    this.timer=setInterval(()=>this.sample(),1000);
    this.sample();return this.status();
  }
  sample(){
    if(!this.running)return;
    try{
      const atUs=this.source.clockUs(), ms=Math.round((atUs-this.startUs)/1000);
      if(ms>=1800000||this.samples>=1800)return this.finish('time limit');
      const recorder=this.source.status(this.uid,true),watch=recorder.watch;
      if(watch){
        const last=watch.events[watch.events.length-1];
        if(last&&last.seq<=this.lastSeq&&last.atUs>this.lastEventUs)this.lastSeq=0;
        watch.events=watch.events.filter(e=>e.seq>this.lastSeq&&e.atUs>=this.startUs);
        if(last){this.lastSeq=last.seq;this.lastEventUs=last.atUs;}
      }
      const mode=!recorder.fresh?'no heartbeat':!watch?'no watchdog':watch.mode;
      const row={type:'sample',atUs,ms,recorder};
      if(this.samples%10===0)row.app=this.usage(this.uid);
      if(this.bytes>limit-6500||!this.write(row))return this.finish('size limit');
      if(mode==='parking-moving'&&this.mode!==mode)this.flagged++;
      this.mode=mode;this.samples++;
    }catch(_){this.finish('storage error');}
  }
  finish(reason){
    if(!this.running)return this.status();
    clearInterval(this.timer);this.running=false;
    try{this.write({type:'end',reason,samples:this.samples,parkingAlerts:this.flagged,atUs:this.source.clockUs()});}
    catch(_){reason='storage error';}
    this.message='Stopped ('+reason+'). '+this.samples+' samples, '+this.flagged+' parking alerts.';
    return this.status();
  }
  status(){
    return {running:this.running,available:this.available,message:this.running?
      'Monitoring: '+this.samples+' samples. '+this.mode+'. Alerts: '+this.flagged:this.message};
  }
  report(){
    if(this.running||!this.available)return null;
    const stat=fs.lstatSync(this.path);
    if(!stat.isFile()||stat.size>limit)return null;
    const rows=fs.readFileSync(this.path,'utf8').split('\n');
    rows.pop(); // An interrupted final write is not a complete record.
    const records=rows.map(JSON.parse);
    if(!records.length)return null;
    return {records,interrupted:records[records.length-1].type!=='end'};
  }
}
module.exports={Monitor,camera};
