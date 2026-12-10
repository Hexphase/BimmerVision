'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const setup = require('../recorder/files/setup');
const manifest = require('../idrive/mgu-app.json');

test('Store advertises a distinct ID8 app and recorder', () => {
  assert.deepEqual(manifest.mguHmi, ['ID8']);
  assert.equal(manifest.id, 'bimmervision-id8-beta');
  assert.ok(manifest.requires['bimmervision-id8-recorder']);
});

test('runtime accepts ID8 with the shipped x86 receiver and checks the installed beta identity', t => {
  assert.doesNotThrow(() => setup.platform({platform: 'linux', arch: 'x64', id8: true}));
  assert.throws(() => setup.platform({platform: 'linux', arch: 'arm64', id8: true}), /x86-64/);
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bv-beta-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const dir = path.join(root, 'oap_12300', 'source');
  fs.mkdirSync(dir, {recursive: true});
  const pkg = path.join(dir, 'package.json');
  fs.writeFileSync(pkg, JSON.stringify({name: 'bimmervision', version: '0.2.105'}));
  const options = {oapRoot: root, registry: path.join(root, 'registry')};
  assert.equal(setup.findApp(options), null);
  fs.writeFileSync(pkg, JSON.stringify({name: 'bimmervision-id8-beta', version: '0.2.105'}));
  assert.equal(setup.findApp(options).uid, 12300);
});

test('beta enrollment permits a USB diagnostic session before camera traffic', () => {
  const {enrollment} = require('../recorder/files/main');
  assert.equal(enrollment({betaCapture: true, uid: 12300}), 12300);
  assert.throws(() => enrollment({betaCapture: true}), /enrollment/);
});

test('camera proxy discovers OEM method names by the expected IDs', () => {
  const {cameraProfile, stateHex, perspective} = require('../recorder/files/id8-camera');
  const config = {serviceId: 0x3003, methods: {unrelated: {id: 1}, changePerspective: {id: 20}}, fields: {currentState: {getter: {id: 17}}}};
  assert.equal(cameraProfile(config).setter, 'changePerspective');
  assert.deepEqual(Object.keys(cameraProfile(config).config.methods), ['changePerspective']);
  assert.equal(stateHex({application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 7}), '323207');
  assert.deepEqual(perspective('323207'), {application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 7});
  assert.equal(cameraProfile({...config, serviceId: 42}), null);
});

test('the existing controller yields to the parking view and only resumes after release', () => {
  const {CameraControl} = require('../recorder/files/camera-control');
  let time = 0;
  const requests = [];
  const control = new CameraControl({nowMs: () => time, nowUs: () => time * 1000});
  control.start(request => requests.push(request));
  for (; time <= 10000; time += 1000) control.observe('010000');
  assert.deepEqual(requests, []);
  for (; time <= 21000; time += 1000) control.observe('000000');
  assert.equal(requests.length, 1);
  control.observe('323207');
  control.observe('010000');
  assert.equal(control.owned, false);
  control.observe('000000');
  assert.equal(requests.length, 2);
});

test('the recorder emits one H.264 readiness event per source', async t => {
  const {Recorder} = require('../recorder/files/recorder');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bv-beta-'));
  const sources = [];
  const recorder = new Recorder({root,guard:{check:async () => {}},onVideoReady:unit => sources.push(unit.ssrc)});
  t.after(async () => {
    await recorder.stop('test');
    fs.rmSync(root, {recursive:true,force:true});
  });
  const data = [[0x67,0x42],[0x68,0x01],[0x65,0x88]];
  for (let round=0;round<2;round++) {
    for (let index=0;index<data.length;index++) {
      const packet=Buffer.alloc(14);
      packet[0]=0x80;packet[1]=index===2?0xe0:0x60;
      packet.writeUInt16BE(round*3+index,2);
      packet.writeUInt32BE(round,4);packet.writeUInt32BE(7,8);
      Buffer.from(data[index]).copy(packet,12);
      recorder.packet(packet,100+round*3+index);
    }
  }
  assert.deepEqual(sources,[7]);
});
