'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{EventEmitter}=require('node:events');
const {HornLocks}=require('../recorder/files/horn-lock');
const {Library}=require('../recorder/files/library');
const {HomeWidget}=require('../idrive/src/home-widget');
const {Recording}=require('../idrive/src/recording');
const token='a'.repeat(32);
function temp(t) {
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-lock-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
test('the widget writes the same window as a physical horn press across clip boundaries and restart',async t=>{
  const dir=temp(t),guard={check:async()=>{}},lib=new Library(dir,{guard}),at=100000000;
  let locks=new HornLocks({library:lib,timelineId:'test-boot',nowUs:()=>at});
  await locks.init();
  assert.equal(typeof locks.protectAt,'function','recorder lacks manual protection entry point');
  locks.observe({type:'horn',pressed:true,valid:true},at);
  locks.protectAt(at,'1'.repeat(32));
  const [horn,widget]=locks.windows;
  for(const key of ['timelineId','startUs','endUs'])assert.equal(horn[key],widget[key]);
  assert.deepEqual([widget.startUs,widget.endUs],[70000000,130000000]);
  assert.equal(locks.sources['BDC.HUPE_TASTER'].pressed,true);
  await lib.lock(async()=>{});
  locks=new HornLocks({library:lib,timelineId:'test-boot',nowUs:()=>at});await locks.init();
  locks.protectAt(at,'1'.repeat(32));assert.equal(locks.windows.length,2);
  for(const [start,end,want] of [[0,69000000,false],[69000000,71000000,true],[80000000,120000000,true],[129000000,131000000,true],[131000000,150000000,false]]){
    const manifest={timelineId:'test-boot',startMonotonicUs:start,endMonotonicUs:end};assert.equal(locks.apply(manifest),want);
  }
});

test('a tap can protect from the widget without opening the menu or changing recording preferences',async t=>{
  const folder=temp(t), recording=new Recording(folder,folder),app=new EventEmitter(),c=new EventEmitter();
  let now=100000,opens=0;
  let desk={state:'Recording',drive:{total:100,free:50},recordingEnabled:true,activeId:'active',
    volumeToken:token,heartbeatMonotonicUs:now*1000,metrics:{lastVideoWriteMonotonicUs:now*1000}};
  c.spawnedInstances={4:{widgetSize:1}};const cells={};
  c.setValue=async(id,k,v)=>{cells[k]=v;};
  const widget=new HomeWidget(app,()=>desk,()=>now,()=>opens++,e=>assert.fail(e.message),recording);
  t.after(()=>widget.close());app.emit('startWidgetInitialized',{getByName:()=>c});await widget.refresh();
  c.emit('action',{spawnId:4});assert.equal(opens,1);
  assert.equal(typeof widget.setLockOnTap,'function','missing opt-in widget action');
  widget.setLockOnTap(true);await widget.refresh();
  assert.equal(new Recording(folder,folder).widgetLocksOnTap(),true);
  assert.equal(cells.TextRecordings,'Tap to save');
  c.emit('action',{spawnId:4});await widget.refresh();assert.equal(opens,1);
  const req=recording.intent().widgetLock;assert.equal(req.volumeToken,token);assert.equal(req.atUs,now*1000);
  assert.equal(cells.TextRecordings,'Locking recording');
  c.emit('action',{spawnId:4});assert.deepEqual(recording.intent().widgetLock,req);
  desk.widgetLockResult={id:req.id,state:'protected'};await widget.refresh();
  assert.equal(cells.Title,'Recording locked');assert.equal(cells.TextRecordings,'30s before + 30s after');
  now+=15000;desk.heartbeatMonotonicUs=now*1000;desk.recordingEnabled=false;desk.state='Stopped';desk.activeId=null;
  c.emit('action',{spawnId:4});await widget.refresh();assert.deepEqual(recording.intent().widgetLock,req);
  assert.equal(cells.Title,'Paused');assert.match(cells.TextRecordings,/unavailable/i);
  widget.setLockOnTap(false);assert.equal(new Recording(folder,folder).widgetLocksOnTap(),false);
  c.emit('action',{spawnId:4});assert.equal(opens,2);
});

test('About exposes and persists the action used by the next widget tap',async t=>{
  const folder=temp(t),recording=new Recording(folder,folder),app=new EventEmitter(),rhmi=new EventEmitter(),components=new Map();
  const widget=new HomeWidget(app,()=>({}),()=>0,()=>{},e=>assert.fail(e.message),recording);
  t.after(()=>widget.close());
  rhmi.getByName=name=>{
    if(!components.has(name)){
      const component=new EventEmitter();component.setValue=async(i,k,s)=>{component.text=s;};
      components.set(name,component);
    }
    return components.get(name);
  };
  rhmi.mapEntryState=async()=>{};
  const {UI}=require('../idrive/src/native-ui');
  const ui=new UI({rhmi,recording,homeWidget:widget});await ui.initialize();
  ui.nativePage='ABOUT';ui.visible=true;ui.page='settings';
  await ui.paint();const option=components.get('ABOUT_WIDGET_TAP');
  assert.equal(option.text,'Widget tap: Open app');
  option.emit('action');await ui.render();assert.equal(option.text,'Widget tap: Lock recording');
  assert.equal(recording.widgetLocksOnTap(),true);
  option.emit('action');await ui.render();assert.equal(option.text,'Widget tap: Open app');
  const desc=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json').containers['600'].components;
  assert.equal(desc['606'].name,'ABOUT_WIDGET_TAP');assert.equal(desc['605'].name,'ABOUT_FORGET');
});

test('a widget press through the real control file protects a captured clip, acknowledges persistence, and keeps recording',async t=>{
  const main=require('../recorder/files/main'),{nowUs}=require('../recorder/files/recorder');
  const {Telemetry}=require('../recorder/files/telemetry'), original=Telemetry.prototype.connect;
  const io=require('../recorder/files/io'),chown=io.fchown;
  // On the head unit the privileged service assigns the OAP application's group.
  // The macOS developer account can only assign its own groups to fixture files.
  if(!process.getgroups().includes(process.getuid()))io.fchown=(fd,uid,gid)=>chown(fd,uid,gid===process.getuid()?process.getgid():gid);
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-service-'))),ram=path.join(root,'ram'),prefs=path.join(root,'prefs'),media=path.join(root,'media'),drive=path.join(media,'USB'),hw=path.join(root,'hardware.json');
  fs.mkdirSync(drive,{recursive:true});fs.writeFileSync(hw,JSON.stringify({uid:process.getuid(),hardwareTest:true,adapterVerified:true}));
  const captures=[];let timer,service,widget;
  function child(){
    const c=new EventEmitter();c.exitCode=null;c.signalCode=null;c.stdin=new EventEmitter();
    c.stdin.write=()=>true;c.stdin.end=()=>{};c.stdout=new EventEmitter();c.stderr=new EventEmitter();
    c.kill=signal=>{c.signalCode=signal;c.emit('exit',0,signal);};return c;
  }
  async function until(fn,label){
    const end=Date.now()+9000;
    while(!fn()){assert.ok(Date.now()<end,label);await new Promise(done=>setTimeout(done,25));}
  }
  Telemetry.prototype.connect=()=>Promise.resolve();
  t.after(async()=>{clearInterval(timer);if(widget)widget.close();try{if(service)await service.stop();}finally{Telemetry.prototype.connect=original;io.fchown=chown;fs.rmSync(root,{recursive:true,force:true});}});
  const backup={status:()=>({configured:false}),cancel(){},start(){},close:async()=>{},withLibraryMutation:fn=>fn()};
  service=await main.start({root:path.resolve(__dirname,'../recorder/files'),configFile:hw,ramRoot:ram,preferencesRoot:prefs,cacheDir:path.join(root,'cache'),backup,
    usbAdapters:{mediaRoot:media,readMounts:()=>'/dev/fake '+drive+' vfat rw 0 0',deviceIdentity:()=>'widget-drive',linkSpeed:()=>480,space:async()=>({total:1e9,used:0,free:1e9}),remount:false},
    spawnCamera:child,spawnMirror:child,spawnPerception:child,spawnReceiver:()=>{const c=child();captures.push(c);return c;}});
  const recording=new Recording(ram,path.join(prefs,String(process.getuid())));recording.update({continuous:true});
  await until(()=>captures.length,'capture did not start');
  const p=Buffer.alloc(22);p.write('CAMP');p.writeUInt32LE(14,4);p[8]=128;p[9]=224;p.writeUInt16BE(1,10);p.writeUInt32BE(1,12);p.writeUInt32BE(1,16);p[20]=101;p[21]=136;
  // A recording must contain SPS, PPS and a picture before it can be locked.
  let seq=0;timer=setInterval(()=>{
    p.writeUInt16BE(++seq&65535,10);p.writeUInt32BE(seq*3000,12);
    p[20]=seq===1?103:seq===2?104:101;p[21]=seq&255;
    captures[captures.length-1].stdout.emit('data',Buffer.from(p));
  },35);
  await until(()=>{const d=recording.read();return d.state==='Recording' && (d.metrics||{}).lastVideoWriteMonotonicUs>0;},'no fresh USB write');
  const clip=recording.read().activeId, app=new EventEmitter(),c=new EventEmitter(),cells={};
  widget=new HomeWidget(app,()=>recording.read(),()=>nowUs()/1000,()=>assert.fail('widget opened menu'),e=>assert.fail(e.message),recording);
  c.spawnedInstances={2:{widgetSize:1}};c.setValue=async(id,k,v)=>{cells[k]=v;};
  app.emit('startWidgetInitialized',{getByName:()=>c});widget.setLockOnTap(true);
  c.emit('action',{spawnId:2});c.emit('action',{spawnId:2});const command=recording.intent().widgetLock;
  await until(()=>{const r=recording.read().widgetLockResult;return r&&r.id===command.id&&r.state==='protected';},'recorder did not confirm lock');
  await widget.refresh();assert.equal(cells.Title,'Recording locked');assert.equal(cells.TextRecordings,'30s before + 30s after');
  const journal=()=>JSON.parse(fs.readFileSync(path.join(drive,'BimmerVision','horn-lock-windows.json')));
  assert.equal(journal().windows.length,1);assert.equal(journal().windows[0].widgetRequestId,command.id);
  assert.equal(journal().windows[0].startUs,command.atUs-30000000);
  assert.equal(journal().windows[0].endUs,command.atUs+30000000);assert.deepEqual(journal().sources,{});
  assert.equal(recording.read().activeId,clip);assert.equal(recording.intent().continuous,true);
  for(const bad of [{atUs:nowUs()-7000000},{volumeToken:'wrong-volume'}]){
    const id=require('node:crypto').randomBytes(16).toString('hex');
    recording.update({widgetLock:{...command,id,...bad}});
    await until(()=>{const r=recording.read().widgetLockResult;return r&&r.id===id&&r.state==='unavailable';},'invalid request accepted or ignored');
  }
  assert.equal(journal().windows.length,1);
  recording.update({continuous:false});
  const manifest=path.join(drive,'BimmerVision',clip,'manifest.json');
  await until(()=>fs.existsSync(manifest),'clip did not finalize');assert.equal(JSON.parse(fs.readFileSync(manifest)).locked,true);
  clearInterval(timer);widget.close();await service.stop();service=null;
});

test('a reopened widget displays a recent durable confirmation and expires it',()=>{
  const widget=new HomeWidget(new EventEmitter(),()=>null,()=>0,()=>{},()=>{});
  try {
    widget.lockOnTap=true;
    const at=150000,desk={state:'Recording',activeId:'clip',drive:{free:5,total:10},recordingEnabled:true,
      heartbeatMonotonicUs:at*1000,metrics:{lastVideoWriteMonotonicUs:at*1000}};
    for(const state of ['pending','unavailable','unconfirmed']){
      desk.widgetLockResult={state,confirmedAtUs:at*1000};
      assert.equal(widget.display(desk,at).window,undefined);
    }
    desk.widgetLockResult={state:'protected',confirmedAtUs:at*1000};
    assert.equal(widget.display(desk,at+1000).window,'30s before + 30s after');
    assert.equal(widget.display(desk,at+11000).window,undefined);
  } finally {widget.close();}
});
