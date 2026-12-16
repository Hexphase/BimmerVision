'use strict';
const fs = require('fs'), path = require('path'), net = require('net'), crypto = require('crypto');
const usb = require('./usb'), io = require('./io'), observation = require('./observe');
const {Session, choices, nextLabels, summarize, owner} = require('./session');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const socket = '/run/bimmervision-diagnostics.sock';
let recordingMonitor, sleepMonitor, compatibility={running:false};
let active = null, selected = 0, message = 'Park, connect the recording USB, then start.';
function elapsed(r) { return Math.max(0, Math.round((observation.clockUs()-r.startUs)/1000)); }
function state(){
  const s=active && active.session;
  return {message:active && active.ready && !s.end ? s.prompt() : message, scenario:choices[selected],
    running:!!active, ready:!!(active && active.ready && !s.end), next:s && !s.end ? nextLabels[s.phase] || '' : ''};
}
let liveCamera, stopLiveCamera;
function health(){
  if(!liveCamera)liveCamera=observation.observe(()=>{});
  clearTimeout(stopLiveCamera);
  stopLiveCamera=setTimeout(()=>{liveCamera.close();liveCamera=null;},10000);
  const sample=liveCamera.read(observation.clockUs());
  const result=observation.status(observation.app('bimmervision').uid);
  result.camera=sample ? {hex:sample.hex,ageMs:sample.ageMs,view:owner(sample.hex)} : null;
  return result;
}
function command(action){
  if(action.indexOf('recording-')===0){
    try{
      if(!recordingMonitor)recordingMonitor=new (require('./recording-monitor').Monitor)();
      if(action==='recording-start'||action==='recording-replace'){
        if(active||compatibility.running)return {message:'Finish the current test first.'};
        if(liveCamera){clearTimeout(stopLiveCamera);liveCamera.close();liveCamera=null;}
        return recordingMonitor.start(action==='recording-replace');
      }
      if(action==='recording-stop')return recordingMonitor.finish('owner');
      if(action==='recording-report')return {report:recordingMonitor.report()};
      return recordingMonitor.status();
    }catch(_){return {message:'Recording monitor storage unavailable.'};}
  }
  if(recordingMonitor&&recordingMonitor.running){
    if(action==='health')return observation.status(observation.app('bimmervision').uid);
    if(action==='start'||action==='compat-start')return {message:'Finish recording monitoring first.'};
  }
  if(action==='compat-start' && !compatibility.running){
    compatibility={running:true};
    require('./compatibility').run().then(report=>{compatibility={running:false,report};},()=>{compatibility={running:false,report:{verdict:'Unable to determine',reason:'The head unit could not complete the recording checks.'}};});
  }
  if(action==='compat-start'||action==='compat-status')return compatibility;
  if(action.indexOf('sleep-')===0){
    try{
      if(action==='sleep-status')return sleepMonitor.status();
      if(action==='sleep-arm')return sleepMonitor.arm();
      if(action==='sleep-finish')return sleepMonitor.stop('owner finished');
      if(action==='sleep-report')return {report:sleepMonitor.report()};
    }catch(e){return {message:'Could not access sleep monitor. Your previous saved capture may still be available.'};}
  }
  if(action==='health') return health();
  if(action==='scenario' && !active) selected=(selected+1)%choices.length;
  else if(action==='start' && !active){
    const job={session:new Session(choices[selected]),ready:false};
    active=job; message='Checking recording USB…'; capture(job);
  } else if(active && active.ready && !active.session.end){
    if(action==='confirm') active.session.confirm(elapsed(active));
    if(action==='finish' || action==='warning') active.session.end=action==='warning'?'owner reported black image or camera warning':'owner finished early';
    if(active.session.end) message='Saving report to USB…';
  }
  return state();
}
async function saveFile(dir,name,body){
  const fd=await io.open(path.join(dir,name),'wx',384);
  try{await io.writeAll(fd,Buffer.from(body));await io.fsync(fd);}finally{await io.close(fd);}
}
async function capture(r, dependencies){
  const d=Object.assign({usb, observation, sleep},dependencies);
  let mountFd, folderFd, journalFd, monitor, madeFolder=false;
  try{
    const drives=await d.usb.discover({remount:false});
    if(drives.length!==1){message='Connect exactly one writable recording USB drive and retry.';return;}
    const drive=drives[0], guard=d.usb.verify(drive.mount);
    if(drive.free<2*1024*1024){message='Free at least 2 MiB on the recording USB.';return;}
    const openDir=fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
    mountFd=await io.open(drive.mount,openDir);
    await guard.check(mountFd);
    const name='BV-Camera-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomBytes(3).toString('hex');
    const anchored=d.directoryPath || (fd=>'/proc/self/fd/'+fd);
    const directory=path.join(anchored(mountFd,drive.mount),name);
    await io.mkdir(directory,448); madeFolder=true;
    folderFd=await io.open(directory,openDir);
    await guard.check(folderFd);
    const dir=anchored(folderFd,directory), s=r.session;
    journalFd=await io.open(path.join(dir,'timeline.jsonl'),'wx',384);
    const installed=d.observation.app('bimmervision');
    r.startUs=d.observation.clockUs();
    const header={schema:2,version:'0.2.15',scenario:s.scenario,startUs:r.startUs,startedUtc:new Date().toISOString(),
      appVersion:installed.version||null,recorderVersion:d.observation.recorderVersion(),clock:'head-unit monotonic microseconds',
      usbFreeMiB:Math.floor(drive.free/1048576)};
    const writeRows=async rows=>{await io.writeAll(journalFd,Buffer.from(rows.map(row=>JSON.stringify(row)+'\n').join('')));};
    await writeRows([{type:'session',header}]);await io.fsync(journalFd);
    const viewChecks=[];let viewCheck=null,lastCheckedPhase=null;
    let savedMarkers=0, savedChanges=0, lastSync=-5000;
    monitor=d.observation.observe((hex,at)=>s.changes.push({ms:Math.round((at-r.startUs)/1000),hex}));
    s.move('baseline',0,'owner started parked test');r.ready=true;
    for(;;){
      const now=d.observation.clockUs(), ms=Math.max(0,Math.round((now-r.startUs)/1000));
      if(!s.end) s.tick(ms);
      const sample={ms,phase:s.phase,camera:monitor.read(now),recorder:d.observation.status(installed.uid)};
      s.samples.push(sample);
      if(!s.end && d.observation.viewSettings && !viewCheck && lastCheckedPhase!==s.phase){
        lastCheckedPhase=s.phase;
        const entry={phase:s.phase,ms};
        viewChecks.push(entry);
        viewCheck=d.observation.viewSettings().then(v=>{entry.values=v;entry.endPhase=s.phase;entry.endMs=elapsed(r);},()=>{entry.values=null;entry.endPhase=s.phase;}).then(()=>{viewCheck=null;});
      }
      const newMarkers=s.markers.slice(savedMarkers);
      const rows=newMarkers.map(marker=>({type:'marker',marker})).concat(s.changes.slice(savedChanges).map(change=>({type:'camera',change})),[{type:'sample',sample}]);
      savedMarkers=s.markers.length; savedChanges=s.changes.length;
      await guard.check(folderFd);await writeRows(rows);
      if(ms-lastSync>=5000 || newMarkers.length || s.end){await io.fsync(journalFd);lastSync=ms;}
      if(s.end) break;
      await d.sleep(1000);
    }
    r.ready=false;monitor.close();monitor=null;message='Saving report to USB…';
    if(viewCheck)await viewCheck;
    const analysis=summarize(s);
    for(const entry of viewChecks)analysis.lines.push(entry.phase+' to '+entry.endPhase+' | BMW camera fields '+JSON.stringify(entry.values));
    const hardware=d.observation.hardware ? d.observation.hardware() : {};
    let streams=[];
    try{streams=await require('./previews').evidence({root:anchored(mountFd,drive.mount),check:()=>{}},Date.parse(header.startedUtc),r.startUs,d.observation.clockUs(),null);}catch(ignore){}
    analysis.lines.push(streams.filter(v=>v.timestampChanges>0).length+' of '+streams.length+' recorded stream samples had advancing timestamps. Vehicle camera or individual view enablement is unknown.');
    await guard.check(mountFd);
    const report=Object.assign({},header,{hardware,viewChecks,recordedStreams:streams,streamCoverage:"Up to three recent clips, eight RTP sources and 12 MiB per clip. A source may contain multiple views.",endReason:s.end,markers:s.markers,cameraChanges:s.changes,samples:s.samples,phases:analysis.phases,findings:analysis.lines});
    await guard.check(folderFd);await saveFile(dir,'report.json',JSON.stringify(report)+'\n');
    await saveFile(dir,'summary.txt',analysis.lines.join('\n')+'\n');
    await writeRows([{type:'end',reason:s.end}]);await io.fsync(journalFd);
    try{await io.fsync(folderFd);}catch(e){if(e.code!=='EINVAL' && e.code!=='ENOTSUP') throw e;}
    await guard.check(folderFd);message='Saved. Open the dated BV-Camera folder on USB.';
  }catch(_){message=madeFolder?'Capture interrupted. Check the USB for a partial timeline.jsonl.':'Could not start. Check the recording USB and its free space.';}
  finally{
    if(monitor) monitor.close();
    for(const fd of [journalFd,folderFd,mountFd]) if(fd!==undefined) try{await io.close(fd);}catch(_){}
    if(active===r) active=null;
  }
}
async function serve(){
  const uid=observation.app('bimmervision-diagnostics').uid;
  if(!uid) throw Error('Waiting for installed Diagnostics app');
  try{fs.unlinkSync(socket);}catch(e){if(e.code!=='ENOENT') throw e;}
  process.umask(63);
  const power=require('./sleep-monitor');
  try{sleepMonitor=new power.Monitor(power.file,observation.app('bimmervision').uid);sleepMonitor.resume();}catch(e){console.error('Sleep monitor state unavailable');}
  process.once('SIGTERM',()=>{try{if(recordingMonitor)recordingMonitor.finish('collector stopped');if(sleepMonitor)sleepMonitor.shutdown();}finally{process.exit(0);}});
  const server=net.createServer(client=>{
    let line='',done=false;
    client.setTimeout(2500,()=>client.destroy());client.on('error',()=>{});
    client.on('data',chunk=>{
      if(done) return;
      line+=chunk;
      if(line.length>40) return client.destroy();
      if(line.endsWith('\n')){done=true;client.end(JSON.stringify(command(line.trim()))+'\n');}
    });
  });
  server.listen(socket,()=>{fs.chownSync(socket,uid,0);fs.chmodSync(socket,384);});
}
if(require.main===module) serve().catch(()=>{process.exitCode=1;});
module.exports={capture,command};
