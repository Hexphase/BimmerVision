'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {allowed}=require('../recorder/files/parked-playback');
const t=3000000, gear={park:true,at:t};
const stopped={telemetry:{speed:{valid:true,value:0,atUs:t}},drive:{},recordingEnabled:false};
test('playback needs fresh zero speed and paused capture regardless of gear or unrelated writes',()=>{
 assert.equal(allowed(stopped,gear,t),true);
 for(const g of [null,{park:false,at:t},{park:true,at:t-2000001},{park:true,at:t+1}])
   assert.equal(allowed({...stopped,writeInProgress:true},g,t),true);
 for(const patch of [{recordingEnabled:true},{recordingEnabled:undefined},{testingSpeed:true},{finalizing:true},{drive:null},{activeId:'writing'},
   {telemetry:{speed:{valid:true,value:.1,atUs:t}}},{telemetry:{speed:{valid:true,value:0,atUs:0}}}])
   assert.equal(allowed(Object.assign({},stopped,patch),gear,t),false);
});

test('gallery binds ten direct recording buttons and resolves the selected page',async()=>{
 const schema=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json');
 const widgets=Object.values(schema.containers['800'].components);
 const rows=widgets.filter(c=>c.name.startsWith('PLAY_CLIP_'));
 assert.equal(rows.length,10);
 assert.ok(rows.every(c=>c.type==='button'));
 assert.ok(widgets.every(c=>c.type!=='dropDownMenu'));
 const events=new Map();
 const owner={visible:true,nativePage:'PARKED_RECORDINGS',component:name=>name,
   listen:(name,event,fn)=>events.set(name+event,fn),desk:()=>({parkedPlayback:{ready:true}}),render:()=>{}};
 const gallery=new (require('../idrive/src/parked-recordings').ParkedRecordings)(owner);
 gallery.clips=Array.from({length:12},(_,id)=>({id}));
 gallery.page=0;gallery.active=true;gallery.play=()=>{};gallery.bind();
 events.get('PLAY_OLDERaction')();
 events.get('PLAY_CLIP_2action')();
 assert.equal(gallery.clip,undefined);
 events.get('PLAY_CLIP_1action')();
 assert.equal(gallery.clip.id,11);
});

test('camera taps follow the fitted grid and ignore the surrounding margins',()=>{
 const {tileAt}=require('../idrive/src/embedded-playback');
 const box={w:1796,h:632};
 assert.deepEqual([[630,120],[1000,120],[630,400],[1000,400],[100,200],[630,570]]
   .map(([x,y])=>tileAt(box,x,y)),[0,1,2,3,null,null]);
});

test('playback uses the dashboard date across midnight and falls back to the live car offset for older clips',()=>{
 const {date}=require('../idrive/src/parked-recordings');
 const clip={startedAt:'2026-11-27T00:00:00Z',startMonotonicUs:1000000,clock:{utcOffsetMinutes:0}};
 assert.match(date(clip,null,-360),/Nov 26, 2026.*6:00 PM/);
 clip.clock.displayAnchors=[{sampleUs:2000000,wallMs:Date.UTC(2026,10,26,19,0,1)}];
 assert.match(date(clip,null,-360),/Nov 26, 2026.*7:00 PM/);
});

test('controller click toggles once and rotary detents seek without hiding the paused picture',async()=>{
 const {ParkedRecordings}=require('../idrive/src/parked-recordings');
 const owner={visible:true,nativePage:'PARKED_VIDEO',desk:()=>({parkedPlayback:{key:'playing',position:31}})};
 const player=new ParkedRecordings(owner);
 player.active=true;player.clip={duration:120};player.key='playing';player.beat=()=>{};
 player.hide=()=>assert.fail('a seek hid the current picture');
 const frames=[];
 player.display.embed={w:1200,h:480};player.display.boundFile='current';
 player.display.send=(op,frame)=>{assert.equal(op,7);frames.push(frame)};
 player.display.onDial(4,102,0);
 player.display.onDial(5,102,1);
 player.display.onDial(5,102,1);
 assert.equal(player.paused,true);
 player.display.onDial(6,103,0);
 player.display.onDial(7,104,0);
 assert.equal(frames.length,3);
 assert.notDeepEqual(frames[1],frames[2]);
 assert.equal(player.dialTarget,41);
 assert.equal(player.key,'playing');
 await new Promise(resolve=>setTimeout(resolve,220));
 assert.equal(player.seek,41);
 assert.equal(player.paused,true);
});

test('Options uses the highlighted recording and freezes its identity until Delete is confirmed',async()=>{
 const {ParkedRecordings}=require('../idrive/src/parked-recordings');
 const events=new Map(),commands=[];
 const owner={visible:true,nativePage:'PARKED_RECORDINGS',desk:()=>({volumeToken:'usb',recordingsAvailable:true}),
   update:patch=>commands.push(patch),component:n=>n,listen:(n,e,f)=>events.set(n+e,f),render:async()=>{}};
 const p=new ParkedRecordings(owner);
 p.clips=[{id:'first'},{id:'second'}];p.page=0;p.volume='usb';p.active=true;p.bind();
 events.get('PLAY_CLIP_1focus')({value:'true'});
 events.get('LIST_DELETEaction')();
 assert.equal(commands.length,0);
 events.get('PLAY_CLIP_0focus')({value:1});
 events.get('CLIP_CONFIRMaction')();
 assert.equal(commands[0].driveCommand.clipId,'second');
 assert.equal(commands[0].driveCommand.action,'deleteClip');
 p.finishAction({id:p.pending.id,ok:true});
 assert.deepEqual(p.clips.map(c=>c.id),['first']);
});

test('clip commands reject stale USB or unavailable playback conditions and act on only one clip',async()=>{
 const {RecordedDrives}=require('../recorder/files/recorded-drives');
 const calls=[],library={id:id=>id,setLocked:async(id,on)=>calls.push([id,on]),remove:async id=>calls.push([id])};
 let eligible=false;
 const r=new RecordedDrives({context:()=>({library,volumeToken:'usb'}),prepareClip:async()=>{},canEditClip:()=>eligible,mutate:fn=>fn()});
 await r.command(null);
 const base={volumeToken:'usb',clipId:'test-clip',action:'lockClip',locked:true};
 await r.command({...base,id:'one'});
 assert.equal(r.clipResult.ok,false);
 eligible=true;
 await r.command({...base,id:'two',volumeToken:'previous'});
 assert.equal(r.clipResult.ok,false);
 await r.command({...base,id:'three'});
 await r.command({...base,id:'three'});
 assert.deepEqual(calls,[['test-clip',true]]);
 await r.command({...base,id:'four',action:'deleteClip'});
 assert.deepEqual(calls,[['test-clip',true],['test-clip']]);
});

function playingGallery(){
 const {ParkedRecordings}=require('../idrive/src/parked-recordings');
 const events=new Map(),labels={},commands=[],file='/dev/shm/mgu-video-bv-'+ 'a'.repeat(24)+'.frame';
 const desk={volumeToken:'usb',drive:{},recordingsAvailable:true,recordingEnabled:false,
   heartbeatMonotonicUs:Number(process.hrtime.bigint()/1000n),
   parkedPlayback:{key:'a'.repeat(24),position:12,file,quad:true}};
 const owner={visible:true,nativePage:'PARKED_VIDEO',desk:()=>desk,update:patch=>commands.push(patch),
   component:name=>({name,setValue:async(row,cell,value)=>{labels[name]=value},setStepValue:async()=>{}}),
   listen:(c,e,f)=>events.set(c.name+e,f),report:e=>{throw e},
   openNativePage:async(_,page)=>{owner.nativePage=page},render:async()=>{}};
 const p=new ParkedRecordings(owner);
 p.active=true;p.volume='usb';p.page=0;p.key=desk.parkedPlayback.key;p.seek=0;p.paused=false;
 p.clips=[{id:'highlighted',duration:120,locked:false},{id:'playing',duration:120,locked:false}];
 p.highlight=p.clips[0];p.clip=p.clips[1];p.bind();
 Object.assign(p.display,{embed:{w:1200,h:480},offerEmbed:true,boundFile:file,connect:async()=>{},send:()=>{}});
 return {p,desk,events,labels,commands,owner};
}

test('tapping the player padlock protects the displayed recording and confirms the service result in place',async()=>{
 const {p,desk,commands,owner,labels}=playingGallery();
 const tap=()=>p.display.onTouch(3,1126,432);
 await p.render();
 const unlockedFrame=p.display.lastVideoFrame;
 tap();tap();
 assert.equal(commands.filter(c=>c.driveCommand).length,1);
 const cmd=commands.find(c=>c.driveCommand).driveCommand;
 assert.equal(cmd.action,'lockClip');assert.equal(cmd.clipId,'playing');
 assert.equal(cmd.locked,true);assert.equal(cmd.volumeToken,'usb');assert.equal(cmd.playbackKey,desk.parkedPlayback.key);
 assert.equal(p.clip.locked,false);
 desk.clipResult={id:'older',ok:true};
 await p.render();
 assert.equal(p.clip.locked,false);assert.equal(owner.nativePage,'PARKED_VIDEO');
 assert.doesNotMatch(labels.VIDEO_TITLE,/recording locked/i);
 desk.clipResult={id:cmd.id,ok:true};
 await p.render();
 assert.equal(p.clip.locked,true);assert.equal(p.clips[0].locked,false);
 assert.match(labels.VIDEO_TITLE,/recording locked/i);
 assert.notDeepEqual(p.display.lastVideoFrame,unlockedFrame);
 assert.equal(p.key,desk.parkedPlayback.key);assert.equal(owner.nativePage,'PARKED_VIDEO');
 tap();
 assert.equal(commands.filter(c=>c.driveCommand).length,1);
});

test('player Options respects the current frame, playback availability and USB identity',async()=>{
 const {p,desk,commands,events,labels,owner}=playingGallery();
 const select=()=>events.get('VIDEO_LOCKaction')();
 const playing=p.clip,frameKey=p.key;
 p.clip=null;select();p.clip=playing;
 p.key='seek-in-flight';select();p.key=frameKey;
 desk.volumeToken='replacement';select();desk.volumeToken='usb';
 desk.recordingsAvailable=false;select();desk.recordingsAvailable=true;
 desk.heartbeatMonotonicUs-=2000000;select();desk.heartbeatMonotonicUs=Number(process.hrtime.bigint()/1000n);
 assert.equal(commands.filter(c=>c.driveCommand).length,0);
 select();
 const cmd=commands.find(c=>c.driveCommand).driveCommand;
 assert.equal(cmd.clipId,'playing');assert.equal(cmd.playbackKey,frameKey);
 desk.clipResult={id:cmd.id,ok:false,message:'Recording unavailable.'};
 await p.render();
 assert.equal(p.clip.locked,false);assert.equal(owner.nativePage,'PARKED_VIDEO');
 assert.match(labels.VIDEO_TITLE,/recording unavailable/i);
});

test('the native playback lease permits only its own clip lock and still blocks external readers',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {Library}=require('../recorder/files/library'),{RecordedDrives}=require('../recorder/files/recorded-drives');
 const {ParkedPlayback}=require('../recorder/files/parked-playback');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-player-lock-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const library=new Library(root,{guard:{check:async()=>{}}});
 const [playing,other]=[1,2].map(i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0'));
 for(const id of [playing,other]){
   const dir=path.join(root,id);fs.mkdirSync(dir);
   fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({id,complete:true,locked:false,schemaVersion:1,format:'bvr1',
     startMonotonicUs:1000000,durationSeconds:30,requiresPrevious:id===playing,previousId:id===playing?other:null}));
   fs.writeFileSync(path.join(dir,'capture.bvr'),'video');
 }
 const key='a'.repeat(24),player=new ParkedPlayback(1);
 const decoder=new (require('node:events').EventEmitter)();
 decoder.send=()=>{};
 t.mock.method(require('node:child_process'),'spawn',()=>decoder);
 const openSync=fs.openSync;
 t.mock.method(fs,'openSync',(file,...args)=>openSync(
   typeof file==='string'&&file.startsWith('/dev/shm/mgu-video-bv-')?path.join(root,'video.frame'):file,...args));
 player.key=key;
 await player.start({id:playing,volume:'usb',key,seek:0},library,player.epoch);
 decoder.emit('message',{position:12,quad:true});
 let volume='usb',eligible=true,beforeMutation=()=>{};
 const service=new RecordedDrives({context:()=>({library,volumeToken:volume}),prepareClip:async()=>{},
   playingReader:cmd=>player.lockReader(cmd,library),canEditClip:()=>eligible,
   mutate:fn=>{beforeMutation();return fn()}});
 await service.command(null);
 const base={action:'lockClip',clipId:playing,locked:true,volumeToken:'usb',playbackKey:key};
 const command=async(id,patch)=>{await service.command({...base,...patch,id});return service.clipResult.ok};
 assert.equal(await command('valid'),true);
 assert.equal((await library.manifest(playing)).locked,true);assert.equal((await library.manifest(other)).locked,false);
 assert.equal(await command('wrong-clip',{clipId:other}),false);
 assert.equal(await command('wrong-key',{playbackKey:'b'.repeat(24)}),false);
 const foreign=await library.acquire(playing);
 assert.equal(await command('busy',{locked:false}),false);
 foreign();eligible=false;
 assert.equal(await command('moving',{locked:false}),false);eligible=true;
 beforeMutation=()=>{volume='replacement'};
 assert.equal(await command('swap',{locked:false}),false);
 assert.equal((await library.manifest(playing)).locked,true);
 beforeMutation=()=>{};volume='usb';decoder.emit('close',0);
 const independent=await library.acquire(playing);
 assert.equal(await command('expired-reader',{locked:false}),false);
 independent();
 let releaseQueue,mutationStarted;
 const holding=library.lock(()=>new Promise(resolve=>{releaseQueue=resolve}));
 const queued=new Promise(resolve=>{mutationStarted=resolve});
 beforeMutation=mutationStarted;
 const result=command('queued-swap',{locked:false});
 await queued;volume='replacement';releaseQueue();await holding;
 assert.equal(await result,false);
 assert.equal((await library.manifest(playing)).locked,true);
});

test('leaving the player during lock feedback does not repaint the closed player',async()=>{
 const {p,owner}=playingGallery();
 const component=owner.component;
 owner.component=name=>{
   const c=component(name);
   if(name==='VIDEO_TITLE')c.setValue=async()=>{owner.nativePage='PARKED_RECORDINGS';p.resetClip()};
   return c;
 };
 await p.render();
 assert.equal(p.clip,null);assert.equal(p.display.boundFile,null);
 assert.doesNotMatch(p.note||'',/renderer unavailable/i);
});

for(const [model,base] of [['7','..']]){
 test('iDrive '+model+' locked list paginates filtered IDs, updates after unlock, and restores the original page',async()=>{
  const {ParkedRecordings}=require(base+'/idrive/src/parked-recordings');
  const events={},desk={volumeToken:'usb',drive:{},recordingsAvailable:true,parkedPlayback:{ready:true}};
  const o={desk:()=>desk,component:n=>n,listen:(n,e,fn)=>events[n+e]=fn,visible:true,nativePage:'PARKED_RECORDINGS',
    update(){},render:async()=>{}};
  const p=new ParkedRecordings(o);p.active=true;p.volume='usb';p.page=1;p.bind();
  p.clips=Array.from({length:22},(_,id)=>({id,locked:id%2===1}));
  events.PLAY_LOCKEDaction();assert.equal(p.visibleClips().length,11);
  events.PLAY_OLDERaction();events.PLAY_CLIP_0focus({value:true});
  assert.equal(p.highlight.id,21);
  events.LIST_LOCKaction();assert.equal(p.pending.clipId,21);
  p.finishAction({id:p.pending.id,ok:true});assert.equal(p.page,0);assert.equal(p.visibleClips().length,10);
  events.PLAY_BACKaction();assert.equal(p.page,1);assert.equal(p.visibleClips().length,22);
  events.PLAY_LOCKEDaction();events.PLAY_CLIP_1action();assert.equal(p.clip.id,3);
  p.leave();
 });
}
test('list preview stays on the right with a centered half-opacity triangle and no input grab',()=>{
 const video=require('../idrive/src/embedded-playback');
 let frame;
 const display={box:{x:0,y:0,w:1400,h:600},layout(){},send(op,data){assert.equal(op,7);frame=data;}};
 video.preview(display,'frame');
 const rect=display.frameOverride;
 assert.ok(rect.x>700&&rect.x+rect.w<=1400&&rect.y+rect.h<=600);
 assert.equal(frame.readUInt32LE(0),19);
 assert.equal(frame.readUInt32LE(28),10);
 for(const index of [44,56,68])assert.equal(frame.readUInt32LE(index),0xffffff80);
 assert.equal(frame.readFloatLE(64),rect.h/2);
});
test('a fresh motion report supersedes a pending idle speed query without refreshing stored telemetry',async t=>{
 const {Telemetry}=require('../recorder/files/telemetry');
 const telemetry=new Telemetry();telemetry.paceSchema={};
 t.mock.method(require('../recorder/files/oem-signals'),'readSignal',()=>({speed:0}));
 telemetry.proxies.pace={getValue:async()=>({})};
 assert.equal(telemetry.playbackSpeed(3000000),null);
 await telemetry.speedQuery;
 assert.equal(telemetry.playbackSpeed(3100000).value,0);
 assert.equal(telemetry.fields.speed,undefined);
 telemetry.fields.speed={atUs:3200000,valid:true,value:10};
 assert.equal(telemetry.playbackSpeed(3300000).value,10);
});

for(const model of ['..']){
 test(model+' preview refreshes the same frame and a tap opens exactly the highlighted clip',async t=>{
  const {ParkedRecordings}=require(model+'/idrive/src/parked-recordings');
  const clip={id:'selected'},other={id:'other'},commands=[],draws=[];
  const desk={drive:{},volumeToken:'usb',recordingEnabled:false,recordingsAvailable:true,parkedPlayback:{ready:true}};
  const owner={nativePage:'PARKED_RECORDINGS',visible:true,component:()=>({}),update:p=>commands.push(p.playback),
    desk:()=>({...desk,heartbeatMonotonicUs:Number(process.hrtime.bigint()/1000n)}),render:async()=>{}};
  const player=new ParkedRecordings(owner),display=player.previewDisplay;
  Object.assign(player,{volume:'usb',active:true,clips:[clip,other],page:0});
  display.connect=async()=>{display.sock={destroy(){}};display.caps=273;};
  display.send=(op,bytes)=>draws.push({op,bytes});
  t.after(()=>player.leave());
  t.mock.timers.enable({apis:['setTimeout']});
  player.focusClip(other);
  t.mock.timers.tick(60);
  player.focusClip(clip);
  t.mock.timers.tick(105);
  assert.equal(commands.length,1);assert.equal(commands[0].id,clip.id);
  const key=commands[0].key;
  desk.parkedPlayback={preview:true,key,file:'/dev/shm/mgu-video-bv-'+key+'.frame',ended:true};
  t.mock.timers.tick(75);await Promise.resolve();
  const frame=player.preview.frame;
  assert.ok(frame);
  const claim=draws.find(d=>d.op===9).bytes;
  assert.equal(claim.readUInt32LE(0),1);
  assert.equal(claim.readFloatLE(12),display.frameOverride.w);
  assert.equal(claim.readFloatLE(16),display.frameOverride.h);
  for(let n=0;n<16;n++){t.mock.timers.tick(500);player.beat();}
  assert.equal(draws.filter(d=>d.bytes===frame).length,17);
  assert.ok(commands.every(c=>c.key===key&&c.preview));
  display.onTouch(1,12,20);display.onTouch(2,100,20);display.onTouch(3,12,20);
  assert.equal(commands.at(-1).preview,true);
  display.onTouch(1,12,20);display.onOutside();display.onTouch(3,12,20);player.beat();
  assert.equal(commands.at(-1).preview,true);
  display.onTouch(1,12,20);desk.parkedPlayback.key='old';display.onTouch(3,12,20);
  assert.equal(commands.at(-1).preview,true);
  desk.parkedPlayback.key=key;
  display.onTouch(1,12,20);display.onTouch(3,15,20);display.onTouch(3,15,20);
  assert.equal(commands.filter(c=>!c.preview).length,1);
  assert.equal(commands.at(-1).id,clip.id);
  assert.equal(player.preview,null);
  assert.equal(player.clip,clip);
 });
}
