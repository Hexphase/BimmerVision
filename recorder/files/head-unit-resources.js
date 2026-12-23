'use strict';
var fs=require('fs'),path=require('path'),io=require('./io');
function memory(text){
 var out={},fields={MemTotal:'totalBytes',MemAvailable:'availableBytes',MemFree:'freeBytes',SwapTotal:'swapTotalBytes',SwapFree:'swapFreeBytes'};
 String(text).split('\n').forEach(function(line){
  var m=/^(\w+):\s+(\d+)\s+kB$/.exec(line);
  if(m&&fields[m[1]])out[fields[m[1]]]=Number(m[2])*1024;
 });
 return out;
}
var MAX_APPS=64, MAX_GROUPS=128, MAX_PIDS=2048, MAX_SCAN_SECONDS=10;
var READ_FLAGS=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0);

// Reads are sequential within a scan. Keep a single bounded scratch buffer
// local to that scan, and decode only the bytes the kernel just returned.
function scanReader(){
 var buffer;
 return async function readText(file,limit){
  var fd=await io.open(file,READ_FLAGS);
  try{
   if(!buffer||buffer.length<limit+1)buffer=Buffer.allocUnsafe(limit+1);
   var offset=0;
   while(offset<=limit){
    var r=await io.read(fd,buffer,offset,limit+1-offset,offset);
    var n=typeof r==='number'?r:r.bytesRead;
    if(!n)break;
    offset+=n;
   }
   if(offset>limit)throw Error('Diagnostic sample exceeds read limit');
   return buffer.toString('utf8',0,offset);
  }finally{await io.close(fd);}
 };
}

function unsigned(s){
 if(!/^\d+$/.test(s))return null;
 var value=Number(s);
 return Number.isSafeInteger(value)?value:null;
}

function parseStatus(text){
 var uid=/^Uid:[ \t]*(\d+)/m.exec(text),rss=/^VmRSS:[ \t]*(\d+)[ \t]+kB$/m.exec(text);
 var kib=rss?unsigned(rss[1]):null,bytes=kib===null?null:kib*1024;
 return {uid:uid?unsigned(uid[1]):null,zombie:/^State:[ \t]*[ZX]/m.test(text),
  rss:Number.isSafeInteger(bytes)?bytes:null};
}

function parseProcessStat(text){
 // The parenthesized comm can contain spaces and parentheses. Fields after it start at #3.
 var end=text.lastIndexOf(')');
 if(end<0)return null;
 var fields=text.slice(end+1).trim().split(/\s+/);
 var user=unsigned(fields[11]),system=unsigned(fields[12]),start=unsigned(fields[19]);
 if(fields[0]==='Z'||fields[0]==='X')return {zombie:true};
 if(user===null||system===null||start===null||!Number.isSafeInteger(user+system))return null;
 return {ticks:user+system,start:start};
}

async function processUsage(directory,tracked,readText,helper){
 var statusFile=path.join(directory,'status'),statFile=path.join(directory,'stat');
 var status=parseStatus(await readText(statusFile,16*1024));
 if(status.uid===null)throw Error('Process UID unavailable');
 var app=tracked.get(status.uid);
 // Registered MGU apps retain their package name. Any other non-system UID is
 // still useful for contention analysis, but is deliberately anonymized rather
 // than logging command lines or process names.
 if(!tracked.has(status.uid) && status.uid>=12203)app='third-party-uid-'+status.uid;
 if((!app&&!helper)||status.zombie)return null;

 try{
  // Recheck identity around the status read. PID reuse cannot mix a previous UID/RSS with a new counter.
  var before=parseProcessStat(await readText(statFile,4096));
  var current=parseStatus(await readText(statusFile,16*1024));
  var after=parseProcessStat(await readText(statFile,4096));
  if(status.uid!==current.uid||current.zombie||before&&before.zombie||after&&after.zombie)return null;
  if(before&&after&&before.start!==after.start)return null;
  return {app:app,rss:current.rss,stat:before&&after&&after.ticks>=before.ticks?after:null};
 }catch(e){
  if(e.code==='ENOENT'||e.code==='ESRCH')return null;
  // status alone still identifies the observed process and its RSS when stat is inaccessible.
  return {app:app,rss:status.rss,stat:null};
 }
}

function cpuCapacity(text){
 var lines=text.split('\n'),fields=lines[0].trim().split(/\s+/),cpuIds=[];
 if(fields.shift()!=='cpu'||fields.length<8)return null;
 // guest and guest_nice are already accounted for in user and nice.
 var ticks=fields.slice(0,8).map(unsigned);
 if(ticks.some(function(n){return n===null;}))return null;
 for(var i=1;i<lines.length;i++){
  var match=/^cpu(\d+)[ \t]/.exec(lines[i]);
  if(match)cpuIds.push(match[1]);
 }
 var total=ticks.reduce(function(sum,n){return sum+n;},0);
 if(!cpuIds.length||!Number.isSafeInteger(total))return null;
 return {total:total,cores:cpuIds.length,signature:cpuIds.join(',')};
}

function cpuPercent(before,after,previous,current){
 if(!before||!after||before.signature!==after.signature||after.total<=before.total||
    !previous||previous.size!==current.size)return null;
 var ticks=0;
 for(var entry of current){
  var old=previous.get(entry[0]),sample=entry[1];
  if(!old||!sample||sample.start!==old.start||sample.ticks<old.ticks)return null;
  ticks+=sample.ticks-old.ticks;
 }
 // Both Linux counters are in USER_HZ. Dividing aggregate ticks by the unchanged
 // online core count yields average ticks per core, so 100% is one core.
 var usage=100*after.cores*(ticks/(after.total-before.total));
 return Math.round(Math.min(6400,100*after.cores,usage)*100)/100;
}

// A role comes from a child handle owned by this recorder. Never infer it
// from the executable name, which is shared by several transports.
function helperRoles(get){
 var byPid=new Map(),pids=get()||{};
 for(var role of ['receiver','perception','mirror','camera','adas','degradation']){
  var pid=pids[role];
  if(Number.isSafeInteger(pid)&&pid>0)byPid.set(String(pid),role);
 }
 return byPid;
}
function AppSampler(options){
 var o=options||{};
 this.helperPids=o.helperPids||function(){return {};};
 this.proc=o.proc||'/proc';
 this.registry=o.registry||'/var/opt/public/oap/oap_12201/data/apps';
 this.deploy=o.deploy||'/var/opt/mgu-deploy/state.json';
 this.previous=null;
}

AppSampler.prototype.sample=async function(isActive){
 var active=isActive||function(){return true;};
 if(!active())return null;
 var result={coverage:'oap-apps-and-unregistered-uids',metricsVersion:3,running:[]};
 var readText=scanReader(),observed=new Map();
 var tracked=new Map(),running=new Map(),started=process.hrtime(),complete=true;
 try{
  var packages=[],validId=/^[a-z0-9][a-z0-9_-]{0,63}$/;
  try{
   var state=JSON.parse(await readText(this.deploy,256*1024));
   if(state&&state.apps&&typeof state.apps==='object'&&!Array.isArray(state.apps))
    packages=Object.keys(state.apps).filter(function(id){return validId.test(id);});
  }catch(ignore){}
  // The OAP registry includes built-in apps missing from mgu-deploy.
  try{
   var names=await io.readdir(this.registry);
   names.forEach(function(name){
    var id=name.slice(0,-5);
    if(name.endsWith('.json')&&validId.test(id)&&packages.indexOf(id)<0)packages.push(id);
   });
  }catch(ignore){result.registryUnavailable=true;}
  if(packages.length>MAX_APPS)result.truncated=true;
  for(var i=0;i<Math.min(packages.length,MAX_APPS);i++){
   if(!active())return null;
   var app=packages[i];
   try{
    var data=JSON.parse(await readText(path.join(this.registry,app+'.json'),16*1024));
    var uid=data&&data.userId;
    // Reject ambiguous ownership when two registrations claim the same UID.
    if(Number.isInteger(uid)&&uid>=12203&&uid<=65535)tracked.set(uid,tracked.has(uid)?null:app);
   }catch(ignore){}
  }
  var roles=helperRoles(this.helperPids);
  var pids=await io.readdir(this.proc),visited=0,cpu=null;
  try{cpu=cpuCapacity(await readText(path.join(this.proc,'stat'),64*1024));}catch(ignore){}
  for(var pid of pids){
   if(!/^\d{1,10}$/.test(pid))continue;
   if(!active())return null;
   if(visited++===MAX_PIDS||process.hrtime(started)[0]>=MAX_SCAN_SECONDS){
    result.truncated=true;
    complete=false;
    break;
   }
   var processSample;
   try{processSample=await processUsage(path.join(this.proc,pid),tracked,readText,roles.has(pid));}
   catch(e){
    // A process may legitimately exit mid-scan. A denied read leaves its UID unknown.
    if(e.code!=='ENOENT'&&e.code!=='ESRCH')complete=false;
    continue;
   }
   if(!processSample)continue;
   if(roles.has(pid)&&processSample.stat)observed.set(pid,processSample);
   if(!processSample.app)continue;
   var group=running.get(processSample.app);
   if(!group){
    if(running.size>=MAX_GROUPS){result.truncated=true;complete=false;continue;}
    group={rss:0,pids:new Map()};
    running.set(processSample.app,group);
   }
   group.pids.set(pid,processSample.stat);
   group.rss=group.rss===null||processSample.rss===null?null:group.rss+processSample.rss;
  }
  if(!active())return null;
  var previous=this.previous,latest=helperRoles(this.helperPids),helpers=new Map();
  if(roles.size){
   result.helpers={};
   roles.forEach(function(role,pid){
    if(latest.get(pid)!==role)return;
    var sample=observed.get(pid),current=sample&&new Map([[pid,sample.stat]]);
    if(current)helpers.set(role,current);
    result.helpers[role]={rssBytes:sample?sample.rss:null,cpuPercent:current&&previous?
     cpuPercent(previous.cpu,cpu,previous.helpers.get(role),current):null};
   });
  }
  running.forEach(function(group,id){
   result.running.push({app:id,processes:group.pids.size,
    rssBytesSum:complete&&Number.isSafeInteger(group.rss)?group.rss:null,
    cpuPercent:complete&&previous?cpuPercent(previous.cpu,cpu,previous.groups.get(id),group.pids):null});
  });
  result.running.sort(function(a,b){return a.app.localeCompare(b.app);});
  if(!complete)result.truncated=true;
  this.previous=complete?{cpu:cpu,helpers:helpers,groups:new Map(Array.from(running,function(pair){return [pair[0],pair[1].pids];}))}:null;
 }catch(ignore){
  this.previous=null;
  result.unavailable=true;
 }
 return result;
};
module.exports={memory:memory,AppSampler:AppSampler};

// Health samples arrive every five seconds. A second matching interval filters short spikes.
function Pressure(){this.previous=null;this.reason='';this.since=0;this.last=null;}
Pressure.prototype.update=function(system,now){
 var memory=system.memoryBytes||{},cpu=system.cpuTicks,reason='';
 if(memory.totalBytes>0 && Number.isFinite(memory.availableBytes) &&
    memory.availableBytes < Math.min(128*1024*1024,memory.totalBytes*0.05))
   reason='Head unit memory low · '+Math.round(memory.availableBytes/1048576)+' MiB available';
 var previous=this.previous;
 if(cpu && previous && !reason){
   var keys=Object.keys(cpu),total=0;
   keys.forEach(function(k){total+=cpu[k]-previous[k];});
   var idle=cpu.idle-previous.idle+cpu.ioWait-previous.ioWait;
   if(total>0 && idle>=0 && idle/total<0.05)reason='Head unit CPU busy · over 95% in use';
 }
 this.previous=cpu;
 var kind=reason.split(' · ')[0];
 if(kind!==this.reason || this.last===null || now-this.last>15000){this.reason=kind;this.since=now;}
 this.last=now;
 return now-this.since>=5000?reason:'';
};
module.exports.Pressure=Pressure;
