'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process'),observation=require('./observe');
const file='/var/opt/bimmervision-diagnostics-collector/sleep-session.json';
const duration=24*3600000;
function read(p){try{return fs.readFileSync(p,'utf8').trim();}catch(_){return '';}}
function counters(text){
 const lines=text.split('\n'),keys=lines.shift().trim().split(/\s+/);
 if(!keys.includes('wakeup_count'))return null;
 return lines.slice(0,128).reduce((out,line)=>{
  const cols=line.trim().split(/\s+/);
  if(/^[a-z0-9:_.-]{1,48}$/i.test(cols[0])){
   const v=Number(cols[keys.indexOf('wakeup_count')]);if(Number.isSafeInteger(v)&&v>=0){
    const prevented=Number(cols[keys.indexOf('prevent_suspend_time')]);
    out.push([cols[0],v,Number.isFinite(prevented)&&prevented>=0?prevented:null]);
   }
  }
  return out;
 },[]);
}
function snapshot(uid){
 const boot=read('/proc/sys/kernel/random/boot_id'),up=read('/proc/uptime').split(' ')[0],mon=observation.clockUs()/1e6;
 const status=observation.status(uid);
 return {at:Date.now(),boot:boot||null,uptime:up?Number(up):null,monotonic:mon,
  sources:counters(read('/sys/kernel/debug/wakeup_sources')),fresh:status.fresh,
  recording:status.fresh?!!status.clipId:null,written:status.fresh&&Number.isSafeInteger(status.metrics.writtenVideoPackets)?status.metrics.writtenVideoPackets:null};
}
function compare(a,b){
 const v={sameBoot:a.boot&&b.boot?a.boot===b.boot:null,suspendedSeconds:null,wakeSources:[],preventSuspendTime:[],counterCoverage:false,videoPacketsAdded:null};
 if(v.sameBoot!==true)return v;
 if(Number.isFinite(a.uptime)&&Number.isFinite(b.uptime)&&Number.isFinite(a.monotonic)&&Number.isFinite(b.monotonic)){
  const delta=(b.uptime-a.uptime)-(b.monotonic-a.monotonic);
  if(delta>=-0.15)v.suspendedSeconds=Math.max(0,Math.round(delta*10)/10);
 }
 if(a.sources&&b.sources){
  v.counterCoverage=true;
  const old=new Map(a.sources.map(row=>[row[0],row]));
  for(const [name,n,prevented] of b.sources){
   const previous=old.get(name);if(!previous)continue;
   if(n>previous[1])v.wakeSources.push({name,delta:n-previous[1]});
   if(Number.isFinite(previous[2])&&Number.isFinite(prevented)&&prevented>previous[2])
    v.preventSuspendTime.push({name,deltaMs:prevented-previous[2]});
  }
 }
 if(a.written!==null&&b.written!==null&&b.written>=a.written)v.videoPacketsAdded=b.written-a.written;
 return v;
}
function powerLines(text,lo,hi){
 const events=[];
 for(const line of text.split('\n')){
  const m=/^.*?\[\s*(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line);
  if(!m||Number(m[1])<lo||Number(m[1])>hi)continue;
  const msg=m[2];let kind;
  if(/PM:.*(?:suspend entry|suspending system)/i.test(msg))kind='kernel suspend entry';
  else if(/PM:.*(?:suspend exit|resume complete|finishing wakeup)/i.test(msg))kind='kernel resume';
  else if(/(?:failed to suspend|suspend aborted|early wake event)/i.test(msg))kind='suspend interrupted';
  else if(/(?:wake(?:up)? (?:reason|source|irq)|waking up from system sleep)/i.test(msg))kind='kernel wake indication';
  if(kind){
   const event={monotonicSeconds:Number(m[1]),kind};
   const mode=/PM:.*suspend entry\s*\((deep|s2idle|shallow)\)/i.exec(msg);
   if(kind==='kernel suspend entry'&&mode)event.suspendMode=mode[1].toLowerCase();
   events.push(event);
  }
 }
 return events.slice(-64);
}
function persist(p,state){
 const fd=fs.openSync(p+'.new','w',384);
 try{fs.writeFileSync(fd,JSON.stringify(state));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(p+'.new',p);const dir=fs.openSync(path.dirname(p),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
class Monitor{
 constructor(p,uid){this.file=p;this.uid=uid;this.timer=null;
  try{this.s=JSON.parse(fs.readFileSync(p,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 status(){return {armed:!!(this.s&&this.s.armed),available:!!this.s,message:this.error||null};}
 record(reason,withKernel){
  const s=this.s,b=snapshot(this.uid),a=s.last||b,d=compare(a,b);
  const row={reason,at:b.at,sameBoot:d.sameBoot,suspendedSeconds:d.suspendedSeconds,wakeSources:d.wakeSources,
   preventSuspendTime:d.preventSuspendTime,counterCoverage:d.counterCoverage,videoPacketsAdded:d.videoPacketsAdded,recording:b.recording};
  if(s.last){
   row.alarmJournal=require('./alarm-evidence').scan(Math.max(a.at,s.started),b.at);
  }
  if(withKernel){
   const k=cp.spawnSync('/bin/dmesg',[],{encoding:'utf8',maxBuffer:4*1024*1024,timeout:1000});
   row.kernelEvents=k.status===0?powerLines(k.stdout,d.sameBoot===false?0:(s.kernelFloor||a.monotonic),b.monotonic):null;
   s.kernelFloor=b.monotonic;
  }
  s.rows.push(row);s.last=b;
  s.rowBytes=(s.rowBytes||0)+Buffer.byteLength(JSON.stringify(row))+1;
  while(s.rows.length>1445||s.rowBytes>1048576){
   s.rowBytes-=Buffer.byteLength(JSON.stringify(s.rows.shift()))+1;s.omitted++;
  }
  if(withKernel||(row.alarmJournal&&row.alarmJournal.events.length)||d.sameBoot===false||d.suspendedSeconds>=1||d.wakeSources.length||a.recording!==b.recording||(s.rows.length+s.omitted)%10===0)persist(this.file,s);
 }
 schedule(){
  this.timer=setInterval(()=>{try{if(Date.now()>=this.s.expires)this.stop('24-hour window ended');else this.record('awake sample',false);}catch(_){this.error='Monitor storage or sampling failed';}},60000);
 }
 arm(){
  if(this.s&&this.s.armed)return this.status();
  this.s={schema:1,armed:true,started:Date.now(),expires:Date.now()+duration,rows:[],omitted:0};
  try{this.record('armed',true);}catch(e){this.s=null;throw e;}
  this.error=null;this.schedule();return this.status();
 }
 resume(){if(this.s&&this.s.armed){if(Date.now()>=this.s.expires)this.stop('expired while collector unavailable');else{this.record('collector started',true);this.schedule();}}}
 stop(reason){if(this.s&&this.s.armed){this.record(reason,true);this.s.armed=false;try{persist(this.file,this.s);}catch(e){this.s.armed=true;throw e;}clearInterval(this.timer);this.timer=null;}return this.status();}
 shutdown(){if(this.s&&this.s.armed)this.record('collector stopping',true);}
 report(){
  if(!this.s||this.s.armed)throw Error('Finish the monitor first');
  const s=this.s,rows=s.rows,totals=new Map();
  for(const row of rows){
   for(const event of row.wakeSources.concat(row.preventSuspendTime||[])){
    const v=totals.get(event.name)||{name:event.name,wakeEvents:0,preventSuspendMs:0};
    v.wakeEvents+=event.delta||0;v.preventSuspendMs+=event.deltaMs||0;totals.set(event.name,v);
   }
  }
  const windows=rows.filter(r=>r.alarmJournal),events=[];
  for(const r of windows)for(const e of r.alarmJournal.events)if(events.length<256)events.push(e);
  const alarmEvidence={events,journalWindows:windows.length,limitedOrUnavailable:windows.filter(r=>r.alarmJournal.coverage!=='journal window read').length,
   finding:events.some(e=>e.reportedTrigger)?'Trigger named in a head-unit alarm message':events.length?'Alarm activation logged; trigger unavailable':'Unable to determine alarm trigger'};
  const modes=[];
  for(const row of rows)for(const event of row.kernelEvents||[])if(event.suspendMode&&modes.indexOf(event.suspendMode)<0)modes.push(event.suspendMode);
  const measured=rows.some(row=>row.suspendedSeconds>0);
  const finding=modes.indexOf('deep')>=0?'Kernel logged deep suspend. Initiator unknown.':modes.length?
    'Kernel suspend mode: '+modes.join(', ')+'. Initiator unknown.':measured?'Suspend observed. Depth and initiator unknown.':'Unable to determine deep sleep or its cause.';
  return {schema:3,sleepEvidence:{modes,finding},alarmEvidence,startedUtc:new Date(s.started).toISOString(),finishedUtc:new Date(s.last.at).toISOString(),samples:rows.length,omitted:s.omitted,
   kernelBootChanges:rows.filter(r=>r.sameBoot===false).length,observedSuspendSeconds:Math.round(rows.reduce((n,r)=>n+(r.suspendedSeconds||0),0)),
   kernelSourceTotals:Array.from(totals.values()).sort((a,b)=>b.preventSuspendMs-a.preventSuspendMs||b.wakeEvents-a.wakeEvents),
   intervalsWithVideoWrites:rows.filter(r=>r.videoPacketsAdded>0).length,rows,
   interpretation:'Head-unit measurements only. Wake-source deltas count kernel wakeup events and may have multiple contributors. Collector restarts can occur within one boot. Counter resets and unavailable evidence are unknown. Compare times with observed locking, alarm and return.'};
 }
}
module.exports={Monitor,file,compare,powerLines,counters};
