'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const {UI} = require('../idrive/src/native-ui');
const uiDir = path.join(__dirname, '../idrive/rhmiData/uiDescriptions/ID8');
const {containers} = require(path.join(uiDir,'uiDescription.json'));

test('ID8 list layouts have matching native components and no ID7 previews', () => {
  const xml = fs.readFileSync(path.join(uiDir,'application.xml'),'utf8');
  assert.doesNotMatch(xml,/ContentPreview|LT_PreviewTable|LT_Button_1Row/);
  const ids = [...xml.matchAll(/<component id="(\d+)" type="([^"]+)"/g)].map(m=>m[1]+':'+m[2]);
  const declared = Object.values(containers).flatMap(c=>Object.entries(c.components).map(([id,x])=>id+':'+x.type));
  assert.deepEqual(ids.sort(),declared.sort());
  assert.equal(new Set(ids.map(x=>x.split(':')[0])).size,ids.length);
  assert.equal(containers[500].components[509].rows[0].Graphic.value,'pairing-qr.png');
  const widget = require('../idrive/rhmiDataStartWidget/application.json').application;
  assert.deepEqual(widget.uiDescriptions[0].hmi,['ID8']);
  assert.equal(require('../idrive/rhmiDataStartWidget/uiDescriptions/ID8/uiDescription.json')
    .containers[500].components[501].properties.UUID.value,widget.uuid);
});

test('ID8 menu navigates the packaged screens and writes supported cells',async t=>{
  const rhmi = new EventEmitter(), views = new Map(), errors = [];
  for (const state of Object.values(containers)) {
    for (const item of [state,...Object.values(state.components)]) {
      const c = new EventEmitter();
      c.setValue = async (row,key,value)=>{
        assert.ok(item.rows?.[0]?.[key],item.name+' has no '+key);
        c.value=value;
      };
      c.setVisible = async v=>{c.visible=v;};
      c.setRowSelected = async (row,v)=>{c.checked=v;};
      views.set(item.name,c);
    }
  }
  const get = rhmi.getByName = n=>views.get(n);
  rhmi.mapEntryState = rhmi.openEntryState = async()=>{};
  rhmi.openState = async n=>assert.ok(get(n),n);
  const drive={name:'USB',mount:'/media/USB',free:1e9,total:2e9,used:1e9};
  const desk={drive,drives:[drive],savedPhones:[],state:'Stopped',transfer:{code:'12345678'},backup:{configured:false}};
  let sleep=false;
  const recording={read:()=>desk,intent:()=>({}),update(){},sleepRecording:()=>sleep,setSleepRecording:v=>{sleep=v;}};
  const ui=new UI({rhmi,recording,report:e=>errors.push(e)});
  t.after(()=>ui.close());
  await ui.initialize();
  await ui.openMenu();
  assert.equal(get('HOME_STATUS').visible,true);
  await ui.press('HOME_LEFT');
  assert.equal(ui.page,'phoneHub');
  assert.match(get('SUMMARY_DEVICES').value,/0 saved/);
  await ui.enterPairing();
  assert.match(get('PHONE_STATUS').value,/12345678/);
  desk.transfer={paired:true,sessionHandle:'current',clientKind:'phone'};
  await ui.paint();
  assert.equal(get('SESSION_ACTIVITY').visible,true);
  assert.match(get('SESSION_ACTIVITY').value,/Phone connected/);
  await ui.back();
  for(const [row,page] of [['HUB_DEVICES','devices'],['HUB_TAIL','tailDetail'],['HUB_RATE','rateDetail']]){
    get(row).emit('action');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(ui.page,page);
    await ui.back();
  }
  await ui.back();
  await ui.press('HOME_RIGHT');
  get('ABOUT_RECORDING_SLEEP').emit('change',{selected:true});
  await ui.render();
  assert.equal(sleep,true);
  assert.equal(get('ABOUT_RECORDING_SLEEP').checked,true);
  await ui.back();
  await ui.press('HOME_REAR');
  assert.match(get('USB_STATUS').value,/USB/);
  await ui.back();
  await ui.press('HOME_REMOTE');
  await ui.paint();
  assert.ok(get('BACKUP_STATUS').value);
  assert.deepEqual(errors,[]);
});

test('parked playback finds clips in the beta recorder USB folder',async t=>{
  const {ParkedRecordings}=require('../idrive/src/parked-recordings');
  const mount=fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'bv8-gallery-')));
  t.after(()=>fs.rmSync(mount,{recursive:true,force:true}));
  const id=require('node:crypto').randomUUID();
  const dir=path.join(mount,'BimmerVision-iD8-Beta',id);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({id,format:'bvr1',durationSeconds:10,complete:true}));
  const gallery=new ParkedRecordings({desk:()=>({drive:{mount},volumeToken:'usb'}),update(){},async openNativePage(){},async render(){}});
  await gallery.enter();
  assert.deepEqual(gallery.clips.map(c=>c.id),[id]);
  gallery.leave();
});
