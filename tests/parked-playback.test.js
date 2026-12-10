'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {allowed}=require('../recorder/files/parked-playback');
const t=3000000, gear={park:true,at:t};
const stopped={telemetry:{speed:{valid:true,value:0,atUs:t}},drive:{},recordingEnabled:false};
test('parked playback needs fresh Park and zero speed and an idle recorder',()=>{
 assert.equal(allowed(stopped,gear,t),true);
 for(const g of [null,{park:false,at:t},{park:true,at:t-2000001},{park:true,at:t+1}])
   assert.equal(allowed(stopped,g,t),false);
 for(const patch of [{recordingEnabled:true},{recordingEnabled:undefined},{writeInProgress:true},{finalizing:true},{drive:null},{activeId:'writing'},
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

test('clip commands reject stale USB or unavailable Park conditions and act on only one clip',async()=>{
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

test('player Options respects the current frame, Park availability and USB identity',async()=>{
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
