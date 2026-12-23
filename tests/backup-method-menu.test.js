'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
for(const [model,root] of [['7','..']]){
 test('iDrive '+model+' separates mobile backup from car Wi-Fi and suppresses checkbox echoes',async()=>{
  const {RemoteBackupUI}=require(root+'/idrive/src/remote-backup-ui');
  const layout=require(root+'/idrive/rhmiData/uiDescriptions/ID'+model+'/uiDescription.json');
  const items={},commands=[];
  for(const screen of Object.values(layout.containers)){
   items[screen.name]={};
   for(const c of Object.values(screen.components||{})){
    items[c.name]={setValue(row,key,value){this[key]=value;},setVisible(v){this.visible=v;},
      setEnabled(v){this.enabled=v;},setRowSelected(row,selected){this.selected=selected;if(this.change)this.change({selected});}};
   }
  }
  let backup={backupMethod:'mobile',backupMethodSelected:false,configured:false};
  const owner={visible:true,component:n=>items[n],desk:()=>({backup}),listen:(c,key,fn)=>{c[key]=fn;},
    update:patch=>commands.push(patch.backupCommand),rhmi:{openState(){}},render(){}};
  const ui=new RemoteBackupUI(owner);
  ui.initialize();await ui.open();
  assert.equal(items.BACKUP_PHONE.Text,"1. Phone (Recommended)");
  assert.equal(items.BACKUP_TITLE.Text,"Choose backup method");
  assert.match(items.BACKUP_SETUP.Text,/iDrive Wi-Fi/);
  assert.equal(items.BACKUP_ACCOUNT.Text,'Connect Phone');
  backup.wifiBlockedByRecording=true;await ui.render();
  assert.equal(items.BACKUP_SETUP.enabled,false);
  assert.match(items.BACKUP_STATUS.Text,/pause recording/i);
  items.BACKUP_SETUP.action();await new Promise(setImmediate);
  assert.equal(commands.length,0);
  backup.wifiBlockedByRecording=false;await ui.render();
  assert.equal(items.BACKUP_SETUP.enabled,true);
  assert.equal(items.BACKUP_PAUSE.visible,false);
  assert.equal(items.BACKUP_HISTORY.visible,false);
  assert.equal(commands.length,0);
  items.BACKUP_PHONE.action();await new Promise(setImmediate);
  assert.equal(commands[0].backupMethod,'mobile');
  assert.equal(commands[0].autoBackupLockedBMW,true);
  backup={...backup,backupMethodSelected:true,autoBackupLockedBMW:true};
  await ui.render();
  assert.equal(items.BACKUP_AUTO.selected,true);
  assert.equal(commands.length,1);
  items.BACKUP_AUTO.change({selected:false});
  assert.equal(commands[1].autoBackupLockedBMW,false);
  assert.equal(items.BACKUP_PHONE.Text,"Change backup method");
  assert.equal(items.BACKUP_SETUP.visible,false);
  assert.equal(items.BACKUP_ACCOUNT.visible,true);
  items.BACKUP_PHONE.action();await new Promise(setImmediate);
  items.BACKUP_SETUP.action();await new Promise(setImmediate);
  assert.equal(commands[2].backupMethod,'idriveWifi');
  backup={backupMethod:'idriveWifi',backupMethodSelected:true,configured:false};
  await ui.render();
  assert.equal(items.BACKUP_ACCOUNT.Text,'Set up Google Drive');
  assert.equal(items.BACKUP_AUTO.enabled,false);
  backup.configured=true;backup.autoUpload=true;
  await ui.render();
  assert.equal(items.BACKUP_PAUSE.visible,false);
  backup.wifiBlockedByRecording=true;await ui.render();
  assert.match(items.BACKUP_STATUS.Text,/pause recording/i);
  assert.equal(items.BACKUP_AUTO.enabled,true,'can still turn off an enabled preference');
  backup.wifiBlockedByRecording=false;await ui.render();
  assert.equal(items.BACKUP_AUTO.Text,'Auto Upload on Wi-Fi');
  assert.equal(commands.length,3);
  items.BACKUP_AUTO.change({selected:false});
  assert.equal(commands[3].autoUpload,false);
 });
}
