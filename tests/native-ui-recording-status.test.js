"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { UI } = require("../idrive/src/native-ui");
function screen(desk, continuous) {
  const labels = {}, progress = {},
    intent = { continuous };
  const ui = new UI({
    recording: {
      read: () => desk,
      intent: () => intent,
      update: (patch) => Object.assign(intent, patch),
    },
    rhmi: {
      openState: async () => {},
      getByName: (name) => ({
        setValue: async (row, column, value) => {
          labels[name] = value;
        },
        setProgress: async value => { progress[name] = value; },
        setVisible: async value => { progress[name + ".visible"] = value; },
      }),
    },
    nowMs: () => 0,
  });
  ui.visible = true;
  return { ui, labels, intent, progress };
}
const drive = { name: "USB", used: 1024, free: 2048, total: 3072 };
test("home exposes Remote Backup and keeps remote-full warning separate from recorder status", async () => {
  const s = screen(
    {
      state: "Recording",
      activeId: "clip",
      drive,
      backup: { configured: true, autoUpload: true, storageFull: true },
    },
    true,
  );
  await s.ui.render();
  assert.equal(s.labels.HOME_REMOTE, "Remote Backup");
  assert.match(
    s.labels.HOME_BACKUP_WARNING,
    /REMOTE BACKUP PAUSED -  REMOTE STORAGE FULL/,
  );
  assert.match(s.labels.HOME_STATUS, /Recording/);
});
test("automatic backup pause is displayed as a deliberate pause rather than capture failure", async () => {
  const s = screen(
    {
      state: "Recording paused for remote backup",
      recordingPausedForBackup: true,
      activeId: null,
      drive,
    },
    true,
  );
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /Recording paused for remote backup/);
  assert.doesNotMatch(s.labels.HOME_TITLE, /REC/);
});
test("hidden home actions cannot toggle capture while Remote Backup owns the native screen", async () => {
  const s = screen({ state: "Recording", drive }, true);
  s.ui.backupUI.active = true;
  await s.ui.press("HOME_ALL");
  assert.equal(s.intent.continuous, true);
});
test("Pause immediately stops claiming live capture while the old segment finishes", async () => {
  const desk = {
    state: "Recording",
    activeId: "segment",
    writeInProgress: true,
    drive,
    recordingCount: 4,
  };
  const s = screen(desk, true);
  await s.ui.render();
  assert.match(s.labels.HOME_TITLE, /REC/);
  await s.ui.press("HOME_ALL");
  assert.equal(s.intent.continuous, false);
  assert.equal(s.labels.HOME_ALL, "Enable recording");
  assert.match(s.labels.HOME_STATUS, /\nSaving last video · 4 recordings\n/);
  assert.doesNotMatch(s.labels.HOME_TITLE, /REC/);
  assert.match(s.labels.HOME_STATUS, /Do not disconnect - Saving last video/);
  desk.state = "Stopped";
  desk.activeId = null;
  desk.writeInProgress = false;
  desk.safeToRemove = true;
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nStopped · 4 recordings\n/);
  assert.match(s.labels.HOME_STATUS, /Safe to Remove/);
});
test("re-enabling during finalization keeps saving visible until capture actually resumes", async () => {
  const desk = {
    state: "Recording",
    activeId: "segment",
    finalizing: true,
    writeInProgress: true,
    drive,
  };
  const s = screen(desk, true);
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nSaving last video\n/);
  assert.doesNotMatch(s.labels.HOME_TITLE, /REC/);
  desk.finalizing = false;
  desk.state = "Saving last video";
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nSaving last video\n/);
  assert.doesNotMatch(s.labels.HOME_TITLE, /REC/);
  desk.state = "Recording";
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nRecording\n/);
  assert.match(s.labels.HOME_TITLE, /REC/);
});
test("Pause reports an outstanding write without an active segment and keeps USB faults visible", async () => {
  const desk = {
    state: "Stopped",
    activeId: null,
    writeInProgress: true,
    drive,
  };
  const s = screen(desk, false);
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nSaving last video\n/);
  desk.error = "USB write failed";
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nUSB write failed$/);
  assert.doesNotMatch(s.labels.HOME_TITLE, /REC/);
});
test("diagnostic USB writes keep stopped recording status and describe USB activity truthfully", async () => {
  const desk = {
    state: "Stopped",
    activeId: null,
    finalizing: false,
    writeInProgress: true,
    safeToRemove: false,
    drive,
  };
  const s = screen(desk, false);
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS, /\nStopped\n/);
  assert.match(s.labels.HOME_STATUS, /Do not disconnect - Writing to USB/);
  assert.doesNotMatch(s.labels.HOME_STATUS, /Saving last video/);
  s.ui.page = "usb";
  await s.ui.render();
  assert.match(s.labels.USB_STATUS, /Do not disconnect - Writing to USB/);
  assert.doesNotMatch(s.labels.USB_STATUS, /Saving last video/);
  desk.writeInProgress = false;
  desk.safeToRemove = true;
  await s.ui.render();
  assert.match(s.labels.USB_STATUS, /Safe to Remove/);
});
test("periodic paint refreshes Remote Backup progress while its screen is active", async () => {
  const desk = {
      state: "Recording",
      drive,
      backup: {
        configured: true,
        state: "Uploading",
        drives: [],
        completed: [],
        wifi: { eligible: true },
      },
    },
    s = screen(desk, true);
  s.ui.backupUI.active = true;
  await s.ui.paint();
  assert.match(s.labels.BACKUP_STATUS, /Uploading/);
  desk.backup.state = "Up to date";
  await s.ui.paint();
  assert.match(s.labels.BACKUP_STATUS, /Up to date/);
});
test("iDrive Back from a native submenu restores home actions and recording paint", async () => {
  const { EventEmitter } = require("node:events");
  for (const section of ["backupUI", "recordedDrivesUI"]) {
    const s = screen({state:"Recording",activeId:"clip",drive,drives:[drive]},true);
    const rhmi = new EventEmitter(), components = new Map();
    rhmi.getByName = name => {
      if (!components.has(name)) {
        const c = new EventEmitter();
        c.getId = () => ({HOME:1,REMOTE_BACKUP:200,REMOTE_BACKUP_SETUP:300,RECORDED_DRIVES:400}[name] || name);
        c.setValue = async (row,key,value) => {s.labels[name]=value;};
        components.set(name,c);
      }
      return components.get(name);
    };
    rhmi.mapEntryState = async () => {};
    rhmi.openState = async () => {};
    s.ui.rhmi = rhmi;
    await s.ui.initialize();
    s.ui[section].active = true;
    rhmi.emit("applicationStackChanged",{ROOT_APP:[1,section==="backupUI"?200:400]});
    assert.equal(s.ui[section].active,true);
    rhmi.emit("applicationStackChanged",{ROOT_APP:[1]});
    assert.equal(s.ui[section].active,false,"physical Back must release submenu ownership");
    await s.ui.press("HOME_REAR");
    assert.equal(s.ui.page,"usb");
    assert.match(s.labels.USB_STATUS,/USB storage/);
    await s.ui.back();
    await s.ui.paint();
    assert.match(s.labels.HOME_TITLE,/REC/);
  }
});
test("Connect Phone and About open native children and physical Back closes pairing", async () => {
  const {EventEmitter}=require("node:events"), s=screen({state:"Recording",activeId:"clip",drive,transfer:{on:true,url:"http://car/",code:"1234"}},true);
  const rhmi=new EventEmitter(),components=new Map(),opened=[];
  const ids={HOME:1,REMOTE_BACKUP:200,REMOTE_BACKUP_SETUP:300,RECORDED_DRIVES:400,CONNECT_PHONE:500,ABOUT:600,PHONE_HUB:900};
  rhmi.getByName=name=>{
    if(!components.has(name)){
      const c=new EventEmitter();c.getId=()=>ids[name]||name;
      c.setValue=async(row,key,value)=>{s.labels[name]=value;};c.updateResources=async()=>{};
      components.set(name,c);
    }return components.get(name);
  };
  rhmi.mapEntryState=async()=>{};rhmi.openState=async name=>{opened.push(name);rhmi.emit("applicationStackChanged",{ROOT_APP:name==="HOME"?[1]:[1,ids[name]]});};
  s.ui.rhmi=rhmi;await s.ui.initialize();
  assert.equal(s.labels.HOME_RIGHT,"Help/About");
  await s.ui.press("HOME_LEFT");
  assert.equal(opened.pop(),"PHONE_HUB");assert.equal(s.ui.visit,null);await s.ui.enterPairing();
  assert.equal(opened.pop(),"CONNECT_PHONE");assert.equal(s.ui.page,"connect");
  components.get("HOME").emit("visible",{visible:false});
  assert.equal(s.ui.visible,true);assert.ok(s.ui.visit);assert.match(s.labels.PHONE_STATUS,/Manual pairing\nIP address: car\nPairing code: 1234/);
  await s.ui.press("HOME_ALL");assert.equal(s.intent.continuous,true,"hidden home actions stay inactive");
  components.get("CONNECT_PHONE").emit("visible",{visible:false});
  rhmi.emit("applicationStackChanged",{ROOT_APP:[1]});
  assert.equal(s.ui.visible,true);
  assert.equal(s.ui.page,"home");assert.equal(s.ui.visit,null);assert.equal(s.intent.transfer.visible,false);
  await s.ui.paint();assert.equal(s.labels.HOME_RIGHT,"Help/About");
  await s.ui.press("HOME_RIGHT");assert.equal(opened.pop(),"ABOUT");assert.match(s.labels.ABOUT_STATUS,/BimmerVision/);
  await s.ui.back();assert.equal(opened.pop(),"HOME");assert.equal(s.ui.page,"home");
});
test("USB storage hides the former drive gallery and its Back action returns home", async () => {
  const {EventEmitter}=require("node:events"),desk={state:"Recording",activeId:"clip",drive,drives:[drive],volumeToken:"usb",recordedDrives:{volumeToken:"usb",drives:[],page:0,pageCount:1,total:0}},s=screen(desk,true);
  const rhmi=new EventEmitter(),components=new Map(),opened=[];
  const ids={HOME:1,USB_STORAGE:700,RECORDED_DRIVES:400};
  rhmi.getByName=name=>{if(!components.has(name)){const c=new EventEmitter();c.getId=()=>ids[name]||name;c.setValue=async(row,key,value)=>{s.labels[name]=value;};c.updateResources=async()=>{};components.set(name,c);}return components.get(name);};
  rhmi.mapEntryState=async()=>{};
  rhmi.openState=async name=>{opened.push(name);rhmi.emit("applicationStackChanged",{ROOT_APP:name==="HOME"?[1]:name==="RECORDED_DRIVES"?[1,700,400]:[1,700]});};
  s.ui.rhmi=rhmi;await s.ui.initialize();await s.ui.press("HOME_REAR");
  assert.equal(opened.pop(),"USB_STORAGE");assert.equal(s.ui.page,"usb");assert.notEqual(s.labels.USB_REMOTE,"Recorded Drives");
  await s.ui.press("HOME_ALL");assert.equal(s.intent.continuous,true,"hidden home actions remain blocked");
  components.get("USB_REMOTE").emit("action");await new Promise(r=>setImmediate(r));
  assert.deepEqual(opened,[]);assert.equal(s.ui.nativePage,"USB_STORAGE");
  components.get("USB_AUTO").emit("action");await new Promise(r=>setImmediate(r));assert.equal(opened.pop(),"HOME");assert.equal(s.ui.page,"home");
});
test("physical Back from Google setup repaints the connected account on Remote Backup",async()=>{
 const {EventEmitter}=require("node:events"),backup={configured:false,state:"Waiting for Google sign-in",setup:{userCode:"TEST-CODE",verificationUrl:"https://www.google.com/device"},wifi:{eligible:true},drives:[],completed:[]};
 const s=screen({state:"Recording",drive,backup},true),rhmi=new EventEmitter(),components=new Map();
 const ids={HOME:1,REMOTE_BACKUP:200,REMOTE_BACKUP_SETUP:300,USB_STORAGE:700,RECORDED_DRIVES:400};
 rhmi.getByName=name=>{if(!components.has(name)){const c=new EventEmitter();c.getId=()=>ids[name]||name;c.updateResources=async()=>{};c.setValue=async(row,key,value)=>{s.labels[name]=value;};components.set(name,c);}return components.get(name);};
 rhmi.mapEntryState=async()=>{};rhmi.openState=async name=>rhmi.emit("applicationStackChanged",{ROOT_APP:name==="REMOTE_BACKUP_SETUP"?[1,200,300]:name==="REMOTE_BACKUP"?[1,200]:[1]});
 s.ui.rhmi=rhmi;await s.ui.initialize();await s.ui.press("HOME_REMOTE");await s.ui.backupUI.setup();
 backup.configured=true;backup.setup=null;backup.account="driver@example.invalid";backup.state="Google Drive connected";
 rhmi.emit("applicationStackChanged",{ROOT_APP:[1,200]});await s.ui.paint();
 assert.equal(s.ui.backupUI.page,"backup");assert.equal(s.ui.backupUI.active,true);
 assert.match(s.labels.BACKUP_ACCOUNT,/driver@example.invalid/);assert.equal(s.labels.BACKUP_STATUS,"Google Drive connected");
 assert.equal(s.ui.page,"home","native backup parent does not require reopening main menu");
});

test("Pause remains available while an attached USB recording is being recovered", async () => {
  const s = screen({setupPending:true,recovering:true,writeInProgress:true,drive}, true);
  await s.ui.render();
  assert.match(s.labels.HOME_STATUS,/Recovering recording/);
  assert.equal(s.labels.HOME_ALL,"Pause recording");
  await s.ui.press("HOME_ALL");
  assert.equal(s.intent.continuous,false);
});

test("home separates capacity, capture, USB writes and active backup",async()=>{
 const s=screen({drive,recordingCount:57,state:"Recording",activeId:"x",writeInProgress:true,backup:{state:"Uploading"}},true);
 await s.ui.render();
 assert.match(s.labels.HOME_STATUS,/57 recordings/);
 assert.match(s.labels.HOME_STATUS,/\nRecording/);
 assert.match(s.labels.HOME_STATUS,/Do not disconnect - Writing to USB/);
 assert.match(s.labels.HOME_STATUS,/Remote Backup uploading/);
});
test("a recent write delay cannot put Home in alert mode after the queue drains",async()=>{
 const desk={drive,state:"Recording",activeId:"x",metrics:{queuedBytes:0,queueLimit:64000000,usbGrace:false},
  diagnosticSummary:{likelyCause:"usb-write-pressure",queuePercent:62.5}};
 const s=screen(desk,true);
 await s.ui.render();
 assert.equal(s.labels.RECORDING_ALERT_PREVIEW,undefined);
 assert.doesNotMatch(s.labels.HOME_STATUS,/pressure|write queue/i);
 desk.diagnosticSummary.likelyCause="combined-head-unit-and-usb-pressure";
 desk.resourceWarning="Head unit CPU busy · over 95% in use";
 await s.ui.render();
 assert.match(s.labels.RECORDING_ALERT_PREVIEW,/Head unit CPU busy/);
 assert.doesNotMatch(s.labels.RECORDING_ALERT_PREVIEW,/USB write pressure|write queue/i);
});
test("Home filters recorder backlog messages but still shows imminent overflow and loss",async()=>{
 const desk={drive,state:"Recording",activeId:"x",heartbeatMonotonicUs:60000000,
  videoHealth:{lastFrameUs:60000000,incomingUs:60000000},supervision:{healthy:true,issue:"usb-pressure"},
  metrics:{lastVideoWriteMonotonicUs:60000000,queuedBytes:40000000,queueLimit:64000000,usbGrace:false},
  storageWarning:"Recording writes are falling behind."};
 const s=screen(desk,true);
 s.ui.monotonicMs=()=>60000;
 await s.ui.render();
 assert.equal(s.labels.RECORDING_ALERT_PREVIEW,undefined);
 assert.match(s.labels.HOME_TITLE,/REC/);
 for(const field of ["HOME_STATUS","HOME_ALL_PREVIEW","HOME_REAR_PREVIEW"])
   assert.doesNotMatch(s.labels[field],/falling behind|pressure/i);
 desk.metrics.queuedBytes=48000000;
 await s.ui.render();
 assert.match(s.labels.RECORDING_ALERT_PREVIEW,/buffer nearly full/i);
 desk.storageWarning="Frames dropped · slow USB flushes";
 desk.metrics.applicationDroppedPackets=8;
 await s.ui.render();
 assert.match(s.labels.RECORDING_ALERT_PREVIEW,/dropped/i);
 assert.doesNotMatch(s.labels.RECORDING_ALERT_PREVIEW,/slow USB|falling behind/i);
});
test("USB help can be opened without a drive and returns to USB storage",async()=>{
 const s=screen({drives:[]},false);
 s.ui.page="usb";s.ui.nativePage="USB_STORAGE";
 await s.ui.press("HOME_RIGHT",true);
 assert.match(s.labels.USB_STATUS,/exFAT/);
 assert.match(s.labels.USB_INFO4,/locked recordings and logs/);
 assert.equal(s.labels.USB_ALL,undefined);
 assert.equal(s.labels.USB_AUTO,"Back");
 await s.ui.back();
 assert.equal(s.ui.page,"usb");
});

test("USB speed test is available only after Pause and bound to the selected drive",async()=>{
 const desk={drive,drives:[drive],volumeToken:"volume",safeToRemove:true};
 const s=screen(desk,true);
 s.ui.page="usb";s.ui.nativePage="USB_STORAGE";
 await s.ui.press("HOME_LEFT",true);
 assert.equal(s.intent.usbSpeedTest,undefined);
 await s.ui.back();
 s.intent.continuous=false;
 await s.ui.press("HOME_LEFT",true);
 assert.match(s.labels.USB_STATUS,/Starting/);
 assert.equal(s.intent.usbSpeedTest.volumeToken,"volume");
});

test("speed action immediately opens feedback and shows only the matching result",async()=>{
 const desk={drive,drives:[drive],safeToRemove:true,volumeToken:"one",usbSpeedTest:{id:"old",mbps:1}};
 const s=screen(desk,false);s.ui.page="usb";s.ui.nativePage="USB_STORAGE";
 await s.ui.press("HOME_LEFT",true);
 assert.match(s.labels.USB_STATUS,/Starting/);
 desk.usbSpeedTest={id:s.intent.usbSpeedTest.id,result:"headroom",mbps:22.8,worstFlushMs:158};
 await s.ui.render();assert.match(s.labels.USB_STATUS,/22.8 MB\/s/);
 await s.ui.back();assert.equal(s.ui.page,"usb");
});
test("USB speed screen shows the live 90-second progress bar",async()=>{
 const s=screen({drive,volumeToken:"one",testingSpeed:true,speedTestProgress:{progress:0.42,elapsedUs:37800000,durationUs:90000000}},false);
 s.ui.page="usb";s.ui.nativePage="USB_STORAGE";await s.ui.render();
 assert.match(s.labels.USB_STATUS,/42%/);
 assert.equal(s.progress.USB_SPEED_PROGRESS,0.42);
 assert.equal(s.progress["USB_SPEED_PROGRESS.visible"],true);
 await s.ui.press("HOME_RIGHT",true);
 assert.equal(s.progress["USB_SPEED_PROGRESS.visible"],false);
});

test("all USB help rows exist in the iDrive layout and include port troubleshooting",async()=>{
 const s=screen({drives:[]},false);s.ui.page="usb";s.ui.nativePage="USB_STORAGE";await s.ui.press("HOME_RIGHT",true);
 const xml=require("fs").readFileSync(require.resolve("../idrive/rhmiData/uiDescriptions/ID7/application.xml"),"utf8").split('id="700" type="state"')[1];
 const components=require("../idrive/rhmiData/uiDescriptions/ID7/uiDescription.json").containers["700"].components;
 for(const [id,row] of Object.entries(components).filter(([,r])=>/^USB_INFO/.test(r.name))){
   assert.ok(xml.includes('component id="'+id+'"'));assert.ok(s.labels[row.name]);
 }
 assert.match(Object.values(s.labels).join(" "),/another USB data port/i);
});
test("the borderline PNY result gives a recording decision",async()=>{
 const desk={drive,volumeToken:"one",safeToRemove:true};const s=screen(desk,false);
 s.ui.page="usb";s.ui.nativePage="USB_STORAGE";await s.ui.press("HOME_LEFT",true);
 desk.usbSpeedTest={id:s.intent.usbSpeedTest.id,result:"limited",mbps:4.2,worstFlushMs:2173};await s.ui.render();
 assert.match(s.labels.USB_STATUS,/not recommended for recording/i);
});

test("Paused recordings are browsable without a gear signal, but stale status and recording intent block entry",async()=>{
 const t=process.hrtime(),now=t[0]*1e6+t[1]/1000;
 const desk={drive,drives:[drive],recordingsAvailable:true,recordingEnabled:false,heartbeatMonotonicUs:now};
 const s=screen(desk,false);
 let enabled,enters=0;
 s.ui.rhmi.getByName=name=>({setValue:async(row,col,v)=>{s.labels[name]=v},setEnabled:async v=>{if(name==="HOME_FRONT")enabled=v}});
 s.ui.playbackUI.enter=async()=>{enters++};
 await s.ui.render();assert.equal(enabled,true);await s.ui.press("HOME_FRONT");
 s.intent.continuous=true;await s.ui.render();assert.equal(enabled,true);assert.match(s.labels.HOME_FRONT_PREVIEW,/Pause recording/);await s.ui.press("HOME_FRONT");
 s.intent.continuous=false;desk.recordingEnabled=true;await s.ui.render();assert.equal(enabled,true);assert.match(s.labels.HOME_FRONT_PREVIEW,/Pause recording/);
 desk.recordingEnabled=false;desk.recordingsAvailable=false;await s.ui.render();assert.equal(enabled,true);assert.match(s.labels.HOME_FRONT_PREVIEW,/Select to browse/);await s.ui.press("HOME_FRONT");
 desk.recordingsAvailable=true;desk.heartbeatMonotonicUs=now-2500000;await s.ui.render();assert.equal(enabled,true);assert.match(s.labels.HOME_FRONT_PREVIEW,/Pause recording/);await s.ui.press("HOME_FRONT");
 assert.equal(enters,2);
});

test("recording preview preserves all alerts, USB safety, and a stable body across REC blinks",async()=>{
 const desk={state:"Recording",activeId:"clip",drive,recordingCount:42,writeInProgress:true};
 const s=screen(desk,true),props=[];
 const component=s.ui.rhmi.getByName;
 s.ui.rhmi.getByName=name=>Object.assign(component(name),{setProperty:async(key,value)=>props.push([name,key,value])});
 await s.ui.render();
 const body=s.labels.HOME_ALL_PREVIEW,title=s.labels.HOME_TITLE;
 assert.match(body,/Writing to USB/);assert.match(body,/Do not disconnect/);
 s.ui.nowMs=()=>500;await s.ui.render();
 assert.notEqual(s.labels.HOME_TITLE,title);assert.equal(s.labels.HOME_ALL_PREVIEW,body);
 Object.assign(desk,{error:"Recorder write failed",storageWarning:"USB almost full",resourceWarning:"CPU busy"});
 s.ui.message="Drive changed";await s.ui.render();
 for(const line of [desk.error,desk.storageWarning,desk.resourceWarning,s.ui.message,"Do not disconnect"])
   assert.ok(s.labels.RECORDING_ALERT_PREVIEW.includes(line));
 assert.deepEqual(props.pop(),["HOME_ALL","Preview",1008]);
 Object.assign(desk,{error:null,storageWarning:null,resourceWarning:null});s.ui.message="";await s.ui.render();
 assert.deepEqual(props.pop(),["HOME_ALL","Preview",1002]);
});

test("recording preview distinguishes active app and browser connections from stored approvals",async()=>{
 const desk={state:"Recording",drive,activeId:"clip",savedPhones:[{}],transfer:{paired:true},tailscale:{paired:true}};
 const s=screen(desk,true),get=s.ui.rhmi.getByName; let picture;
 s.ui.rhmi.getByName=name=>name==="HOME_ALL_PREVIEW"?{setValue:async(row,column,value)=>{if(column==="Illustration")picture=value;}}:get(name);
 for(const [phone,browser,tail,expected] of [[false,false,false,"offline"],[true,false,false,"phone"],[false,true,false,"browser"],[false,false,true,"browser"],[true,false,true,"both"],[false,false,false,"offline"]]){
  desk.transfer.phoneConnected=phone;desk.transfer.browserConnected=browser;desk.tailscale.browserConnected=tail;
  await s.ui.render();assert.equal(picture,"recorder-active-"+expected+".png");
 }
});

test("USB page shows the recorder reserve and separates write stalls from flushes",async()=>{
 const selected={...drive,reserveBytes:12300000000,free:5200000000,total:123000000000,filesystem:"texfat"};
 const desk={drive:selected,drives:[selected],safeToRemove:true,volumeToken:"one"};
 const s=screen(desk,false);s.ui.page="usb";s.ui.nativePage="USB_STORAGE";
 await s.ui.render();
 assert.match(s.labels.USB_STATUS,/reserve 11.5 GiB/i);
 await s.ui.press("HOME_LEFT",true);
 desk.usbSpeedTest={id:s.intent.usbSpeedTest.id,result:"limited",mbps:17,worstWriteMs:3111,
   worstFlushMs:111,stallCount:1,estimatedRecoveryMs:250,estimatedPeakBytes:9000000,backlogRemaining:false};
 await s.ui.render();
 assert.match(s.labels.USB_INFO1,/3111 ms.*111 ms/);
 assert.match(s.labels.USB_INFO2,/1.*stall/i);
 assert.match(s.labels.USB_INFO3,/250 ms/);
 desk.usbSpeedTest.backlogRemaining=true;
 await s.ui.render();assert.match(s.labels.USB_INFO3,/pending/i);
});
