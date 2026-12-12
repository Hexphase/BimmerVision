'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Library } = require('../recorder/files/library');
const { Transfer } = require('../recorder/files/transfer');
const archive = require('../recorder/files/archive');

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
async function serve(t, writeStatus, recordCount = 8, nowMs) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bv-download-')));
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  const records = Array.from({length: recordCount}, (_, i) => archive.record(1, i, Buffer.alloc(32768, i)));
  const capture = Buffer.concat([archive.header(), ...records]);
  fs.writeFileSync(path.join(dir, 'capture.bvr'), capture);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({id, schemaVersion: 1, format: 'bvr1', complete: true}));
  const library = new Library(root, {guard: {check: async () => {}}});
  const transfer = new Transfer({
    library, nowMs, host: '127.0.0.1',
    lease: () => ({visit: 'test', atMs: transfer.now()}),
    status: () => ({activeId: 'other-recording', writeInProgress: true, ...writeStatus(transfer)})
  });
  transfer.current = 'test';
  transfer.session = {token: 'test-bearer'};
  const server = http.createServer((req, res) => {
    transfer.handle(req, res, transfer.generation).catch(error => {
      if (res.headersSent) return res.destroy();
      res.writeHead(error.statusCode || 500).end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, {recursive: true, force: true});
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/v1/recordings/' + id + '/';
  function get(file, headers = {}) {
    return fetch(url + file, {headers: {Authorization: 'Bearer test-bearer', ...headers}});
  }
  function postMapping(mapping) {
    return fetch(url + 'mapping.json', {
      method: 'POST', headers: {Authorization: 'Bearer test-bearer', 'Content-Type': 'application/json'},
      body: JSON.stringify(mapping)
    });
  }
  return {get, postMapping, capture, transfer, library};
}

test('a recording accepts and returns a full set of calibration corrections', async t => {
  const {get, postMapping} = await serve(t, () => ({}));
  const mapping = {
    schemaVersion: 1, confirmed: true, phase0: 'frontRear', phase1: 'leftRight', flipHalves: false,
    changes: Array.from({length: 32}, (_, index) => ({
      atUs: Number.MAX_SAFE_INTEGER - 31 + index, phase0: index % 2 === 0 ? 'leftRight' : 'frontRear', flipHalves: false
    }))
  };
  const saved = await postMapping(mapping);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), mapping);
  const loaded = await get('mapping.json');
  assert.equal(loaded.status, 200);
  assert.deepEqual(await loaded.json(), mapping);
});

for (const ranged of [false, true]) {
  test((ranged ? 'Ranged' : 'Whole-file') + ' playback completes with a continuously nonempty write batch', async t => {
    const {get, capture, transfer} = await serve(t, server => ({queuedBytes: server.lastDownload?.sentBytes ? 65536 : 0}));
    const start = ranged ? 16384 : 0;
    const end = ranged ? capture.length - 123 : capture.length - 1;
    const response = await get('capture.bvr', ranged ? {Range: 'bytes=' + start + '-' + end} : {});
    assert.equal(response.status, ranged ? 206 : 200);
    if (ranged) assert.equal(response.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/' + capture.length);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), capture.subarray(start, end + 1));
    assert.equal(transfer.lastDownload.paced, false);
  });
}

for (const [condition, state] of [
  ['heavy write pressure', {queuedBytes: 8 * 1024 * 1024}],
  ['a finalizing writer', {queuedBytes: 65536, finalizing: true}]
]) {
  test('playback yields to ' + condition + ' and resumes with a normal batch pending', async t => {
    let polls = 0;
    let bytesSentUnderPressure = 0;
    const {get, capture, transfer} = await serve(t, server => {
      if (++polls <= 5) {
        bytesSentUnderPressure = server.lastDownload?.sentBytes || 0;
        return state;
      }
      return {queuedBytes: 65536};
    });
    const response = await get('capture.bvr');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), capture);
    assert.equal(bytesSentUnderPressure, 0);
    assert.ok(transfer.lastDownload.recordingWaitMs >= 75);
  });
}

test('original ZIP downloads with a normal pending write batch', async t => {
  const {get, capture} = await serve(t, () => ({queuedBytes: 65536}));
  const response = await get('raw.zip');
  assert.equal(response.status, 200);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.ok(bytes.includes(capture));
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
});

test('active playback starts uncapped and backs off under pressure', async t => {
  let initialLimit, fastLimit, pressureLimit, clock = 0;
  const {get, capture, transfer} = await serve(t, server => {
    const sample = server.lastDownload;
    const sent = sample?.sentBytes || 0;
    if (sent > 0 && sent < 512 * 1024) initialLimit = sample.limitBytesPerSecond;
    if (sent >= 1024 * 1024 && sent < 1536 * 1024) fastLimit = sample.limitBytesPerSecond;
    if (sent > 1792 * 1024) pressureLimit = sample.limitBytesPerSecond;
    return {
      queuedBytes: sent >= 1536 * 1024 ? 2 * 1024 * 1024 : 0,
      usbSpeedTest: {bytes: 16 * 1024 * 1024, result: 'headroom', mbps: 80,
        worstFlushMs: 10, measuredAtUs: Math.floor(server.now() * 1000)}
    };
  }, 72, () => clock += 0.1);
  const response = await get('capture.bvr', {Range: 'bytes=100-'});
  assert.equal(response.status, 206);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), capture.subarray(100));
  assert.equal(initialLimit, null);
  assert.equal(fastLimit, null);
  assert.equal(pressureLimit, 1024 * 1024);
  assert.ok(transfer.lastDownload.readBytesPerSecond > 0);
});

test('a finalizing USB writer keeps priority with an empty packet queue', async t => {
  let polls = 0, sentDuringFinalization = 0;
  const {get, capture, transfer} = await serve(t, server => {
    const finalizing = ++polls <= 5;
    if (finalizing) sentDuringFinalization = server.lastDownload?.sentBytes || 0;
    return {activeId: null, queuedBytes: 0, finalizing};
  });
  assert.deepEqual(Buffer.from(await (await get('capture.bvr')).arrayBuffer()), capture);
  assert.equal(sentDuringFinalization, 0);
  assert.ok(transfer.lastDownload.recordingWaitMs >= 75);
});

test('losing the selected drive aborts the read and releases the clip', async t => {
  const {get, transfer, library} = await serve(t, () => ({queuedBytes:0}), 32);
  library.guard.check = async () => {
    if (transfer.lastDownload?.sentBytes) throw Error('USB mount replaced');
  };
  const response = await get('capture.bvr');
  await assert.rejects(response.arrayBuffer());
  assert.equal(transfer.lastDownload.complete, false);
  assert.ok(transfer.lastDownload.sentBytes <= 256 * 1024);
  assert.equal(transfer.active, 0);
  assert.equal(library.readers[id], undefined);
});

test('an in-flight clip follows a fault, recording pause and same-drive resume',async t => {
  const MiB=1024*1024, observed = {};
  let clock=0;
  const {get,capture} = await serve(t,server=>{
    const d=server.lastDownload, pos=d&&d.sentBytes || 0;
    // Read back the rate for a chunk fully contained in each state.
    if(pos>640*1024 && pos<=MiB) observed.healthy=d.limitBytesPerSecond;
    if(pos>MiB+262144 && pos<2*MiB) observed.fault=d.limitBytesPerSecond;
    if(pos>=3*MiB && pos<4*MiB) observed.paused=d.limitBytesPerSecond;
    if(pos>4*MiB+262144) observed.resumed=d.limitBytesPerSecond;
    const paused=pos>=2*MiB && pos<4*MiB;
    return {activeId:paused?null:'recording',recordingTransferActive:!paused,recordingWriteFaultLatched:pos>=MiB,
      usbSpeedTest:{bytes:16*MiB,result:'headroom',mbps:80,worstFlushMs:10,measuredAtUs:server.now()*1000}};
  },144,()=>clock+=0.1);
  assert.deepEqual(Buffer.from(await (await get('capture.bvr')).arrayBuffer()),capture);
  assert.deepEqual(observed,{healthy:null,fault:MiB,paused:null,resumed:MiB});
});

test('iPhone ranges share one rolling speed and check the mounted descriptor without reparsing each chunk', async t => {
  let clock = 1000, checks = 0, resolves = 0;
  const {get,transfer,library} = await serve(t, () => ({queuedBytes:0}), 100, () => clock);
  const resolve = library.resolve.bind(library);
  library.resolve = (...args) => { resolves++; return resolve(...args); };
  library.guard.check = async fd => { if (Number.isInteger(fd)) checks++; };
  for (let n=0; n<2; n++) {
    const start = n * 1048576;
    const res = await get('capture.bvr',{Range:'bytes='+start+'-'+(start+1048575)});
    assert.equal((await res.arrayBuffer()).byteLength,1048576);
    clock += 500;
    assert.equal(transfer.info().download.complete,true);
    assert.equal(transfer.info().viewerTraffic.bytesPerSecond,(n+1)*1048576);
  }
  assert.equal(checks,8);
  assert.equal(resolves,4);
  clock += 1600;
  assert.equal(transfer.info().viewerTraffic,null);
});
