'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os');
const {EventEmitter} = require('node:events');
const application = path.resolve(process.env.BV_TEST_APP_ROOT || path.join(__dirname,'../idrive'));
const widgetRoot = path.join(application,'rhmiDataStartWidget');
const load = () => require(path.join(application,'src/home-widget'));
const now = 21000;
const snapshot = {
  state:'Recording', activeId:'clip', heartbeatMonotonicUs:20500000, recordingEnabled:true,
  metrics:{lastVideoWriteMonotonicUs:20200000}, drive:{free:28*2**30,total:64*2**30}
};

test('the installable app declares its own BimmerVision StartWidget and resolves the BMW picker assets',()=>{
  const manifest = path.join(widgetRoot,'application.json');
  assert.ok(fs.existsSync(manifest),'missing native StartWidget descriptor');
  const m = JSON.parse(fs.readFileSync(manifest)).application, ui = m.uiDescriptions[0];
  assert.equal(m.type,'StartWidget');
  assert.notEqual(m.uuid,JSON.parse(fs.readFileSync(path.join(application,'rhmiData/application.json'))).application.uuid);
  assert.deepEqual(ui.hmi,['ID7']);
  const xml = fs.readFileSync(path.join(widgetRoot,ui.applicationFilePath),'utf8');
  const c = JSON.parse(fs.readFileSync(path.join(widgetRoot,ui.uiDescriptionFilePath))).containers['500'].components['501'];
  assert.match(xml,/<component id="501" type="startWidget">/);
  assert.ok(xml.includes(m.uuid)); assert.equal(c.properties.UUID.value,m.uuid);
  assert.equal(c.cells.Widget.value,'LT_Table_OnlineApps_DriveRecorderWidget'); assert.equal(c.name,'BIMMERVISION_WIDGET');
  const v = m.variantGroups[0];
  for(const language of ['en_GB','en_US']){
    assert.equal(JSON.parse(fs.readFileSync(path.join(widgetRoot,v.stringsPath,language+'.json')))[c.cells.SelectionName.value],'BimmerVision');
  }
  assert.equal(fs.readFileSync(path.join(widgetRoot,v.resourcesPath,c.cells.SelectionIcon.value)).readUInt32BE(0),0x89504e47);
});

test('recorder status and the selected USB reflect recent writes, pauses, and missing storage',()=>{
  const {summary} = load();
  assert.deepEqual(summary(snapshot,now),{status:'Recording',space:'30.1 GB free of 68.7 GB',percent:44});
  assert.equal(summary({...snapshot,metrics:{}},now).status,'Video writes stalled');
  assert.equal(summary({...snapshot,heartbeatMonotonicUs:100},now).space,'USB space unknown');
  assert.equal(summary({...snapshot,metrics:{lastVideoWriteMonotonicUs:15000000}},now).status,'Video writes stalled');
  assert.equal(summary({...snapshot,recordingPausedForBackup:true},now).status,'Paused for backup');
  const asleep={...snapshot,recordingPausedForSleep:true,activeId:null,state:'Recording asleep'};
  assert.equal(summary(asleep,now).status,'Recording asleep');
  assert.equal(summary({...asleep,finalizing:true},now).status,'Saving recording');
  assert.equal(summary({...snapshot,recordingEnabled:false,activeId:null,state:'Stopped'},now).status,'Paused');
  assert.equal(summary({...snapshot,finalizing:true},now).status,'Saving recording');
  assert.equal(summary({...snapshot,drive:null,drives:[{},{}]},now).space,'Select a USB drive');
  assert.equal(summary({...snapshot,drive:null},now).space,'No USB connected');
  assert.deepEqual(summary({...snapshot,state:'Storage full',drive:{free:0,total:64*2**30}},now),{status:'Storage full',space:'0.0 GB free of 68.7 GB',percent:0});
  assert.equal(summary({...snapshot,drive:{free:null,total:64}},now).space,'USB space unknown');
});

test('independent home tiles refresh, resize, stop while hidden, and open the app only on tap',async t=>{
  const {HomeWidget} = load(), app = new EventEmitter(), c = new EventEmitter();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const cells = new Map();let reads=0,taps=0,desk=snapshot;
  const bundle={resourceFolder:folder,createResourceHandles:async names=>{for(const n of names)assert.ok(fs.existsSync(path.resolve(folder,n)));},getResourceHandle:n=>n,destroyResourceHandles:async()=>{}};
  c.getResourceBundle=()=>bundle;
  c.setValue=async(id,key,value)=>cells.set(id+':'+key,value);
  c.spawnedInstances={2:{widgetSize:1},3:{widgetSize:2}};
  const runtime=new HomeWidget(app,()=>{reads++;return desk;},()=>now,()=>taps++,e=>assert.fail(e.message));
  t.after(()=>runtime.close());
  app.emit('startWidgetInitialized',{getByName:n=>n==='BIMMERVISION_WIDGET'&&c});
  await runtime.refresh();
  assert.equal(cells.get('2:Title'),'BimmerVision'); assert.equal(cells.get('2:TextRecordings'),'Recording');
  assert.equal(cells.get('2:TextCam'),'30.1 / 68.7 GB free');
  const img=cells.get('3:BackgroundImage1');assert.ok(img);
  const png=fs.readFileSync(path.resolve(folder,img));assert.equal(png.readUInt32BE(16),384);assert.equal(png.readUInt32BE(20),256);
  assert.equal(taps,0);
  c.emit('visible',{spawnId:2,visible:false});c.emit('visible',{spawnId:3,visible:false});
  const prior=reads;await runtime.refresh();assert.equal(reads,prior);
  desk={...snapshot,drive:null};
  c.emit('visible',{spawnId:3,visible:true});c.emit('resize',{spawnId:3,widgetSize:1});await runtime.refresh();
  assert.equal(cells.get('3:TextCam'),'No USB connected');
  c.emit('action',{spawnId:3});assert.equal(taps,1);
  c.emit('destroyed',{spawnId:3});runtime.close();c.emit('action',{spawnId:2});assert.equal(taps,1);
});

test('widget-only startup acknowledges MainApp, defers opening until tapped, and survives delayed menu RHMI',async t=>{
  const app = new EventEmitter(), c = new EventEmitter(), components = new Map();
  let acknowledgements=0, opens=0;
  c.spawnedInstances={7:{widgetSize:1}};c.setValue=async()=>{};
  app.start=async()=>{app.emit('startWidgetInitialized',{getByName:()=>c});};
  app.initialized=async()=>{acknowledgements++;};
  const runtime=await require(path.join(application,'src/app')).start({
    app,recording:{read:()=>snapshot,intent:()=>({continuous:true}),update:()=>{}},
    display:{hide(){}},nowMs:()=>now,log:e=>assert.fail(String(e))
  });
  t.after(runtime.close);
  assert.equal(acknowledgements,1);assert.equal(opens,0);
  c.emit('action',{spawnId:7});
  const menu=new EventEmitter();
  menu.getByName=name=>{
    if(!components.has(name)) components.set(name,new EventEmitter());
    return components.get(name);
  };
  menu.mapEntryState=async()=>{};menu.openEntryState=async()=>{opens++;};menu.openState=async()=>{};
  app.rhmiApplication=menu;
  for(let i=0; i<24 && !opens; i++) await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(opens,1);assert.equal(acknowledgements,1);
});

test('MainApp creation snapshot and live widget events reach the placed tile on older SDKs',async t=>{
  const {HomeWidget}=load(),app=new EventEmitter(),c=new EventEmitter();
  const rhmi={getById:id=>id===501&&c,getByName:()=>c};
  c.spawnedInstances={};c.setValue=async()=>{};
  c.parseUserEvent=e=>c.emit(e.type,e);
  let tapped=0;
  const original=app._createStartWidgetRhmiApplication=async function(){
    this.startWidgetRhmiApplication=rhmi;
    this.emit('startWidgetInitialized',rhmi);
  };
  const widget=new HomeWidget(app,()=>snapshot,()=>now,()=>tapped++,e=>assert.fail(e.message));
  t.after(()=>widget.close());
  function deliver(cfg){return app._createStartWidgetRhmiApplication({configData:JSON.stringify(cfg)});}
  await deliver({command:'CREATE_START_WIDGET_RHMI_APP',components:{501:{4:{widgetSize:1}}},events:[
    {type:'created',componentId:501,spawnId:4},{type:'action',componentId:501,spawnId:4}
  ]});
  assert.equal(tapped,1);assert.equal(widget.instances.get(4).size,1);
  await deliver({command:'SEND_EVENTS',rhmiEvents:{501:[{type:'action',spawnId:4},{type:'destroyed',spawnId:4}]}});
  assert.equal(tapped,2);assert.equal(widget.instances.size,0);
  widget.close();assert.equal(app._createStartWidgetRhmiApplication,original);
});

test('only the two installed widget image files become writable for the app',async t=>{
  const {prepareQrResource}=require('../recorder/files/main');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-perms-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const uid=process.getuid(),folder=path.join(root,'oap_'+uid,'rhmiDataStartWidget/resources');
  fs.mkdirSync(folder,{recursive:true});
  for(const name of ['bv-widget-0.png','bv-widget-1.png','bimmervision2.png'])fs.writeFileSync(path.join(folder,name),'art',{mode:0o444});
  await prepareQrResource(uid,root);
  assert.equal(fs.statSync(path.join(folder,'bv-widget-0.png')).mode & 0o777,0o644);
  assert.equal(fs.statSync(path.join(folder,'bv-widget-1.png')).mode & 0o777,0o644);
  assert.equal(fs.statSync(path.join(folder,'bimmervision2.png')).mode & 0o777,0o444);
});

test('specific failures and quality warnings remain visible alongside a lock result',()=>{
  const {HomeWidget,summary}=load(), widget=new HomeWidget(new EventEmitter(),()=>snapshot,()=>now,()=>{},()=>{});
  try {
    widget.lockOnTap=true;widget.lockRequest={message:'Recording locked',until:now+1000};
    const errorDesk={...snapshot,finalizing:true,state:'Drive unavailable',error:'USB disconnected during save'};
    const fault=widget.display(errorDesk,now);
    assert.equal(fault.status,'USB unavailable');assert.match(fault.detail,/disconnected/i);
    const quality=widget.display({...snapshot,storageWarning:'Frames dropped · slow USB writes'},now);
    assert.equal(quality.status,'Recording');assert.match(quality.detail,/dropped/i);
    assert.doesNotMatch(quality.detail,/slow USB/i);
    assert.equal(quality.action,'Recording locked');
    assert.equal(summary({...snapshot,drive:{free:101,total:100}},now).space,'USB space unknown');
    assert.equal(summary({...snapshot,drive:{free:1e9}},now).space,'1.0 GB free');
  } finally {widget.close();}
});

test('widget uses the live buffer level even between recorder warning updates',()=>{
  const {summary}=load();
  const desk={...snapshot,metrics:{...snapshot.metrics,queueLimit:64000000,queuedBytes:48000000}};
  assert.match(summary(desk,now).detail||'',/buffer nearly full/i);
  desk.metrics.queuedBytes=8000;
  desk.storageWarning='Recording writes are falling behind.';
  assert.equal(summary(desk,now).detail,undefined);
  desk.storageWarning='USB almost full';
  assert.equal(summary(desk,now).detail,'USB almost full');
});

test('recording blinks only the red pixels using two existing large-widget handles',async t=>{
  const {HomeWidget}=load(),app=new EventEmitter(),c=new EventEmitter();
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-blink-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  let desk=snapshot,reads=0,creates=0,nextHandle=0,failures=[];
  const values=[],images=new Map(),bundle={resourceFolder:folder,resourceTable:Object.fromEntries(["idle","recording","phone","phone-recording"].map((state,i)=>["bv-indicator-"+state+".png",100+i])),
    createResourceHandles:async names=>{for(const name of names){
      assert.equal(bundle.resourceTable[name],undefined);
      const h=++nextHandle;bundle.resourceTable[name]=h;images.set(h,fs.readFileSync(path.join(folder,name)));creates++;
    }},
    getResourceHandle:name=>bundle.resourceTable[name],
    destroyResourceHandles:async names=>{for(const name of names)delete bundle.resourceTable[name];}
  };
  c.getResourceBundle=()=>bundle;c.setValue=async(id,key,value)=>values.push({id,key,value});
  c.spawnedInstances={2:{widgetSize:1},3:{widgetSize:2},4:{widgetSize:2}};
  const w=new HomeWidget(app,()=>{reads++;return desk;},()=>now,()=>{},e=>failures.push(e));
  t.after(()=>w.close());app.emit('startWidgetInitialized',{getByName:()=>c});await w.refresh();
  const first=values.filter(v=>v.id===3&&v.key==='BackgroundImage1').at(-1).value;
  assert.equal(creates,2);const beforeRead=reads;
  values.length=0;await w.blink();await w.blink();
  assert.deepEqual(values.map(v=>[v.id,v.key]),[[2,'IconDR'],[2,'BackgroundImage1'],[3,'BackgroundImage1'],[4,'BackgroundImage1'],[2,'IconDR'],[2,'BackgroundImage1'],[3,'BackgroundImage1'],[4,'BackgroundImage1']]);
  const second=values.find(v=>v.id===3).value;
  assert.notEqual(second,first);assert.equal(values.filter(v=>v.id===3)[1].value,first);
  function rgb(h){const png=images.get(h);let offset=8,idat=[];while(offset<png.length){
    const n=png.readUInt32BE(offset);if(png.toString('ascii',offset+4,offset+8)==='IDAT')idat.push(png.subarray(offset+8,offset+8+n));offset+=n+12;
  }return require('node:zlib').inflateSync(Buffer.concat(idat));}
  const lit=rgb(first),dark=rgb(second);let changed=0;
  for(let y=0;y<256;y++)for(let x=0;x<384;x++){
    const i=y*(384*3+1)+1+x*3;
    if(!lit.subarray(i,i+3).equals(dark.subarray(i,i+3))){changed++;assert.ok(x>=56&&x<=78&&y>=74&&y<=96);assert.ok(lit[i]>215&&lit[i+1]<115);}
  }
  assert.equal(changed,377);assert.equal(creates,2);assert.equal(reads,beforeRead);
  await w.refresh();assert.equal(creates,2);
  for(const id of [3,4])c.emit('visible',{spawnId:id,visible:false});await w.refresh();
  values.length=0;await w.blink();assert.deepEqual(values.map(v=>[v.id,v.key]),[[2,'IconDR'],[2,'BackgroundImage1']]);assert.ok(w.blinkTimer);
  c.emit('visible',{spawnId:2,visible:false});await w.refresh();
  const allHidden=reads;await w.refresh();assert.equal(reads,allHidden);
  desk={...snapshot,state:'Storage full'};
  c.emit('visible',{spawnId:3,visible:true});await w.refresh();assert.equal(w.blinkTimer,null);
  assert.ok(Object.keys(bundle.resourceTable).filter(k=>k.startsWith("bv-widget-")).length<=2);values.length=0;await w.blink();assert.deepEqual(values,[]);assert.deepEqual(failures,[]);
});

test('hiding a tile during native registration skips the remaining picture and stops polling',async t=>{
  const {HomeWidget}=load(),app=new EventEmitter(),c=new EventEmitter();
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-hide-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  let registered,complete,writes=0;
  const registering=new Promise(resolve=>{registered=resolve;});
  const bundle={resourceFolder:folder,resourceTable:{},createResourceHandles:()=>{registered();return new Promise(resolve=>{complete=resolve;});},
    getResourceHandle:()=>42};
  c.spawnedInstances={3:{widgetSize:2}};c.getResourceBundle=()=>bundle;c.setValue=async()=>{writes++;};
  const w=new HomeWidget(app,()=>snapshot,()=>now,()=>{},e=>assert.fail(e.message));t.after(()=>w.close());
  app.emit('startWidgetInitialized',{getByName:()=>c});await registering;
  c.emit('visible',{spawnId:3,visible:false});complete();await w.refresh();
  assert.deepEqual(fs.readdirSync(folder),['bv-widget-0.png']);
  assert.equal(writes,0);assert.equal(w.timer,null);assert.equal(w.blinkTimer,null);
});

test('a failed image update shows the live error, and recovery restores the cached preceding status',async t=>{
  const {HomeWidget}=load(),app=new EventEmitter(),c=new EventEmitter(),cells={};
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'bv-widget-fallback-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  let desk=snapshot,refuse=false,errors=0;
  const bundle={resourceFolder:folder,resourceTable:{},
    createResourceHandles:async names=>{if(refuse)throw Error('resource busy');bundle.resourceTable[names[0]]=names[0]==='bv-widget-0.png'?24:25;},
    destroyResourceHandles:async names=>{delete bundle.resourceTable[names[0]];},getResourceHandle:n=>bundle.resourceTable[n]};
  c.spawnedInstances={8:{widgetSize:2}};c.getResourceBundle=()=>bundle;c.setValue=async(id,k,v)=>{cells[k]=v;};
  const w=new HomeWidget(app,()=>desk,()=>now,()=>{},()=>{errors++;});t.after(()=>w.close());
  app.emit('startWidgetInitialized',{getByName:()=>c});await w.refresh();assert.equal(cells.background,true);
  refuse=true;desk={...snapshot,state:'Storage full'};await w.refresh();
  assert.equal(cells.TextRecordings,'Storage full');assert.equal(cells.background,false);assert.equal(w.blinkTimer,null);assert.ok(errors);
  refuse=false;desk=snapshot;await w.refresh();assert.equal(cells.background,true);assert.equal(cells.TextRecordings,'');
  assert.equal(w.blinkTimer!==null,true);await w.blink();
  assert.ok(Object.values(bundle.resourceTable).includes(cells.BackgroundImage1),'native cell must have a live image handle');
});

test('local reader failures show their cause while historical errors expire with the heartbeat',()=>{
  const {summary}=load();
  assert.match(summary({state:'Recorder unavailable',error:'Invalid recorder data',drives:[]},now).detail,/Invalid recorder data/);
  assert.equal(summary({...snapshot,heartbeatMonotonicUs:100,error:'An old error'},now).detail,undefined);
});

test('compact native recorder icon blinks, keeps the connected phone visible, and stops on pause',async t=>{
 const {HomeWidget}=load(),app=new EventEmitter(),c=new EventEmitter(),cells={};
 let desk={...snapshot,transfer:{on:true,paired:true,phoneConnected:true}},reads=0;
 c.spawnedInstances={0:{widgetSize:1}};
 c.setValue=async(id,k,value,type)=>{cells[k]=[value,type];};
 const widget=new HomeWidget(app,()=>{reads++;return desk;},()=>now,()=>{},e=>assert.fail(e.message));
 t.after(()=>widget.close());app.emit('startWidgetInitialized',{getByName:()=>c});await widget.refresh();
 assert.deepEqual(cells.IconDR,['bv-indicator-phone-recording.png','ResourceId']);
 const before=reads;await widget.blink();assert.deepEqual(cells.IconDR,['bv-indicator-phone.png','ResourceId']);
 await widget.blink();assert.equal(cells.IconDR[0],'bv-indicator-phone-recording.png');assert.equal(reads,before);
 desk={...desk,recordingEnabled:false};await widget.refresh();assert.equal(cells.IconDR[0],'bv-indicator-phone.png');assert.equal(widget.blinkTimer,null);
 desk.transfer={on:true,paired:true,phoneConnected:false};await widget.refresh();assert.equal(cells.IconDR[0],'bv-indicator-idle.png');
});
