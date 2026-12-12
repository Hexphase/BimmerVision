'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { Recording } = require('../idrive/src/recording');
const { Controls } = require('../recorder/files/main');
const { Transfer } = require('../recorder/files/transfer');

function fixture(t) {
 const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-car-settings-')));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const uid=process.getuid(), local=new Recording(dir,dir), controls=new Controls(dir,uid,null,dir);
 local.update({continuous:false,transfer:{visit:'qr1',visible:true,localWifi:false}});
 const drives=['A','B'].map(id=>({id,name:'USB '+id,mount:'/media/'+id,device:'/dev/example'+id}));
 const desk={drive:drives[0],drives,state:'Stopped', backup:{configured:true,autoUpload:false}};
 const backup={command:async(c,check)=>{if(check)check();for(const k of ['autoUpload','pauseRecording','doNotBackupWhileDriving','onlyLockedDrives'])if(typeof c[k]==='boolean')desk.backup[k]=c[k];}};
 const {CarSettings}=require('../recorder/files/car-settings');
 const settings=new CarSettings({directory:dir,ram:dir,uid,controls,status:()=>desk,backup:()=>backup});
 const modify=(key,value)=>settings.update({schemaVersion:1,changes:{[key]:value}},()=>{});
 return {dir,settings,modify,local,controls,desk};
}
test('phone and iDrive use the same durable settings and per-visit Wi-Fi choice',async t=>{
 const {settings,modify,local,controls,desk}=fixture(t);
 let result=await settings.read();assert.equal(result.schemaVersion,1);
 assert.equal(result.values.selectedDriveId,result.drives[0].id);assert.equal(result.drives[0].name,'USB A');
 assert.ok(!JSON.stringify(result).includes('/media/'));assert.ok(!JSON.stringify(result).includes('/dev/'));
 await modify('tailscaleEnabled',true);assert.equal(local.tailscaleEnabled(),true);
 local.setTailscaleEnabled(false);assert.equal((await settings.read()).values.tailscaleEnabled,false);
 await modify('widgetLockOnTap',true);assert.equal(local.widgetLocksOnTap(),true);
 local.setWidgetLocksOnTap(false);assert.equal((await settings.read()).values.widgetLockOnTap,false);
 await modify('recordingEnabled',true);assert.equal(local.intent().continuous,true);assert.equal((await controls.read()).continuous,true);
 local.update({continuous:false});assert.equal((await settings.read()).values.recordingEnabled,false);
 await modify('selectedDriveId',result.drives[1].id);assert.equal((await controls.read()).volume,'/media/B');
 assert.equal(local.intent().volume,'/media/B');local.update({volume:'/media/A'});assert.equal((await settings.read()).values.selectedDriveId,result.drives[0].id);
 await modify('localWifi',true);assert.equal(local.visitWifi('qr1',false),true);
 local.update({transfer:{visit:'qr2',visible:true,localWifi:false}});assert.equal((await settings.read()).values.localWifi,false);
 await modify('continuousPhone',true);await modify('localWifi',true);
 assert.equal(local.continuousPhoneLocal(),true);assert.equal((await settings.read()).values.continuousPhone,true);
 await modify('autoUpload',true);await modify('pauseRecording',true);await modify('doNotBackupWhileDriving',true);await modify('onlyLockedDrives',true);
 assert.deepEqual(desk.backup,{configured:true,autoUpload:true,pauseRecording:true,doNotBackupWhileDriving:true,onlyLockedDrives:true});
});
test('guarded settings reject unsupported changes, active-drive switches and invalid backup states',async t=>{
 const {settings,modify,local,desk}=fixture(t);
 for(const body of [{schemaVersion:2,changes:{recordingEnabled:true}},{schemaVersion:1,changes:{deleteAll:true}},
   {schemaVersion:1,changes:{continuousPhone:1}},{schemaVersion:1,changes:{autoUpload:true,pauseRecording:true}},
   {schemaVersion:1,changes:{selectedDriveId:'/media/B'}},{schemaVersion:1,changes:{recordingEnabled:true},action:'deleteAll'}]){
   await assert.rejects(settings.update(body,()=>{}));
 }
 assert.equal(local.intent().continuous,false);
 const target=(await settings.read()).drives[1].id;desk.activeId='recording';
 await assert.rejects(modify('selectedDriveId',target),e=>e.statusCode===409);
 delete desk.activeId;desk.drive=null;await assert.rejects(modify('recordingEnabled',true),e=>e.statusCode===409);
 await assert.rejects(modify('pauseRecording',true),e=>e.statusCode===409);
 desk.backup.configured=false;await assert.rejects(modify('autoUpload',true),e=>e.statusCode===409);
 await assert.rejects(settings.update({schemaVersion:1,changes:{widgetLockOnTap:true}},()=>{throw Error('Revoked');}));
 assert.equal(local.widgetLocksOnTap(),false);
});
test('only a native TLS session holding its original secret may read or edit settings',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bv-settings-auth-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const secret=crypto.randomBytes(32).toString('hex'),digest=crypto.createHash('sha256').update(secret).digest('hex');
 const key=path.join(dir,'key'),cert=path.join(dir,'cert'),clientId=crypto.randomUUID();
 require('node:child_process').execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-days','1'],{stdio:'ignore'});
 let value=false;
 const car=new Transfer({host:'127.0.0.1',port:0,httpsPort:0,library:{},rememberedPhonesFile:path.join(dir,'phones'),
  tls:{key:fs.readFileSync(key),cert:fs.readFileSync(cert)},nowMs:()=>1000,lease:()=>({visit:'visit',atMs:1000}),
  carSettings:{read:()=>({schemaVersion:1,value}),update:async(body,authorize)=>{authorize();value=body.changes.widgetLockOnTap;return {schemaVersion:1,value};}}});
 await car.visit('visit',1000);t.after(()=>car.stop());
 function req(route,method,body,headers,tls=true){
  const transport=tls?require('node:https'):require('node:http');
  return new Promise((resolve,reject)=>{const q=transport.request({host:'127.0.0.1',port:tls?car.boundHttpsPort:car.boundHttpPort,path:'/api/v1/'+route,method,rejectUnauthorized:false,headers},r=>{let text='';r.on('data',b=>text+=b);r.on('end',()=>resolve({status:r.statusCode,json:JSON.parse(text)}));});q.on('error',reject);q.end(body&&JSON.stringify(body));});
 }
 const native={'x-bv-iphone':'1'};const pair=await req('pair','POST',{clientId,code:car.code,iphoneCommitment:digest},native,false);
 assert.equal(pair.json.capabilities.carSettingsVersion,1);
 const auth={...native,authorization:'Bearer '+pair.json.token,'x-bv-iphone-proof':secret};
 const patch={schemaVersion:1,changes:{widgetLockOnTap:true}};
 assert.equal((await req('settings','PATCH',patch,auth,false)).status,403);
 assert.equal((await req('settings','GET',null,{...auth,origin:'https://bimmervision.app'})).status,403);
 assert.equal((await req('settings','GET',null,{...auth,'x-bv-iphone-proof':'a'.repeat(64)})).status,401);
 assert.equal((await req('settings','PATCH',patch,{...auth,'x-bv-iphone-proof':''})).status,401);
 assert.equal((await req('settings','GET',null,auth)).json.value,false);
 assert.equal((await req('settings','PATCH',patch,auth)).json.value,true);
 assert.equal((await req('iphone/remember','POST',{clientId,secret},auth)).status,200);
 let entered, resume;
 const waiting=new Promise(ok=>entered=ok);
 const release=new Promise(ok=>resume=ok);
 car.carSettings.update=async(body,authorize)=>{entered();await release;authorize();value=false;return {value};};
 const pending=req('settings','PATCH',{schemaVersion:1,changes:{widgetLockOnTap:false}},auth);
 await waiting;
 require('../recorder/files/remembered-iphones').change(car.rememberedPhonesFile,clientId,null);
 resume();
 assert.equal((await pending).status,401);
 assert.equal(value,true);
 assert.equal((await req('settings','GET',null,auth)).status,401);
});

test('car backup settings persist through the real service and a queued command rechecks authorization',async t=>{
 const {settings,desk,dir}=fixture(t),{BackupService}=require('../recorder/files/backup-service');
 const store=path.join(dir,'backup');const backup=new BackupService({directory:store,context:()=>({})});
 await backup.init();t.after(()=>backup.close());
 backup.worker.data.account={generation:'fixture-account',email:'private@example.invalid',refreshToken:'fixture-private'};
 await backup.worker.save();
 settings.options.backup=()=>backup;
 settings.options.status=()=>Object.assign({},desk,{backup:backup.status()});
 await settings.update({schemaVersion:1,changes:{autoUpload:true}},()=>{});
 await settings.update({schemaVersion:1,changes:{pauseRecording:true}},()=>{});
 const snapshot=await settings.read();assert.ok(!JSON.stringify(snapshot).includes('fixture-private'));
 assert.ok(!JSON.stringify(snapshot).includes('private@'));
 let release;backup.commands=new Promise(resolve=>release=resolve);
 let called=0;
 const pending=settings.update({schemaVersion:1,changes:{onlyLockedDrives:true}},()=>{if(++called>1)throw Object.assign(Error('Session closed'),{statusCode:401});});
 release();
 await assert.rejects(pending,e=>e.statusCode===401);
 const persisted=JSON.parse(fs.readFileSync(path.join(store,'state.json')));
 assert.equal(persisted.settings.autoUpload,true);
 assert.equal(persisted.settings.pauseRecording,true);
 assert.equal(persisted.settings.onlyLockedDrives,false);
});

test('a mobile choice syncs without a car Google account and survives a restart', async t=>{
 const {settings,desk,dir,local,modify,controls}=fixture(t);
 const {BackupService}=require('../recorder/files/backup-service');
 const options={directory:path.join(dir,'backup'),context:()=>({})};
 let service=await new BackupService(options).init();
 t.after(()=>service.close());
 settings.options.backup=()=>service;
 settings.options.status=()=>({...desk,backup:service.status()});
 const initial=await settings.read();
 assert.equal(initial.values.backupMethod,'mobile');
 assert.equal(initial.backupMethodSelected,false);
 assert.equal(initial.values.autoBackupLockedBMW,false);
 await assert.rejects(modify('backupMethod','other'),{statusCode:400});
 await assert.rejects(modify('autoBackupLockedBMW','true'),{statusCode:400});
 await modify('sleepRecording',true);
 assert.equal(local.sleepRecording(),true);
 local.setSleepRecording(false);
 assert.equal((await settings.read()).values.sleepRecording,false);
 await modify('recordingEnabled',true);
 assert.equal((await controls.read()).continuous,true);
 await modify('recordingEnabled',false);
 assert.equal(local.intent().continuous,false);
 await service.command({action:'method',backupMethod:'mobile',id:'from-idrive'});
 await service.close();
 service=await new BackupService(options).init();
 const selected=await settings.read();
 assert.equal(selected.backupMethodSelected,true);
 assert.equal(selected.values.autoBackupLockedBMW,true);
 assert.equal(selected.backupConfigured,false);
 assert.equal(service.hasWork(),false);
 await modify('autoBackupLockedBMW',false);
 assert.equal(service.status().autoBackupLockedBMW,false);
 await modify('backupMethod','idriveWifi');
 assert.equal(service.status().backupMethod,'idriveWifi');
 await assert.rejects(modify('autoBackupLockedBMW',true),{statusCode:409});
 await modify('backupMethod','mobile');
 assert.equal(service.status().autoBackupLockedBMW,true);
});

test('existing Wi-Fi backups keep their account and queue when switching methods',async t=>{
 const {settings,desk,dir,modify}=fixture(t);
 const {BackupService}=require('../recorder/files/backup-service');
 const service=await new BackupService({directory:path.join(dir,'backup'),context:()=>({})}).init();
 t.after(()=>service.close());
 settings.options.backup=()=>service;
 settings.options.status=()=>({...desk,backup:service.status()});
 const data=service.worker.data;
 data.account={generation:'car-account'};
 data.settings.autoUpload=true;
 data.settings.pauseRecording=true;
 data.queue=[{manual:true,done:false}];
 assert.equal((await settings.read()).values.backupMethod,'idriveWifi');
 assert.equal(service.hasWork(),true);
 await modify('backupMethod','mobile');
 assert.equal(service.hasWork(),false);
 assert.equal(service.status().pauseRecording,false);
 assert.equal(service.status().autoUpload,false);
 await service.tick();
 assert.equal(service.wifiProbeCount,0);
 await assert.rejects(modify('autoUpload',true),{statusCode:409});
 assert.equal(data.queue.length,1);
 assert.equal(data.account.generation,'car-account');
 await modify('backupMethod','idriveWifi');
 assert.equal(service.status().autoBackupLockedBMW,false);
 assert.equal(service.status().autoUpload,false);
 assert.equal(service.hasWork(),true);
 await modify('autoUpload',true);
 assert.equal(service.status().autoUpload,true);
});
