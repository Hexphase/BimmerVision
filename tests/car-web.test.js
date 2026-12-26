'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {asset} = require('../recorder/files/browser');

test('the player can compare app releases independently of the recorder version', async t => {
  const {Transfer} = require('../recorder/files/transfer');
  const setup = require('../recorder/files/setup');
  const recorder = require('../recorder/files/version.json').version;
  const lookup = t.mock.method(setup,'findApp',()=>({version:'0.2.150'}));
  let result;
  const request = {method:'GET',url:'/api/v1/version'};
  const transfer = {
    headers(){}, alive:()=>true, acceptHost:()=>true, backgroundOnly:()=>false,
    cors:()=>false, json(res,status,body){assert.equal(status,200);result=body;}
  };
  await Transfer.prototype.handle.call(transfer,request,{});
  assert.equal(result.version,recorder);
  assert.equal(result.appVersion,'0.2.150');
  lookup.mock.mockImplementation(()=>null);
  await Transfer.prototype.handle.call(transfer,request,{});
  assert.equal(result.appVersion,null);
});

test('both car URLs serve the updated dashboard with local pairing and backup', () => {
  const home = asset('/').body;
  const player = asset('/player.html');
  assert.ok(player);
  assert.ok(player.body.equals(home));
  for (const id of ['homeAllDrives','homeLatestDrive','libraryLockedBtn','advancedCalibrationControls','carConnectForm']) {
    assert.ok(home.includes('id="' + id + '"'), id);
  }
  for (const file of ['car-source.js','car-backup-bridge.js','phone-backup-launch.js','ios-web-layout.css','advanced-controls.js','local-preview.js']) {
    assert.ok(home.includes(file),file);
  }
  assert.ok(!home.includes('google-drive-client.js'));
  assert.ok(!home.includes('remote-source.js'));
});

test('both recorders ship the mobile app card, its local artwork and a fallback download link', () => {
  const {createHash} = require('node:crypto');
  for (const root of ['../recorder', '../apps/idrive8/recorder']) {
    const {asset} = require(root + '/files/browser');
    const {files} = require(root + '/component.json');
    const html = asset('/').body.toString();
    const card = html.match(/<aside class="mobile-app"[\s\S]*?<\/aside>/)?.[0];
    assert.ok(card, root);
    assert.match(card, /href="https:\/\/bimmervision\.app\/mobile\/" target="_blank" rel="noopener noreferrer"/);
    assert.match(html, /<script src="mobile-app\.js"/);
    assert.match(html, /<link rel="stylesheet" href="mobile-app\.css"/);
    for (const file of ['mobile-app.css', 'mobile-app.js', 'assets/mobile-icon.png', 'assets/mobile-playback.jpg']) {
      const resource = asset('/' + file);
      assert.ok(resource, file);
      const entry = files.find(f => f.path === 'mobile-web/' + file);
      assert.equal(entry?.sha256, createHash('sha256').update(resource.body).digest('hex'), file);
    }
  }
});

test('HTTP playback preserves camera phase across dropped frames and duplicate timestamps', () => {
  const samples = [];
  const ctx = {
    Mp4Muxer: {
      ArrayBufferTarget: class {},
      Muxer: class {addVideoChunkRaw(bytes,type,start,duration) {samples.push({start,duration});} finalize() {}}
    },
    Blob,
    HTMLVideoElement: class { requestVideoFrameCallback() {} },
    document: {createElement:()=>({canPlayType:()=> 'probably'})},
    RtpH264Assembler: {makeAvcC:()=>new Uint8Array([1])}
  };
  const preview = require('node:vm').runInNewContext(asset('/local-preview.js').body.toString()+'\nBVLocalPreview',ctx);
  const accessUnits = [0,0.05,0.1,0.1].map((time,index)=>({
    index,time,phase:index%2,isKeyFrame:index===0,damaged:index===1,avcc:new Uint8Array([1])
  }));
  const track = preview.mux({accessUnits},0.2);
  assert.deepEqual(samples.map(x=>x.start),[0,100000,101000]);
  assert.ok(samples.every(x=>x.duration>0));
  const player = {decodedFrames:new Map(),_nativePairs:[0,1].map(()=>({getContext:()=>({drawImage(){}})}))};
  for (const time of [0,0.1,0.101]) track.capture(player,time);
  assert.equal(player.decodedFrames.get(2),player._nativePairs[0]);
  assert.equal(player.decodedFrames.get(3),player._nativePairs[1]);
  assert.equal(player.decodedFrames.size,2);
});

test('the car serves the player dependencies and nested module imports locally', () => {
  const seen = new Set();
  function check(url, base = 'http://car/') {
    const resource = new URL(url,base);
    assert.equal(resource.origin,'http://car');
    const route = resource.pathname;
    if (seen.has(route)) return;
    seen.add(route);
    const result = asset(route);
    assert.ok(result,route);
    if (!/\.m?js$/.test(route)) return;
    assert.match(result.type,/javascript/);
    for (const match of result.body.toString().matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.\.?\/[^'"]+)['"]/g)) {
      check(match[1],resource);
    }
  }
  for (const match of asset('/').body.toString().matchAll(/<(?:script|img|source|link)\b[^>]*?\b(?:src|href)="([^"]+)"/g)) {
    if (!match[0].includes('rel="canonical"')) check(match[1]);
  }
  for (const path of ['/advanced-map.mjs','/driving-scene.js','/street-context.mjs','/vector-tile.mjs']) assert.ok(seen.has(path),path);
});
