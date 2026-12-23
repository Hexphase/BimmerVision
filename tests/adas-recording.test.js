'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const project=path.join(__dirname,'..');
const builds=['recorder','apps/idrive8/recorder'];
function temporary(t){
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-adas-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
}
function helper(){
 const c=new EventEmitter();
 c.kill=()=>{c.killed=true;c.emit('exit',null,'SIGKILL');};
 return c;
}
const value={type:'adas-value',service:46350,signal:'objectDataSidePassenger',kind:'fields',topic:'side',
 source:'de_bmw_adas_SideProtection',value:{dataUltrasoundSensorObjectMeasurementAvailibilityPassenger:'AVAILABLE',distance:22}};
function catalog(root,id,fields,events=[]){
 const dir=path.join(root,'oap_12203','someipInterfaces');fs.mkdirSync(dir,{recursive:true});
 const cfg={serviceId:id,fields:{},events:{},methods:{change:{}},name:'ADAS'};
 for(const f of fields)cfg.fields[f]={event:{id:32768},getter:1,setter:2,schema:{}};
 for(const f of events)cfg.events[f]={id:32769};
 fs.writeFileSync(path.join(dir,'de_bmw_adas_Catalog'+id+'.json'),JSON.stringify(cfg));
}
test('both recorder packages ship the same observer and enable it from the service',()=>{
 let bytes;
 for(const base of builds){
  const root=path.join(project,base);
  const data=fs.readFileSync(path.join(root,'files/adas.js'));
  if(bytes)assert.ok(bytes.equals(data));bytes=data;
  const f=require(path.join(root,'component.json')).files.find(f=>f.path==='adas.js');
  assert.equal(f.sha256,require('node:crypto').createHash('sha256').update(data).digest('hex'));
  assert.match(fs.readFileSync(path.join(root,'files/main.js'),'utf8'),/rec\.adas=/);
  assert.doesNotMatch(String(data),/BV-ADAS-BETA|30-minute-limit/);
 }
});
test('subscription is read-only, covers beta notifications and filters personal fields',async t=>{
 const {observe}=require('../recorder/files/adas'),root=temporary(t);
 const side=['objectDataSideDriver','objectDataSidePassenger','statusDistanceSideProtectionLeft',
  'statusDistanceSideProtectionRight','statusPDCDistanceRear2','statusPDCDistanceFront2'];
 const other=['keepDistanceObjects1','keepDistanceObjects2','keepDistanceParameters'];
 catalog(root,46350,side);catalog(root,30751,other);catalog(root,13618,[],['FrontDistanceNotificationPDC2']);
 catalog(root,53253,['requestWarningSteeringWheelExteriorMirror']);
 const topics=['statusCrossTrafficAlert','trafficLight','LaneDeparture','BlindSpotWarning','sideCollisionWarning','frontCollision'];
 catalog(root,900,topics.concat(['setLaneWarning','gpsLaneWarning','requestLaneChange']));
 const rows=[];
 await observe(root,{buildProxy:async cfg=>{
  assert.deepEqual(cfg.methods,{});assert.equal(Object.keys(cfg.fields).length+Object.keys(cfg.events).length,1);
  for(const field of Object.values(cfg.fields))assert.deepEqual(Object.keys(field).sort(),['event','schema']);
  return {init:async()=>{},subscribe:async o=>o.onReceive({state:'AVAILABLE',distance:45,vin:'private',nested:{gps:1,token:'private'}})};
 }},e=>rows.push(e));
 const captured=rows.filter(e=>e.type==='adas-value');
 assert.deepEqual(captured.map(e=>e.signal).sort(),side.concat(other,topics,['requestWarningSteeringWheelExteriorMirror','FrontDistanceNotificationPDC2']).sort());
 for(const e of captured)assert.deepEqual(JSON.parse(JSON.stringify(e.value)),{state:'AVAILABLE',distance:45,nested:{}});
 assert.doesNotMatch(JSON.stringify(rows),/private/);
});
for(const base of builds)test(base+' records ADAS across rotation and 30 minutes, including raw ZIP metadata',async t=>{
 const root=temporary(t),files=path.join(project,base,'files');
 const {Recorder}=require(path.join(files,'recorder')),archive=require(path.join(files,'archive'));
 const {RawZip}=require(path.join(files,'raw-zip'));
 let now=1000000,seq=0,launches=0;
 const c=helper();
 const rec=new Recorder({root,guard:{check:async()=>{}},segmentUs:120000000,nowUs:()=>now,
  adas:{fork:()=>{launches++;return c;}}});
 t.after(()=>rec.stop('cleanup'));
 async function frame(){
  const b=Buffer.alloc(15);b[0]=128;b[1]=224;b.writeUInt16BE(++seq,2);b.writeUInt32BE(seq*3000,4);
  b.writeUInt32BE(1,8);b[12]=101;b[13]=136;
  rec.packet(b,now);rec.kick(true);while(rec.running)await rec.running;
  assert.equal(rec.error,null);
 }
 assert.equal(launches,0);await frame();assert.equal(launches,1);
 c.emit('message',{...value,type:'adas-source',state:'subscribed',value:undefined});
 now+=3000;c.emit('message',value);
 for(let i=0;i<1810;i++){
  now+=1000000;
  if(i%10===0)c.emit('message',{type:'adas-heartbeat',proxies:1,skipped:0});
  rec.adas.tick();
 }
 await frame();assert.equal(launches,1);
 now+=2000;c.emit('message',{...value,value:{distance:55}});
 await rec.stop('done');assert.equal(c.killed,true);
 const clips=fs.readdirSync(root).map(id=>({id,m:JSON.parse(fs.readFileSync(path.join(root,id,'manifest.json')))})).sort((a,b)=>a.m.sequence-b.m.sequence);
 assert.equal(clips.length,2);
 for(const [idx,clip] of clips.entries()){
  const dir=path.join(root,clip.id),data=fs.readFileSync(path.join(dir,'capture.bvr')),scan=archive.scan(data);
  assert.equal(scan.error,null);const rows=scan.records.filter(e=>e.type===2).map(e=>({us:e.atUs,event:JSON.parse(e.payload)}));
  const samples=rows.filter(e=>e.event.type==='adas-value');
  assert.deepEqual(samples.map(e=>[e.us,e.event.value.distance]),idx?[[now,55]]:[[1003000,22]]);
  assert.equal(clip.m.adas.samples,1);
  assert.equal(clip.m.adas.signals['46350.objectDataSidePassenger'],1);
  assert.ok(rows.some(e=>e.event.type==='adas-source'&&e.event.state==='subscribed'));
  const out=[],zip=new RawZip(['capture.bvr','manifest.json'].map(name=>({name,path:path.join(dir,name)})),'BimmerVision-adas');
  try{await zip.prepare();await zip.write(async chunk=>out.push(Buffer.from(chunk)),async()=>{});}finally{await zip.close();}
  assert.ok(Buffer.concat(out).includes(Buffer.from(JSON.stringify({atMonotonicUs:samples[0].us,event:samples[0].event})+'\n')));
 }
});
test('worker timeout backs off, ignores retired messages and protects video under pressure',()=>{
 const {Session}=require('../recorder/files/adas');
 let now=1000000;const children=[],events=[];
 const r={nowUs:()=>now,accepted:1,queuedBytes:0,queueLimit:64000000,event:e=>{events.push(e);return true;}};
 const a=new Session(r,{fork:()=>{const child=helper();children.push(child);return child;}});
 try{
  a.start();now+=16000000;a.tick();assert.ok(children[0].killed);
  a.tick();assert.equal(children.length,1);now+=31000000;a.tick();assert.equal(children.length,2);
  children[0].emit('message',value);r.queuedBytes=40000000;children[1].emit('message',value);
  assert.equal(events.filter(e=>e.type==='adas-value').length,0);
  r.queuedBytes=0;children[1].emit('message',{type:'adas-heartbeat',skipped:3,proxies:1});
  assert.equal(events.at(-1).skipped,4);
  children[1].emit('message',value);assert.equal(events.filter(e=>e.type==='adas-value').length,1);
 }finally{a.stop();}
 now+=100000000;a.tick();assert.equal(children.length,2);
});

test('missing BMW interfaces disable only the observer, leaving the recorder operational',async t=>{
 const {Recorder}=require('../recorder/files/recorder'),r=temporary(t),c=helper();
 const rec=new Recorder({root:r,guard:{check:async()=>{}},adas:{fork:()=>c}});
 t.after(()=>rec.stop('cleanup'));
 const b=Buffer.alloc(15);b[0]=128;b[1]=224;b[12]=101;
 assert.ok(rec.packet(b));c.emit('message',{type:'adas-error',state:'transport-unavailable'});
 assert.equal(rec.status().adas.phase,'unavailable');assert.equal(c.killed,true);
 b.writeUInt16BE(1,2);assert.ok(rec.packet(b));await rec.stop('test');
 assert.equal(rec.error,null);assert.equal(rec.writtenVideoPackets,2);
});
test('health diagnostics only carry ADAS counters, never observations',()=>{
 for(const base of builds){
  const {DiagnosticSession}=require(path.join(project,base,'files','diagnostic-session'));
  const s=new DiagnosticSession({enabled:true});let health;
  s.logger={log:(event,row)=>{if(event==='health')health=row;return false;}};
  s.observe({recordingEnabled:true,videoHealth:{},adas:{samples:37,subscribed:6,skipped:2,running:true,observation:'private-adas'}});
  assert.equal(health.adas.samples,37);assert.equal(health.adas.skipped,2);
  assert.doesNotMatch(JSON.stringify(health),/private-adas/);
 }
});

test('a real observer process sends a timestamped parking measurement to the video archive',async t=>{
 const {Recorder}=require('../recorder/files/recorder'),archive=require('../recorder/files/archive');
 const dir=temporary(t),root=path.join(dir,'clips');fs.mkdirSync(root);
 catalog(dir,46350,['statusPDCDistanceRear2']);
 const mock=path.join(dir,'transport.js');
 fs.writeFileSync(mock,`
 const {worker}=require(process.argv[2]);
 worker(__dirname,{buildProxy:async()=>({
  init:async()=>{},subscribe:async o=>o.onReceive({range:57,state:'AVAILABLE',token:'secret-value'})
 })});
 `);
 const rec=new Recorder({root,guard:{check:async()=>{}},adas:{fork:(file,args,opts)=>require('child_process').fork(mock,[file],opts)}});
 t.after(()=>rec.stop('cleanup'));
 const b=Buffer.alloc(15);b[0]=128;b[1]=224;b[12]=101;
 rec.packet(b);
 const deadline=Date.now()+4000;
 while(!rec.status().adas.samples){
  assert.ok(Date.now()<deadline&&rec.status().adas.phase!=='retry','no worker sample received');
  await new Promise(r=>setTimeout(r,10));
 }
 await rec.stop('test');assert.equal(rec.error,null);
 const data=fs.readFileSync(path.join(root,fs.readdirSync(root)[0],'capture.bvr'));
 assert.equal(data.includes('secret-value'),false);
 const scan=archive.scan(data);assert.equal(scan.error,null);
 const sample=scan.records.find(r=>r.type===2&&JSON.parse(r.payload).type==='adas-value');
 assert.ok(sample.atUs>0);
 const e=JSON.parse(sample.payload);
 assert.equal(e.signal,'statusPDCDistanceRear2');
 assert.equal(e.service,46350);assert.deepEqual(e.value,{range:57,state:'AVAILABLE'});
});
test('crowded vehicle catalogs retain the core parking signals within the proxy limit',async t=>{
 const {observe}=require('../recorder/files/adas'),root=temporary(t);
 const important=['objectDataSideDriver','objectDataSidePassenger','statusDistanceSideProtectionLeft','statusDistanceSideProtectionRight','statusPDCDistanceRear2'];
 catalog(root,100,Array.from({length:35},(_,i)=>'sideCollisionOther'+i));
 catalog(root,46350,important);
 const subscribed=[];
 await observe(root,{buildProxy:async()=>({init:async()=>{},subscribe:async x=>subscribed.push(x.name)})},()=>{});
 assert.equal(subscribed.length,24);
 for(const name of important)assert.ok(subscribed.includes(name),name);
});
