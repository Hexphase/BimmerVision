'use strict';
const net=require('net'), OnlineApp=require('oap-sdk').OnlineApp;
const Diagnostics=require('./lib/run').Diagnostics;
const entry=require('../config/entry.json').uuid;
// The OAP installer keeps application data beside the source tree.
function launchState(state,error){
  try{const fs=require('fs'),path=require('path');
    const data=path.resolve(__dirname,'../..','data');
    fs.writeFileSync(path.join(data,'diagnostics-launch.json'),JSON.stringify({state:state,at:Date.now(),error:error?String(error.message||error).slice(0,180):null}),{mode:384});
  }catch(ignore){}
}
function openFailed(e){launchState('error',e);console.error(String(e && e.message || e));}

function request(action){
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection('/run/bimmervision-diagnostics.sock');
    let data='';
    socket.on('connect',()=>socket.write(action+'\n'));
    socket.setTimeout((action.indexOf('sleep-')===0||action==='recording-report')?7000:2500,()=>socket.destroy(Error('Collector timeout')));
    socket.on('error',reject);
    socket.on('data',chunk=>{data+=chunk;if(data.length>((action==='sleep-report'||action==='recording-report')?4194304:action.indexOf('compat-')===0?65536:2000))socket.destroy(Error('Invalid response'));});
    socket.on('end',()=>{try{resolve(JSON.parse(data));}catch(e){reject(e);}});
  });
}
async function start(){
  const app=new OnlineApp();let rhmi=null,closed=false,pending=false,timer,busy=false;
  let chain=Promise.resolve();
  const shown={};
  const guide = [
    'Park. Plug in one writable recording USB. Use the same drive as BimmerVision.',
    'Choose the view that gets stuck. Start capture with the factory camera screen closed.',
    'Wait 15 seconds. Open the selected BMW view for 10 seconds, then close it.',
    'Return here and confirm closure. Leave the view closed for 20 seconds.',
    'If prompted, cycle panoramic on then off and confirm. For a black image or warning, use Stop.',
    'Wait for Saved. On the USB, open the newest BV-Camera folder. Keep report.json and timeline.jsonl.',
    'In report.json, find the clipId at closure. On USB, open BimmerVision, then the folder with that ID.',
    'Keep its capture.bvr. Note the video time, the view you actually see and the view named by the player.',
    'Share the BV-Camera folder with support. For private footage, use Camera-Clip-Inspector.html to export evidence JSON.'
  ];
  let guidePage = -1;
  const diagnostics = new Diagnostics();
  let compatibility={},compatNote='';
  let recordingNote='', replaceRecording=false;
  let sleepStatus={}, sleepMessage='', monitor='sleep', confirmReplace=false;
  let page = 'menu', lastSample = 0;
  const buttons = {};
  const names = ['HOME_ALL','HOME_FRONT','HOME_REAR','HOME_LEFT','HOME_MORE'];
  async function paint(message, rows) {
    const labels = {HOME_STATUS:message,HOME_TITLE:'BimmerVision Diagnostics'};
    names.forEach((name,i)=>{
      buttons[name]=rows[i] && rows[i][1];
      labels[name]=rows[i] ? rows[i][0] : '';
    });
    for(const name of Object.keys(labels)){
      if(shown[name]===labels[name])continue;
      const el=rhmi.getByName(name);
      await el.setValue(0,'Text',labels[name],'Text');
      if(names.indexOf(name)>=0 && el.setVisible)await el.setVisible(!!labels[name]);
      shown[name]=labels[name];
    }
    if(rhmi.flush)await rhmi.flush();
  }
  async function read(action) {
    try{return await request(action);}catch(_){return {message:'Collector unavailable. Check Diagnostics Collector in the Store.'};}
  }
  async function draw(cmd){
    if(closed || !rhmi)return;
    if(cmd==='menu' && !diagnostics.job){page='menu';guidePage=-1;}
    if(page==='menu'){
      if(cmd==='compat'){page='compat';compatNote='';compatibility=await read('compat-start');}
      else if(cmd==='alarm'||cmd==='sleep'){
        monitor=cmd;page='sleep';sleepMessage='';confirmReplace=false;sleepStatus=await read('sleep-status');
      }
      else if(cmd==='cameras')page='cameras';
      else if(cmd==='more')page='more';
      else{
        const existing=await read('status');
        if(existing.running)page='guided';
        else return paint('Choose a diagnostic while parked.',[
          ['Check car compatibility','compat'],['Alarm trigger monitor','alarm'],['Head-unit deep sleep monitor','sleep'],
          ['Camera diagnostics','cameras'],['Recorder, USB and parked history','more']]);
      }
    }
    if(page==='cameras'){
      if(cmd==='guided')page='guided';
      else if(cmd==='camera'||cmd==='previews'){
        page='passive';diagnostics.result='';lastSample=Date.now();diagnostics.start('CAMERA',cmd==='previews');
      }else return paint('Camera diagnostics',[
        ['Parking / car-wash view test','guided'],['Check camera streams (90 s)','camera'],
        ['Check streams + save previews (90 s)','previews'],['Back to diagnostics','menu']]);
    }
    if(page==='compat'){
      if(compatibility.running)compatibility=await read('compat-status');
      if(compatibility.running)return paint('Checking head unit, camera and live recording…',[['Back to diagnostics','menu']]);
      const r=compatibility.report||{verdict:'Unable to determine',reason:compatibility.message||'Collector unavailable.'};
      const rows=[['Back to diagnostics','menu'],['Check again','compat-retry']];
      if(cmd==='compat-retry'){compatibility=await read('compat-start');compatNote='';return paint('Checking compatibility…',[['Back to diagnostics','menu']]);}
      if(r.platform){
        rows.push(['View check details','compat-details'],['Save report to recording USB','compat-save']);
        if(cmd==='compat-details')compatNote=[r.platform.idrive||'Unknown iDrive',r.platform.architecture,r.platform.firmware||'Unknown firmware',
          'Enrolled streams: '+(r.hardware.enrolledStreamCount==null?'unknown':r.hardware.enrolledStreamCount),'Active stream samples: '+r.streams.filter(v=>v.timestampChanges>0).length,
          'BimmerVision: '+(r.apps.bimmervision||'unknown'),'Recorder: '+(r.recorderVersion||'unknown')].join(' · ');
        if(cmd==='compat-save'){
          let drive;try{const usb=require('./lib/drive');drive=usb.openDrive();usb.saveFile(drive,usb.prefix('COMPATIBILITY',new Date())+'.json',Buffer.from(JSON.stringify(r)+'\n'));compatNote='Report saved to recording USB.';}
          catch(e){compatNote='Connect one writable recording USB and retry.';}finally{if(drive)drive.close();}
        }
      }
      return paint(r.verdict+'\n'+(compatNote||r.reason),rows);
    }
    if(page==='more'){
      if(cmd==='unit'){page='passive';diagnostics.result='';lastSample=Date.now();diagnostics.start('UNIT',false);}
      else if(cmd==='recording'){page='recording';recordingNote='';replaceRecording=false;}
      else if(cmd==='health')page='health';
      else if(cmd==='history')page='history';
      else return paint('Recorder diagnostics', [['Live recorder and USB status','health'],['Parked recording / alarm / restart','history'],['Check CPU, memory and processes (30 s)','unit'],['Active recording monitor','recording'],['Back to diagnostics','menu']]);
    }
    if(page==='recording'){
      if(cmd==='recording-confirm')replaceRecording=true;
      if(cmd==='recording-keep')replaceRecording=false;
      if(replaceRecording&&cmd!=='recording-replace')return paint('Replace the saved recording report?',[
        ['Replace and start','recording-replace'],['Keep report','recording-keep']]);
      const change=['recording-start','recording-stop','recording-replace'].includes(cmd);
      if(change){recordingNote='';replaceRecording=false;}
      const r=await read(change?cmd:'recording-status');
      if(cmd==='recording-save'){
        let drive;
        try{
          const result=await read('recording-report');
          if(!result.report)throw Error();
          const usb=require('./lib/drive');drive=usb.openDrive();
          usb.saveFile(drive,usb.prefix('RECORDING',new Date())+'.json',Buffer.from(JSON.stringify(result.report)+'\n'));
          recordingNote='Recording report saved to USB.';
        }catch(_){recordingNote='Export failed. Check the recording USB and retry.';}
        finally{if(drive)drive.close();}
      }
      const rows=r.running?[['Stop and save report','recording-stop']]:r.available?
        [['Export report to USB','recording-save'],['Start new session','recording-confirm']]:
        [['Start 30-minute monitor','recording-start']];
      return paint(recordingNote||r.message||(r.available?'Report ready to export.':
        'Tracks camera state, speed and recorder health after closing Diagnostics. No video or GPS.'),
        rows.concat([['Back to diagnostics','menu']]));
    }
    if(page==='sleep'){
      if(cmd==='sleep-confirm')confirmReplace=true;
      if(cmd==='sleep-keep')confirmReplace=false;
      if(cmd==='sleep-arm'||cmd==='sleep-finish'){
        confirmReplace=false;
        sleepStatus=await read(cmd);sleepMessage='';
      }
      if(cmd==='sleep-save'){
        const r=await read('sleep-report');let drive;
        try{
          if(!r.report)throw Error();
          const usb=require('./lib/drive');drive=usb.openDrive();
          r.report.parkedHistory=require('./lib/parking-history').history(drive.root);
          usb.saveFile(drive,usb.prefix('SLEEP-MONITOR',new Date())+'.json',Buffer.from(JSON.stringify(r.report)+'\n'));
          sleepMessage='Saved sleep report to USB. '+r.report.kernelBootChanges+' boot changes, '+r.report.observedSuspendSeconds+' seconds of observed head-unit suspend. '+(r.report.alarmEvidence?r.report.alarmEvidence.finding:'Alarm evidence unavailable.');
        }catch(e){sleepMessage='Export unavailable. Connect the recording USB and retry.';}finally{if(drive)drive.close();}
      }
      const alarm=monitor==='alarm';
      if(cmd==='sleep-result'||cmd==='sleep-finish'){
        if(sleepStatus.available&&!sleepStatus.armed){
          const result=await read('sleep-report');
          if(result.report){
            const report=result.report;
            if(alarm){
              const evidence=report.alarmEvidence||{};
              const named=(evidence.events||[]).filter(e=>e.reportedTrigger).pop();
              sleepMessage=named?'Reported alarm trigger: '+named.reportedTrigger+' at '+new Date(named.at).toISOString():
                evidence.finding||'Unable to determine alarm trigger.';
            }else{
              sleepMessage=(report.sleepEvidence&&report.sleepEvidence.finding||'Head-unit sleep cause unknown.')+
                ' Suspend: '+report.observedSuspendSeconds+' s. Boot changes: '+report.kernelBootChanges+'.';
            }
          }else sleepMessage=result.message||'Could not read the captured session.';
        }
      }
      if(confirmReplace)return paint('Starting another session replaces the previous capture. Export it first if needed.',[['Replace and start','sleep-arm'],['Keep previous capture','sleep-keep']]);
      const rows=sleepStatus.armed?[['Finish monitoring','sleep-finish']]:sleepStatus.available?
        [[alarm?'Show alarm findings':'Show sleep findings','sleep-result'],['Export report to USB','sleep-save'],['Start a new capture','sleep-confirm']]:
        [[alarm?'Start alarm monitoring':'Start deep sleep monitoring','sleep-arm']];
      const note=sleepStatus.armed?'Monitoring for up to 24 hours. Close Diagnostics and lock normally. Return here to finish.':
        sleepStatus.available?'Capture complete. View the findings here or export the timeline to USB.':
        alarm?'Start before locking. Note the alarm time. The monitor looks for recorded alarm triggers.':
        'Start before locking. The monitor records head-unit suspend, wake events and restarts.';
      return paint(sleepMessage||sleepStatus.message||note,rows.concat([['Back to diagnostics','menu']]));
    }
    if(page==='history'){
      let message='After the incident, reconnect the recording USB and export. Note local lock, alarm and return times, and whether an OBD adapter was plugged in.';
      if(cmd==='export-history'){
        try{message=require('./lib/parking-history').save();}catch(e){message='Export failed. Check the writable recording USB.';}
        diagnostics.result=message;
      }
      if(cmd==='history')diagnostics.result='';
      return paint(diagnostics.result||message,[['Export recent parked history','export-history'],['Back to diagnostics','menu']]);
    }
    if(page==='health'){
      const r=await read('health'), m=r.metrics||{};
      const value=k=>Number.isFinite(m[k])?m[k]:'unknown';
      const rows=[['Back to diagnostics','menu']];
      return paint(r.fresh?('Recording '+(r.clipId?'active':r.enabled?'enabled':'off')+' · USB '+(r.usbReady?'ready':'unavailable')+
        '\nCamera: '+(r.camera?r.camera.view:'waiting for a fresh sample')+' · Written: '+value('writtenVideoPackets')+
        '\nDrops: '+value('applicationDroppedPackets')+' · Gaps: '+value('observedSequenceGaps')+(r.error?' · Recorder error':'')+(r.storageWarning?' · Storage warning':'')):r.message||'Recorder status unavailable or stale.',rows);
    }
    if(page==='passive'){
      if(cmd==='finish-passive')await diagnostics.finish();
      if(diagnostics.job && !diagnostics.job.frozen && Date.now()-lastSample>=5000){
        lastSample=Date.now();diagnostics.sample(await read('health'));
      }
      const j=diagnostics.job;
      let detail=diagnostics.result||'Logs are saved at the top level of the recording USB.';
      if(j && !j.frozen)detail='Elapsed: '+Math.max(0,process.hrtime()[0]-Math.floor(j.started))+' s';
      return paint(diagnostics.phase+'\n'+detail, j ? [['Finish / retry save','finish-passive']] : [['Back to diagnostics','menu']]);
    }
    if(cmd==='guide'){guidePage=(guidePage+1)%guide.length;cmd='status';}
    else if(cmd!=='status')guidePage=-1;
    const action=['start','confirm','scenario','finish','warning'].includes(cmd)?cmd:'status';
    const status=await read(action);
    if(status.running)guidePage=-1;
    return paint(guidePage>=0?guide[guidePage]:status.message,[
      [status.running?'Capture in progress':'Start parked capture',status.running?'status':'start'],
      [status.next||'Confirm when prompted',status.next?'confirm':'status'],
      [status.ready?'Stop: black image or warning':'Test: '+(status.scenario||'unavailable'),status.ready?'warning':'scenario'],
      [status.running?'Finish and save':guidePage>=0?'Next instruction ('+(guidePage+1)+'/'+guide.length+')':'How to test and share logs',status.running?'finish':'guide'],
      ...(status.running?[]:[['Back to diagnostics','menu']])]);
  }
  function queue(cmd){chain=chain.then(()=>draw(cmd)).catch(openFailed);return chain;}
  async function open(){
    pending=true;if(!rhmi || closed)return;
    const home=rhmi.getByName('HOME');
    if(home.updateResources)await home.updateResources();
    Object.keys(shown).forEach(key=>delete shown[key]);
    await rhmi.mapEntryState(entry,home);
    try{await rhmi.openEntryState(entry);}catch(e){if(!/INVALID_UUID/.test(String(e.message||e)))throw e;}
    await rhmi.openState('HOME');launchState('home');await queue('status');
  }
  app.on('entryPointExecute',()=>open().catch(openFailed));
  app.on('appStatusProxyReady',()=>{if(app.registerActive)Promise.resolve(app.registerActive()).catch(()=>{});});
  app.on('shutdown',()=>{closed=true;clearInterval(timer);if(!diagnostics.job || !diagnostics.job.saving)diagnostics.close();});
  await app.start();
  if(app.registerActive)await Promise.resolve(app.registerActive()).catch(openFailed);
  for(let n=0;!app.rhmiApplication && !closed && n<90;n++)await new Promise(r=>setTimeout(r,1000));
  if(closed)return;if(!app.rhmiApplication)throw Error('RHMI unavailable');
  if(app.initialized)await app.initialized();
  rhmi=app.rhmiApplication;
  names.forEach(name=>rhmi.getByName(name).on('action',()=>{if(buttons[name])queue(buttons[name]);}));
  await rhmi.mapEntryState(entry,rhmi.getByName('HOME'));
  launchState('ready');
  if(pending || ['ENTRY_POINT','BOOKMARK','LUM'].includes(String(app.startReason)) || process.argv.includes('ENTRY_POINT'))await open();
  timer=setInterval(()=>{if(!busy && page!=='sleep'){busy=true;queue('status').then(()=>{busy=false;});}},1000);
}
if(require.main===module)start().catch(e=>{openFailed(e);process.exitCode=1;});
