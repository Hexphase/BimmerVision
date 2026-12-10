'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {ContinuousAccess,Lease}=require('../recorder/files/phone-lease');
const {Transfer}=require('../recorder/files/transfer'),{Recording}=require('../idrive/src/recording');
const pref=require('../recorder/files/recording-preference');
function folder(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'bv-cont-phone-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
test('continuous phone choice persists independently of recording and starts disabled',t=>{
 const dir=folder(t),r=new Recording(dir,dir);
 assert.equal(r.continuousPhone(),false);r.update({continuous:true});r.setContinuousPhone(true);
 assert.equal(pref.readPhone(dir,process.getuid()),true);assert.equal(new Recording(dir,dir).continuousPhone(),true);
 r.setContinuousPhone(false);assert.equal(pref.readPhone(dir,process.getuid()),false);assert.equal(r.intent().continuous,true);
 r.setContinuousPhone(true,true);assert.equal(new Recording(dir,dir).continuousPhoneLocal(),true);
 r.setContinuousPhone(false);assert.equal(new Recording(dir,dir).continuousPhoneLocal(),false);
});
test('lease on cold start and on leaving the screen retains only saved iPhones; opting out closes background access',async()=>{
 let now=5000,enabled=true,saved=false,screen='',local=false,raw;
 const policy=new ContinuousAccess(), lease=new Lease({nowMs:()=>now,read:async()=>policy.select(raw,now,enabled,saved)});
 function poll(){raw={visible:!!screen,visit:screen,localWifi:local,atMs:now};return lease.poll();}
 await poll();const cold=lease.get();assert.ok(cold.visit);assert.equal(cold.background,true);assert.equal(cold.localWifi,false);
 screen='first';await poll();assert.equal(lease.get().visit,'first');assert.equal(lease.get().screenVisit,'first');
 saved=true;local=true;await poll();screen='';local=false;now+=5000;await poll();assert.equal(lease.get().visit,'first');assert.equal(lease.get().localWifi,true);
 screen='again';await poll();assert.equal(lease.get().visit,'first');assert.equal(lease.get().screenVisit,'again');
 saved=false;screen='';await poll();assert.notEqual(lease.get().visit,'first');enabled=false;await poll();assert.equal(lease.get(),null);
 screen='manual';await poll();assert.equal(lease.get().visit,'manual');screen='';await poll();assert.equal(lease.get(),null);
});
test('actual background server accepts existing iPhone credentials, rejects pairing codes and drops forgotten iPhones',async t=>{
 const dir=folder(t),file=path.join(dir,'phones'),id=crypto.randomUUID(),secret=crypto.randomBytes(32).toString('hex');
 const key=path.join(dir,'key'),cert=path.join(dir,'cert');
 require('node:child_process').execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});
 const phones=require('../recorder/files/remembered-iphones'),digest=crypto.createHash('sha256').update(secret).digest('hex');phones.change(file,id,digest);
 let background=true;const at=()=>performance.now();
 const car=new Transfer({library:{},tls:{key:fs.readFileSync(key),cert:fs.readFileSync(cert)},rememberedPhonesFile:file,host:'127.0.0.1',port:0,httpsPort:0,nowMs:at,
 lease:()=>({visit:'test',atMs:at()-0.01,continuous:true,background,screenVisit:background?'':'visible'})});
 await car.visit('test',at());t.after(()=>car.stop());
 function post(route,body){return new Promise((resolve,reject)=>{const req=require('node:https').request({host:'127.0.0.1',port:car.boundHttpsPort,path:'/api/v1/'+route,method:'POST',rejectUnauthorized:false,headers:{'x-bv-iphone':'1','content-type':'application/json'}},res=>{let data='';res.on('data',c=>data+=c);res.on('end',()=>resolve([res.statusCode,JSON.parse(data)]));});req.on('error',reject);req.end(JSON.stringify(body));});}
 const code=car.code;
 assert.equal(car.info().url,'');assert.equal(car.info().code,'');assert.equal((await post('pair',{clientId:id,code}))[0],403);
 assert.equal((await post('iphone/reconnect',{clientId:id,secret:'0'.repeat(64)}))[0],401);
 assert.equal((await post('iphone/reconnect',{clientId:id,secret}))[0],200);assert.equal(car.savedSessionValid(),true);
 background=false;assert.equal(car.info().visit,'visible');background=true;
 phones.change(file,id,null);assert.equal(car.savedSessionValid(),false);
});
test('Connect Phone checkbox saves the setting and explains that saved iPhones may stay connected',async t=>{
 const {EventEmitter}=require('node:events'),{UI}=require('../idrive/src/native-ui');
 const dir=folder(t),recording=new Recording(dir,dir),components=new Map(),rhmi=new EventEmitter();
 rhmi.getByName=n=>{if(!components.has(n)){const c=new EventEmitter();c.setValue=async(row,k,value)=>{c.text=value;};c.setRowSelected=async(row,value)=>{c.checked=value;};components.set(n,c);}return components.get(n);};rhmi.mapEntryState=async()=>{};
 recording.read=()=>({drive:{free:100,total:200},state:"Stopped"});const ui=new UI({rhmi,recording});await ui.initialize();ui.visible=true;ui.page='connect';ui.nativePage='CONNECT_PHONE';ui.visit='visible';
 await ui.paint();const check=components.get('PHONE_CONTINUOUS');assert.ok(check);assert.equal(check.checked,false);
 check.emit('change',{selected:true});await ui.render();assert.equal(check.checked,true);assert.equal(recording.continuousPhone(),true);
 assert.match(components.get('PHONE_STATUS').text,/saved phones/i);
 check.emit('change',{selected:false});await ui.render();assert.equal(recording.continuousPhone(),false);
 const desc=require('../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json');assert.equal(desc.containers[500].components[515].type,'checkBox');
});
test('an enrolled phone keeps its real catalog session when iDrive closes, reconnects after startup, and loses access on opt-out',async t=>{
 const dir=folder(t),prefs=new Recording(dir,dir),registry=path.join(dir,'remembered-iphones.json'),key=path.join(dir,'key'),cert=path.join(dir,'cert');
 require('node:child_process').execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=catalog','-days','1'],{stdio:'ignore'});
 const tls={key:fs.readFileSync(key),cert:fs.readFileSync(cert)},id=crypto.randomUUID(),secret=crypto.randomBytes(32).toString('hex'),digest=crypto.createHash('sha256').update(secret).digest('hex');
 let screen='qr',now=100,car,lease;
 function request(route,body,token){
  const params={host:'127.0.0.1',port:car.boundHttpsPort,rejectUnauthorized:false,path:'/api/v1/'+route,method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-BV-iPhone':'1'}};
  if(token)params.headers.Authorization='Bearer '+token;
  return new Promise((res,rej)=>{const q=require('node:https').request(params,r=>{let text='';r.on('data',c=>text+=c);r.on('end',()=>res({status:r.statusCode,data:JSON.parse(text)}));});q.on('error',rej);q.end(body?JSON.stringify(body):undefined);});
 }
 async function boot(){
  const policy=new ContinuousAccess();
  lease=new Lease({nowMs:()=>now,read:async()=>{const db=require('../recorder/files/remembered-iphones').read(registry),saved=!!(car && car.savedSessionValid(db));return policy.select({visit:screen,atMs:now,visible:!!screen},now,prefs.continuousPhone(),saved,!!(car&&car.session&&!saved),Object.keys(db).length>0);}});
  car=new Transfer({tls,host:'127.0.0.1',port:0,httpsPort:0,rememberedPhonesFile:registry,nowMs:()=>now,lease:()=>lease.get(),library:{list:async()=>[]}});
  await lease.poll();const a=lease.get();assert.ok(a);await car.visit(a.visit,now);
 }
 t.after(async()=>{if(car) await car.stop();});prefs.setContinuousPhone(true);await boot();
 let r=await request('pair',{clientId:id,code:car.code,iphoneCommitment:digest});assert.equal(r.status,200);const first=r.data.token;
 assert.equal((await request('iphone/remember',{clientId:id,secret},first)).status,200);
 await lease.poll();screen='';now+=500;await lease.poll();assert.equal(lease.get().background,true);
 assert.equal((await request('recordings',null,first)).status,200);
 await car.stop();car=null;now+=10000;await boot();assert.equal(lease.get().background,true);
 assert.equal((await request('recordings',null,first)).status,403);
 r=await request('iphone/reconnect',{clientId:id,secret});assert.equal(r.status,200);
 assert.equal((await request('recordings',null,r.data.token)).status,200);
 prefs.setContinuousPhone(false);await lease.poll();assert.equal(lease.get(),null);assert.equal(car.alive(),false);
});

test('a code-paired viewer stays visible on Home without enrolling, then expires',async t=>{
  const dir=folder(t),key=path.join(dir,'key'),cert=path.join(dir,'cert');
  require('node:child_process').execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});
  for(const kind of ['phone','browser']){
    let now=5000,screen='pair',car;
    const continuity=new ContinuousAccess();
    const lease=new Lease({nowMs:()=>now,read:async()=>{
      const live=!!car && car.canContinueSession();
      return continuity.select({visible:!!screen,visit:screen,atMs:now},now,true,live,!!car?.session&&!live,false,false);
    }});
    await lease.poll();
    car=new Transfer({host:'127.0.0.1',port:0,httpsPort:0,library:{},nowMs:()=>now,lease:()=>lease.get(),
      tls:{key:fs.readFileSync(key),cert:fs.readFileSync(cert)}});
    try{
      await car.visit('pair',now);
      const host='http://127.0.0.1:'+car.boundHttpPort+'/api/v1/';
      const headers=kind==='phone'?{'X-BV-iPhone':'1'}:{Origin:new URL(host).origin};
      const pair=()=>new Promise((resolve,reject)=>{
        const request=require('node:http').request(host+'pair',{method:'POST',headers},response=>{
          let text='';response.on('data',chunk=>{text+=chunk;});
          response.on('end',()=>resolve({status:response.statusCode,...JSON.parse(text)}));
        });
        request.on('error',reject);request.end(JSON.stringify({code:car.code,clientId:crypto.randomUUID()}));
      });
      const {status,token}=await pair();assert.equal(status,200);
      screen='';await lease.poll();
      assert.equal(lease.get().background,true);
      assert.equal(car.info()[kind+'Connected'],true);
      assert.equal(car.info().code,'');
      assert.equal((await pair()).status,403);
      assert.equal((await fetch(host+'viewer-heartbeat',{headers:{Authorization:'Bearer '+token}})).status,200);
      now+=16000;await lease.poll();
      assert.equal(lease.get(),null);
      assert.equal(car.info()[kind+'Connected'],false);
    }finally{await car.stop();await lease.stop();}
  }
});
