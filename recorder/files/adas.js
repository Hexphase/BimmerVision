'use strict';
// One isolated read-only observer per recording session. No diagnostic calls.
const fs=require('fs'), path=require('path'), cp=require('child_process');
const mono=()=>{const t=process.hrtime();return t[0]*1000+Math.floor(t[1]/1e6);};
// Explicit parking, distance and mirror signals plus the beta topic families.
// Only subscribe to notifications advertised by the vehicle's own interfaces.
const extra={
 13618:['FrontDistanceNotificationPDC2'],
 30751:['keepDistanceObjects1','keepDistanceObjects2','keepDistanceParameters'],
 46350:['objectDataSideDriver','objectDataSidePassenger','statusDistanceSideProtectionLeft','statusDistanceSideProtectionRight','statusPDCDistanceRear2','statusPDCDistanceFront2'],
 53253:['requestWarningSteeringWheelExteriorMirror']
};
const topics=[
 ['objects',/^keepDistanceObjects[12]$|^keepDistanceParameters$/],
 ['lights',/trafficlight|displayforesight|driveoffreminder|ampel/i],
 ['blind',/blindspot|blindzone|toterwinkel|mirrorwarning|spurwechsel/i],
 ['side',/sidecollision|sideimpact|sidewarning|lateralcollision|flank|seitenkollision|closepassing|narrowpassage/i],
 ['lane',/lanechange|lanedeparture|lanewarning|lanekeep|laneguidance|spurverlass/i],
 ['cross',/crosstraffic|querverkehr/i],
 ['status',/statusidrivefas|urbancruisecontrol|collisionwarning|collisionavoidance|frontcollision|emergencybrak|rearcollision|driveawayprevention/i]
];
const excluded=/gps|latitude|longitude|coordinate|address|route|destination|location|personal|credential|account|token|password|serial|vehicleidentification|vin$|phone|deviceid|username/i;
function clean(v,depth,budget){
 if(!budget)budget={remaining:1024};
 if(depth>6||--budget.remaining<0)return null;
 if(typeof v==='boolean'||typeof v==='number')return v;
 if(typeof v==='string')return /^[a-z_][a-z0-9_.-]{0,62}$/i.test(v)&&v.length!==17?v:null;
 if(Array.isArray(v))return v.slice(0,32).map(x=>clean(x,depth+1,budget));
 if(!v||typeof v!=='object'||Buffer.isBuffer(v))return null;
 const out=Object.create(null);
 for(const k of Object.keys(v).slice(0,96))if(budget.remaining>0&&!excluded.test(k)&&/^[a-z][a-z0-9_]{0,79}$/i.test(k))out[k]=clean(v[k],depth+1,budget);
 return out;
}
function discover(root){
 const found=new Map();let examined=0,failed=0,limited=false;
 for(const app of fs.readdirSync(root).sort().filter(x=>/^oap_\d+$/.test(x))){
  const dir=path.join(root,app,'someipInterfaces');
  let files;
  try{if(fs.realpathSync(dir)!==dir)continue;files=fs.readdirSync(dir).sort();}catch(_){continue;}
  for(const file of files){
   if(!/^de_bmw_[a-z0-9_]+\.json$/i.test(file)||!/dass|adas|fasus|assistan|collision|blind|lane|traffic|safety|warning|environmentalmodel|kafas|kombi|radar|mirror|vehicle2|sideguard|pdc|parking|ultraso/i.test(file))continue;
   if(++examined>800)return {found,examined,failed,limited:true};
   try{
    const p=path.join(dir,file),st=fs.lstatSync(p);
    if(!st.isFile()||st.size>2097152)continue;
    const cfg=JSON.parse(fs.readFileSync(p,'utf8'));
    if(!Number.isInteger(cfg.serviceId)||cfg.serviceId<1||cfg.serviceId>=65535)continue;
    const name=file.slice(0,-5);
    for(const kind of ['fields','events'])for(const key of Object.keys(cfg[kind]||{})){
     if(!/^[a-z][a-z0-9_]{0,95}$/i.test(key)||excluded.test(key))continue;
     const added=(extra[cfg.serviceId]||[]).includes(key);
     // Keep both BMW notifications with their source IDs and raw sector names.
     const front=(cfg.serviceId===13618&&key==='FrontDistanceNotificationPDC2')||
                 (cfg.serviceId===46350&&key==='statusPDCDistanceFront2');
     const topic=front?['front']:added?[cfg.serviceId===30751?"objects":cfg.serviceId===53253?"blind":"side"]:topics.find(t=>t[1].test(key))||topics.find(t=>!/setting/i.test(name)&&t[1].test(name));
     if(kind==='fields'&&!(cfg.fields[key]&&cfg.fields[key].event))continue;
     if(!topic||(!added&&/^(set[A-Z]|request|command|activate|trigger)/.test(key)))continue;
     if(cfg.serviceId===54582||((cfg.serviceId===53252||cfg.serviceId===53284)&&key==='LaneChange'))continue;
     const id=cfg.serviceId+'.'+key;
     if(found.has(id))continue;
     const priority=added||key==='statusCrossTrafficAlert';
     if(found.size>=128){
      limited=true;
      if(!priority)continue;
      const replace=Array.from(found.keys()).reverse().find(k=>!found.get(k).priority);
      if(!replace)continue;
      found.delete(replace);
     }
     // Keep only the single notification the proxy can subscribe to. The
     // callback must never retain unrelated schemas, getters or methods.
     const selected=Object.assign({},cfg,{methods:{},fields:{},events:{}});
     const item=cfg[kind][key];
     selected[kind][key]=kind==='fields'?{event:item.event,schema:item.schema}:item;
     found.set(id,{topic:topic[0],name,key,kind,cfg:selected,priority});
    }
   }catch(_){failed++;}
  }
 }
 return {found,examined,failed,limited};
}
function tick(fn){
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('timeout')),2500);
  setImmediate(()=>Promise.resolve().then(fn).then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);}));
 });
}
async function observe(root,si,send){
 const d=discover(root),all=Array.from(d.found.values()),handles=[];
 send({type:'adas-scan',examined:d.examined,failed:d.failed,limited:!!d.limited,candidates:all.length});
 // Reserve slots for known notifications before sharing the remaining
 // subscriptions across the vehicle-dependent topic families.
 const groups=topics.map(t=>all.filter(x=>!x.priority&&x.topic===t[0])
  .sort((a,b)=>Number(/^setting/i.test(a.key))-Number(/^setting/i.test(b.key))));
 const order=all.filter(x=>x.priority);
 while(groups.some(g=>g.length)){
  for(const group of groups)if(group.length)order.push(group.shift());
 }
 let count=0,subscribed=0;
 for(const x of order){
   const meta={topic:x.topic,source:x.name,signal:x.key,service:x.cfg.serviceId,kind:x.kind};
   const status=state=>send(Object.assign({type:'adas-source',state},meta));
   if(++count>24){status('budget-skipped');continue;}
   status('found');
   const cfg=x.cfg;
   const envelope=Buffer.byteLength(JSON.stringify(Object.assign({type:'adas-value',value:null},meta)))-4;
   try{
    const proxy=await tick(()=>si.buildProxy(cfg,'1')); handles.push(proxy);
    await tick(()=>proxy.init());
    let previous='',last=0;
    await tick(()=>proxy.subscribe({name:x.key,onReceive:v=>{
     try{
      const now=mono();
      if(meta.service===30751&&previous&&now-last<333)return;
      const value=clean(v,0),json=JSON.stringify(value);
      if(json.length>4096){if(previous!=='oversize')status('oversize');previous='oversize';return;}
      if(json===previous&&now-last<1000)return;
      previous=json;last=now;
      send(Object.assign({type:'adas-value',value},meta),envelope+Buffer.byteLength(json));
     }catch(_){status('decode-failed');}
    }}));
    subscribed++;status('subscribed');
   }catch(_){status('subscription-failed');}
 }
 send({type:'adas-scan-complete',proxies:handles.length,subscribed});
 return handles;
}

function worker(root,si){
 let bytes=0,skipped=0,blocked=false,handles=[];
 function send(e,knownBytes){
  if(!process.connected)return;
  // Drop optional observations under pressure, never build a second unbounded queue.
  if(blocked){skipped++;return;}
  const size=knownBytes===undefined?Buffer.byteLength(JSON.stringify(e)):knownBytes;
  if(bytes+size>32768){skipped++;return;}
  bytes+=size;
  if(!process.send(e,err=>{if(err)process.exit(1);blocked=false;}))blocked=true;
 }
 process.on('disconnect',()=>process.exit(0));
 setInterval(()=>{
  bytes=0;
  if(blocked)return;
  const lost=skipped;skipped=0;
  send({type:'adas-heartbeat',skipped:lost,proxies:handles.length});
 },1000);
 if(!si)try{si=require('/usr/lib/someip.node');}
 catch(e){
  try{si=require('someip');}
  catch(missing){process.send({type:'adas-error',state:'transport-unavailable'},()=>process.exit(0));return;}
 }
 observe(root,si,send).then(h=>{handles=h;},()=>{
  send({type:'adas-error',state:'scan-failed'});
  process.exitCode=1;
  setTimeout(()=>process.exit(1),100);
 });
}

// One observer per recording session. Each clip carries the applicable source
// inventory. Never copy an old measurement into a new clip with a new timestamp.
class Session {
 constructor(rec,options){
  this.rec=rec;
  this.fork=options.fork||cp.fork;
  this.child=null;this.timer=null;this.closed=false;
  this.retryAt=0;this.failures=0;this.launches=0;
  this.inventory=new Map();
  this.pending=0;this.skipped=0;this.samples=0;this.subscribed=0;
  this.phase='waiting';
 }
 start(){
  if(this.timer||this.closed)return;
  this.timer=setInterval(()=>this.tick(),1000);
  this.timer.unref();
  this.tick();
 }
 status(){
  return {running:!!this.child,phase:this.phase,launches:this.launches,
   subscribed:this.subscribed,samples:this.samples,skipped:this.skipped+this.pending};
 }
 emit(e){
  if(this.closed||!this.rec.accepted)return;
  if(e.type==='adas-value'&&this.rec.queuedBytes>=this.rec.queueLimit/2){this.pending++;return;}
  const report=e.type==='adas-heartbeat'||e.type==='adas-end';
  if(report)e=Object.assign({},e,{skipped:(e.skipped||0)+this.pending});
  if(!this.rec.event(e,this.rec.nowUs())){
   if(report)this.pending=e.skipped;
   if(e.type==='adas-value')this.pending++;
   return;
  }
  if(report){this.skipped+=e.skipped;this.pending=0;}
  if(e.type==='adas-value')this.samples++;
 }
 retire(reason){
  const child=this.child;
  this.child=null;this.subscribed=0;
  if(child)try{child.kill('SIGKILL');}catch(ignore){}
  this.emit({type:'adas-end',state:reason});
 }
 failed(reason){
  this.phase='retry';
  this.retryAt=this.rec.nowUs()+Math.min(300,30*Math.pow(2,Math.min(this.failures++,4)))*1000000;
  this.retire(reason);
 }
 tick(){
  if(this.closed||!this.rec.accepted)return;
  const now=this.rec.nowUs();
  if(this.child){
   if(now-this.lastBeat>15000000)this.failed('observer-timeout');
   return;
  }
  if(now<this.retryAt||this.rec.queuedBytes>=this.rec.queueLimit/2)return;
  this.phase='starting';this.lastBeat=now;this.began=now;this.launches++;
  this.emit({type:'adas-start',version:1});
  let child;
  try{child=this.fork(__filename,[],{stdio:['ignore','ignore','ignore','ipc'],execArgv:['--max-old-space-size=48']});}
  catch(e){this.failed('launch-failed');return;}
  this.child=child;
  child.on('message',e=>{
   if(this.closed||child!==this.child||!e||typeof e.type!=='string'||!/^adas-/.test(e.type))return;
   if(e.type==='adas-heartbeat'){
    this.lastBeat=this.rec.nowUs();
    if(this.lastBeat-this.began>60000000)this.failures=0;
   }
   if(e.type==='adas-scan-complete'){
    this.subscribed=e.subscribed;
    this.phase=e.subscribed?'listening':'unavailable';
   }
   this.emit(e);
   if(e.type==='adas-error'&&e.state==='transport-unavailable'){
    this.phase='unavailable';this.stop(e.state);
   }
  });
  child.on('error',()=>{if(child===this.child)this.failed('observer-error');});
  child.on('exit',()=>{if(child===this.child)this.failed('observer-exit');});
 }
 stop(reason){
  if(this.closed)return;
  clearInterval(this.timer);
  if(this.child)this.retire(reason||'recording-stopped');
  this.closed=true;
  if(this.phase!=='unavailable')this.phase='stopped';
 }
 // Called after the write succeeds so a backlog cannot move a source change
 // backwards across a segment boundary.
 written(m,e){
  if(e.type==='adas-value'){
   const id=e.service+'.'+e.signal;
   m.adas.samples++;
   m.adas.signals[id]=(m.adas.signals[id]||0)+1;
  }else if(e.type==='adas-heartbeat'||e.type==='adas-end'){
   m.adas.skipped+=e.skipped||0;
   if(e.type==='adas-end')this.inventory.set(e.type,{type:e.type,state:e.state});
  }else if(e.type==='adas-source'){
   this.inventory.set(e.service+'.'+e.signal,e);
  }else if(e.type==='adas-start'||e.type==='adas-scan'||e.type==='adas-error'||e.type==='adas-scan-complete'){
   if(e.type==='adas-start')this.inventory.clear();
   this.inventory.set(e.type,e);
  }
 }
}
module.exports={Session,discover,observe,clean,worker};
if(require.main===module&&process.send)worker('/var/opt/public/oap');
