'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const io = require('../recorder/files/io');
const {Recorder} = require('../recorder/files/recorder');
const {DriveWriteFault} = require('../recorder/files/recording-read-budget');
function temp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-trip-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('drive restriction survives service restarts and requires a verified off-to-ready change', async t => {
  const dir = temp(t), uid = process.getuid();
  function restart() { return new DriveWriteFault(dir,uid); }
  let trip = restart();
  assert.equal(trip.latched,false);
  await trip.fault();
  trip = restart();
  assert.equal(trip.latched,true);
  await trip.observe({validated:true,driveReady:true});
  await trip.observe({validated:false,vehicleOff:true});
  await trip.observe({validated:true,driveReady:true});
  assert.equal(trip.latched,true);
  await trip.observe({validated:true,vehicleOff:true});
  trip = restart();
  assert.equal(trip.latched,true);
  await trip.observe({validated:false,driveReady:true});
  assert.equal(trip.latched,true);
  await trip.observe({validated:true,driveReady:true});
  assert.equal(trip.latched,false);
  assert.equal(restart().latched,false);
});
for (const operation of ['writeAll','fsync','close','rename']) {
  test('recorder latches '+operation+' failure during a real clip save',async t => {
    const root = temp(t), faults = [];
    const recorder = new Recorder({root,guard:{check:async()=>{}},onWriteFault:e=>faults.push(e.message)});
    t.after(()=>recorder.stop());
    recorder.event({type:'test'},recorder.nowUs());
    while(recorder.running) await recorder.running;
    assert.ok(recorder.current && !recorder.error);
    const original=io[operation], fd=recorder.current.fd;
    let failed=false;
    io[operation]=async function(target,...args){
      if (!failed && (operation==='rename' || target===fd)) {
        failed=true;
        if(operation==='close')await original.call(this,target,...args);
        throw Object.assign(Error('injected '+operation),{code:'EIO'});
      }
      return original.call(this,target,...args);
    };
    try { await recorder.stop('user'); } finally { io[operation]=original; }
    assert.equal(failed,true);
    assert.deepEqual(faults,['injected '+operation]);
    assert.equal(recorder.status().metrics.writeErrors,1);
  });
}

test('service keeps fault across pause and restart, then releases its vehicle-state subscriptions on the next drive',async t => {
  const main=require('../recorder/files/main'), {EventEmitter}=require('events');
  const dir=temp(t), media=path.join(dir,'media'), drive=path.join(media,'USB'), hardware=path.join(dir,'hardware.json');
  fs.mkdirSync(media); fs.mkdirSync(drive);
  fs.writeFileSync(hardware,JSON.stringify({uid:process.getuid(),hardwareTest:true,adapterVerified:true}));
  let receiver, vehicle=null, starts=0, closes=0, continuous=true, service;
  function child() {
    const c=new EventEmitter();
    c.stdin=new EventEmitter(); c.stdin.write=()=>true; c.stdin.end=()=>{};
    c.stdout=new EventEmitter(); c.stderr=new EventEmitter();
    c.kill=signal=>{c.signalCode=signal;c.emit('exit',0,signal);};
    return c;
  }
  const options={root:path.resolve(__dirname,'../recorder/files'),configFile:hardware,
    ramRoot:path.join(dir,'ram'),preferencesRoot:path.join(dir,'preferences'),cacheDir:path.join(dir,'cache'),
    controls:{read:async()=>({continuous,transfer:{visible:false}}),write:async()=>{}},
    backup:{status:()=>({configured:false}),start(){},cancel(){},close:async()=>{}},
    usbAdapters:{mediaRoot:media,readMounts:()=>'/dev/fake '+drive+' vfat rw 0 0',
      deviceIdentity:()=>'usb',linkSpeed:()=>480,space:async()=>({total:1e9,free:1e9}),remount:false},
    spawnReceiver:()=>receiver=child(),spawnCamera:child,spawnPerception:child,spawnMirror:child,
    createDriveState:()=>({start(){starts++;},snapshot:()=>vehicle,close:async()=>{closes++;}})};
  async function until(predicate) {
    for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,25));}
    assert.fail('service state transition timed out');
  }
  const write=io.writeAll; let fault=true;
  t.after(async()=>{io.writeAll=write;if(service)await service.stop();});
  service=await main.start(options);
  io.writeAll=async function(fd,data,...rest) {
    if(fault && data.toString('ascii',0,4)==='BVR1'){
      fault=false;throw Object.assign(Error('write failed'),{code:'EIO'});
    }
    return write(fd,data,...rest);
  };
  const frame=Buffer.alloc(22);frame.write('CAMP');frame.writeUInt32LE(14,4);
  frame[8]=128;frame[9]=224;frame.writeUInt16BE(1,10);frame.writeUInt32BE(1,12);
  frame.writeUInt32BE(1,16);frame[20]=101;frame[21]=136;
  receiver.stdout.emit('data',frame);
  await until(()=>service.status(true).recordingWriteFaultLatched);
  continuous=false;
  await until(()=>!service.status(true).recordingTransferActive && !service.status(true).finalizing && starts===1);
  assert.equal(new (require('../recorder/files/recording-read-budget').RecordingReadBudget)().limit(service.status(true),0),0);
  await service.stop();service=null;
  continuous=true;vehicle={validated:true,driveReady:true};
  service=await main.start(options);
  await until(()=>starts===2 && service.status(true).recordingTransferActive);
  assert.equal(service.status().recordingWriteFaultLatched,true);
  assert.equal(closes,1);
  vehicle={validated:true,vehicleOff:true};
  await until(()=>JSON.parse(fs.readFileSync(path.join(dir,'preferences','drive-write-fault-'+process.getuid()+'.json'),'utf8'))==='off');
  vehicle={validated:true,driveReady:true};
  await until(()=>!service.status().recordingWriteFaultLatched && closes===2);
  await service.stop();service=null;
});
