'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), https = require('https'), crypto = require('crypto');
const {execFileSync} = require('child_process');
const {Transfer} = require('../recorder/files/transfer');
const native = {'X-BV-iPhone':'1'}, id = crypto.randomUUID(), secret = crypto.randomBytes(32).toString('hex');
const hash = crypto.createHash('sha256').update(secret).digest('hex');

test('only an enrolled phone can resume in a fresh visible visit, including after a recorder restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bv-trust-')), key = path.join(dir,'key'), cert = path.join(dir,'cert');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost'],{stdio:'ignore'});
  const file = path.join(dir,'remembered-iphones.json');
  let lease,car,background=false,now=1000;
  async function start() {
    lease = crypto.randomUUID();
    car = new Transfer({host:'127.0.0.1',httpPort:0,httpsPort:0, nowMs:()=>now,
      tls:{key:fs.readFileSync(key),cert:fs.readFileSync(cert)}, rememberedPhonesFile:file,
      lease:()=>lease && ({visit:lease,atMs:now,background}), library:{list:async()=>[]}});
    await car.visit(lease,now);
  }
  t.after(async()=>{ if(car) await car.stop(); fs.rmSync(dir,{recursive:true,force:true}); });
  async function post(route, body, headers = native, secure = true) {
    const transport = secure ? https : require('http');
    return new Promise((resolve,reject)=>{
      const req = transport.request({host:'127.0.0.1',port:secure?car.boundHttpsPort:car.boundHttpPort,
        path:'/api/v1/'+route,method:'POST',rejectUnauthorized:false,headers:{'Content-Type':'application/json',...headers}},res=>{
        let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(text)}));
      }); req.on('error',reject);req.end(JSON.stringify(body));
    });
  }
  function get(route, token, headers = {}) {
    return fetch('http://127.0.0.1:'+car.boundHttpPort+'/api/v1/'+route,
      {headers:{...headers,Authorization:'Bearer '+token}});
  }
  async function confirmViewer(token, headers = {}) {
    assert.equal((await get('recordings',token,headers)).status,200);
    assert.equal((await get('viewer-heartbeat',token,headers)).status,200);
  }
  await start();
  assert.equal(car.info().phoneConnected,false);
  const resume = {clientId:id,secret};
  const first = await post('pair',{clientId:id,code:car.code,confirmViewerReady:true,iphoneCommitment:hash},native,false);
  assert.equal(first.status,200);
  assert.equal(first.rememberPhone?.port,car.boundHttpsPort);
  assert.equal(first.rememberPhone.fingerprint,car.fp);
  const verification = crypto.createHash('sha256').update(car.fp+hash).digest('hex').slice(0,10).toUpperCase();
  assert.equal(car.info().iphoneVerification,verification);
  assert.equal(car.info().phoneConnected,true,'authenticated phone is visible during setup');
  await confirmViewer(first.token);
  assert.equal(car.info().phoneConnected,true,'the code-paired app can connect without saving');
  now += 14999;
  assert.equal(car.info().phoneConnected,true);
  now++;
  assert.equal(car.info().phoneConnected,false,'lost foreground contact expires the indicator');
  assert.equal((await get('viewer-heartbeat','invalid')).status,401);
  assert.equal(car.info().phoneConnected,false);
  assert.equal((await get('viewer-heartbeat',first.token)).status,200);
  assert.equal(car.info().phoneConnected,true);
  const auth = {...native,Authorization:'Bearer '+first.token};
  assert.equal((await post('iphone/remember',resume,auth,false)).status,403);
  assert.equal((await post('iphone/remember',resume,{...auth,Origin:'https://bimmervision.app'})).status,403);
  assert.equal((await post('iphone/remember',{clientId:id,secret:'a'.repeat(64)},auth)).status,401);
  assert.equal(fs.existsSync(file),false);
  assert.equal((await post('iphone/remember',resume,auth)).status,200);
  assert.equal(car.info().iphoneVerification,'');
  assert.equal(fs.readFileSync(file,'utf8').includes(secret),false);
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  const phones=require('../recorder/files/remembered-iphones'),other=crypto.randomUUID();
  phones.change(file,other,'a'.repeat(64),'Other iPhone');
  const manager=new phones.SavedPhones(file),rows=manager.refresh(),own=rows.find(v=>v.label.toLowerCase().includes(id.slice(-6).toLowerCase()));
  manager.command({id:'1'.repeat(32),targets:[rows.find(v=>v!==own).id]},car);
  assert.equal(car.session.token,first.token);
  assert.equal(manager.refresh(undefined,car.session.rememberedId).find(row=>row.id===own.id).connected,true);
  let startCatalog,finishCatalog;
  const started=new Promise(resolve=>{startCatalog=resolve});
  const mediaFile=path.join(dir,'capture.bvr');fs.writeFileSync(mediaFile,Buffer.alloc(2*1024*1024));
  car.library.acquire=async()=>()=>{};car.library.resolve=async()=>mediaFile;
  car.explicitBandwidth=true;car.bandwidth=32768;
  let beganMedia;
  const began=new Promise(resolve=>{beganMedia=resolve});
  const stream=new Promise((resolve,reject)=>{
    const q=https.get({host:'127.0.0.1',port:car.boundHttpsPort,path:'/api/v1/recordings/'+id+'/capture.bvr',headers:auth,rejectUnauthorized:false},res=>{
      let received=0;res.on('data',chunk=>{received+=chunk.length;beganMedia()});
      res.on('aborted',()=>resolve(received));res.on('end',()=>resolve(received));
    });q.on('error',reject);
  });
  car.library.list=()=>new Promise(resolve=>{finishCatalog=resolve;startCatalog()});
  const pending=new Promise(resolve=>{
    const q=https.get({host:'127.0.0.1',port:car.boundHttpsPort,path:'/api/v1/recordings',headers:auth,rejectUnauthorized:false},
     res=>{res.resume();resolve(res.statusCode)});q.on('error',()=>resolve('closed'));
  });
  const editDir=path.join(dir,other);fs.mkdirSync(editDir);
  fs.writeFileSync(path.join(editDir,'capture.bvr'),'complete');
  fs.writeFileSync(path.join(editDir,'manifest.json'),JSON.stringify({id:other,schemaVersion:1,format:'bvr1',complete:true,locked:false}));
  const editLibrary=new (require('../recorder/files/library').Library)(fs.realpathSync(dir),{guard:{check:async()=>{}}});
  let releaseEdit,queueEdit;
  const held=editLibrary.lock(()=>new Promise(resolve=>{releaseEdit=resolve}));
  const queued=new Promise(resolve=>{queueEdit=resolve});
  car.library.setLocked=(...args)=>{queueEdit();return editLibrary.setLocked(...args)};
  const edit=post('recordings/'+other+'/lock',{locked:true},auth).catch(()=>'closed');
  await Promise.all([started,began,queued]);
  manager.command({id:'2'.repeat(32),targets:[own.id]},car);
  assert.equal(car.info().phoneConnected,false,'forgetting the active phone clears the indicator');
  assert.equal(await pending,'closed');finishCatalog([]);releaseEdit();await held;await editLibrary.serial;
  assert.equal(await edit,'closed');assert.equal((await editLibrary.manifest(other)).locked,false);
  const bytes=await stream;assert.ok(bytes>0&&bytes<2*1024*1024);
  assert.equal(car.session,null);assert.ok(car.code);
  assert.equal((await post('iphone/reconnect',resume)).status,401);
  assert.equal((await post('iphone/remember',resume,auth)).status,401);
  const again=await post('pair',{clientId:id,code:car.code,iphoneCommitment:hash},native,false);
  assert.equal(again.status,200);
  assert.equal((await post('iphone/remember',resume,{...native,Authorization:'Bearer '+again.token})).status,200);
  await car.stop(); await start();
  assert.equal((await post('iphone/reconnect',resume,{},true)).status,403);
  assert.equal((await post('iphone/reconnect',resume,{...native,'Sec-Fetch-Mode':'cors'})).status,403);
  assert.equal((await post('iphone/reconnect',{clientId:id,secret:'0'.repeat(64)})).status,401);
  assert.equal(car.claimed,false);
  const next = await post('iphone/reconnect',resume);
  assert.equal(next.status,200);assert.notEqual(first.token,next.token);
  assert.equal(car.info().connectionPhase,'paired');
  assert.equal(car.info().phoneConnected,true);
  await confirmViewer(next.token);
  assert.equal(car.info().browserConnected,false);
  assert.equal(car.info().phoneConnected,true,'a saved reconnect can establish native presence');
  assert.equal((await get('viewer-heartbeat',next.token,{'X-BV-Activity':'google-drive-backup'})).status,200);
  assert.equal(car.info().phoneGoogleBackup,true);
  await get('viewer-heartbeat',next.token);
  assert.equal(car.info().phoneGoogleBackup,false);
  assert.equal(car.forceDisconnect(car.info().sessionHandle),true);
  assert.equal((await post('iphone/reconnect',resume)).status,409);
  const resumed = await post('iphone/reconnect',resume,{...native,'X-BV-Reconnect':'manual'});
  assert.equal(resumed.status,200);assert.notEqual(resumed.token,next.token);
  assert.equal(car.info().phoneConnected,true,'authenticated reconnect is visible immediately');
  await confirmViewer(resumed.token);
  assert.equal((await post('pair',{clientId:crypto.randomUUID(),code:'00000000'},{})).status,409);
  lease=null;assert.equal(car.info().phoneConnected,false);assert.equal(car.alive(),false);await car.stop();await start();
  const browser = await post('pair',{clientId:crypto.randomUUID(),code:car.code,iphoneCommitment:hash},{...native,Origin:'https://bimmervision.app'});
  assert.equal(browser.status,200);assert.equal(browser.rememberPhone,undefined);
  await confirmViewer(browser.token,{Origin:'https://bimmervision.app'});
  assert.equal(car.info().viewerConnected,true);
  assert.equal(car.info().browserConnected,true);
  assert.equal(car.info().phoneConnected,false,'a ready browser is a viewer only');
  assert.equal((await post('iphone/reconnect',resume)).status,409);
  const browserHandle=car.info().sessionHandle;
  assert.equal(car.forceDisconnect('stale-handle'),false);
  assert.equal(car.forceDisconnect(browserHandle),true);
  const revoked=await get('viewer-heartbeat',browser.token).catch(()=>get('viewer-heartbeat',browser.token));
  assert.equal(revoked.status,401);
  assert.equal(car.forceDisconnect(browserHandle),false);
  assert.match(car.info().code,/^\d{8}$/);
  await car.stop();await start();
  assert.equal((await post('iphone/forget',resume)).status,200);
  assert.equal((await post('iphone/reconnect',resume)).status,401);
  const fresh=await post('pair',{clientId:id,code:car.code,iphoneCommitment:hash},native,false);
  const freshAuth={...native,Authorization:'Bearer '+fresh.token};
  assert.equal((await post('iphone/remember',resume,freshAuth)).status,200);
  background=true;
  assert.equal(car.backgroundOnly(),true);
  const offline=new phones.SavedPhones(file);
  offline.command({id:'3'.repeat(32),targets:[offline.refresh()[0].id]},car);
  assert.equal(offline.result.ok,true);assert.equal(car.session,null);
  assert.equal((await post('iphone/reconnect',resume)).status,401);
  assert.equal((await post('iphone/remember',resume,freshAuth)).status,403);
});

test('iDrive confirms the selected saved iPhone through owner-checked RAM controls', async t => {
  const {EventEmitter}=require('node:events'),{Recording}=require('../idrive/src/recording');
  const {Controls}=require('../recorder/files/main'),{UI}=require('../idrive/src/native-ui');
  const phones=require('../recorder/files/remembered-iphones');
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-forget-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'remembered-iphones.json'),other=crypto.randomUUID();
  fs.writeFileSync(file,JSON.stringify({[id]:hash}),{mode:0o600});
  phones.change(file,other,'a'.repeat(64),'Family iPhone');
  const manager=new phones.SavedPhones(file);
  const view=manager.refresh();
  assert.equal(view.length,2);assert.doesNotMatch(JSON.stringify(view),new RegExp(hash+'|'+'a'.repeat(64)));
  const target=view.find(v=>v.label.includes('Family iPhone'));
  assert.ok(target);assert.match(view.find(v=>v!==target).label,new RegExp(id.slice(-6),'i'));
  const recording=new Recording(dir,dir),controls=new Controls(dir,process.getuid());
  const rhmi=new EventEmitter(),components=new Map();
  rhmi.getByName=name=>{
    if(!components.has(name)){const c=new EventEmitter();c.setValue=async(row,_,v)=>{(c.values||(c.values=[]))[row]=v};
      c.setRowCount=async()=>{};components.set(name,c);}
    return components.get(name);
  };
  rhmi.mapEntryState=async()=>{};
  let result=null,rows=view.map(row=>({...row,connected:row.id===target.id}));
  recording.read=()=>({savedPhones:rows,forgetPhoneResult:result});
  const ui=new UI({recording,rhmi});await ui.initialize();
  ui.nativePage='ABOUT';ui.visible=true;ui.page='settings';await ui.render();
  const list=components.get('ABOUT_PHONE_LIST'),remove=components.get('ABOUT_REMOVE_PHONE');
  assert.match(list.values[view.indexOf(target)],/Connected/);
  list.emit('action',{row:view.indexOf(target)});await ui.render();
  assert.match(remove.values[0],/Family iPhone/);assert.equal((await controls.read()).forgetPhone,undefined);
  rows=[...view].reverse();await ui.render();
  remove.emit('action');await ui.render();
  const cmd=(await controls.read()).forgetPhone;
  assert.deepEqual(cmd.targets,[target.id]);
  await assert.rejects(new Controls(dir,process.getuid()+1).read(),/owned by enrolled uid/);
  assert.equal(phones.read(file)[other],'a'.repeat(64));
  manager.command(cmd);result=manager.result;rows=manager.refresh();await ui.render();
  assert.equal(result.ok,true);assert.match(components.get('ABOUT_STATUS').values[0],/removed/i);
  assert.equal(phones.read(file)[id],hash);assert.equal(phones.read(file)[other],undefined);
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  phones.change(file,other,'b'.repeat(64));
  manager.command(cmd);assert.equal(phones.read(file)[other],'b'.repeat(64));
  const restarted=new phones.SavedPhones(file);restarted.command(cmd);
  assert.equal(restarted.result.ok,false);assert.equal(phones.read(file)[other],'b'.repeat(64));
});

test('running recorder lists saved phones and removes only the confirmed enrollment without a USB drive',async t=>{
 const main=require('../recorder/files/main'),{Recording}=require('../idrive/src/recording');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-phones-service-')));
 const ram=path.join(root,'ram'),prefs=path.join(root,'prefs'),configFile=path.join(root,'hardware.json');
 const uid=process.getuid(),appDir=await main.preparePreferences(prefs,uid),registry=path.join(appDir,'remembered-iphones.json');
 fs.writeFileSync(configFile,JSON.stringify({uid,hardwareTest:true,adapterVerified:true}));
 const another=crypto.randomUUID(),phones=require('../recorder/files/remembered-iphones');
 phones.change(registry,id,hash);phones.change(registry,another,'a'.repeat(64),'My phone');
 let service;
 t.after(async()=>{if(service)await service.stop();fs.rmSync(root,{recursive:true,force:true})});
 // On the head unit the app uses a same-numbered uid and gid. Keep the actual
 // local primary group on development hosts where an unprivileged user cannot set that gid.
 const io=require('../recorder/files/io'),fchown=io.fchown;
 if(process.getgid()!==uid)t.mock.method(io,'fchown',(fd,owner,gid)=>fchown(fd,owner,gid===uid?process.getgid():gid));
 service=await main.start({root:path.resolve(__dirname,'../recorder/files'),configFile,ramRoot:ram,preferencesRoot:prefs,
   usbAdapters:{readMounts:()=>''},backup:{status:()=>({}),start:()=>{},close:async()=>{}}});
 const app=new Recording(ram,appDir);
 const view=app.read(),target=view.savedPhones.find(row=>row.label.includes('My phone'));
 assert.equal(view.savedPhones.length,2);assert.ok(target);
 assert.doesNotMatch(JSON.stringify(view.savedPhones),new RegExp(hash+'|'+'a'.repeat(64)));
 const command={id:crypto.randomBytes(16).toString('hex'),targets:[target.id]};
 app.update({forgetPhone:command});
 const limit=Date.now()+5000;
 while(app.read().forgetPhoneResult?.id!==command.id){
   assert.ok(Date.now()<limit,'recorder did not acknowledge the command');
   await new Promise(resolve=>setTimeout(resolve,25));
 }
 assert.equal(app.read().forgetPhoneResult.ok,true);
 assert.equal(app.read().savedPhones.length,1);assert.equal(phones.read(registry)[id],hash);
 assert.equal(phones.read(registry)[another],undefined);
});
