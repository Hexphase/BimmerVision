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
async function serve(t, writeStatus) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bv-download-')));
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  const records = Array.from({length: 8}, (_, i) => archive.record(1, i, Buffer.alloc(32768, i)));
  const capture = Buffer.concat([archive.header(), ...records]);
  fs.writeFileSync(path.join(dir, 'capture.bvr'), capture);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({id, schemaVersion: 1, format: 'bvr1', complete: true}));
  const library = new Library(root, {guard: {check: async () => {}}});
  const transfer = new Transfer({
    library, host: '127.0.0.1',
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
  return {get, capture, transfer};
}

for (const ranged of [false, true]) {
  test((ranged ? 'Ranged' : 'Whole-file') + ' playback completes with a continuously nonempty write batch', async t => {
    const {get, capture, transfer} = await serve(t, server => ({queuedBytes: server.lastDownload?.sentBytes ? 65536 : 0}));
    const start = ranged ? 16384 : 0;
    const end = ranged ? capture.length - 123 : capture.length - 1;
    const response = await get('capture.bvr', ranged ? {Range: 'bytes=' + start + '-' + end} : {});
    assert.equal(response.status, ranged ? 206 : 200);
    if (ranged) assert.equal(response.headers.get('Content-Range'), 'bytes ' + start + '-' + end + '/' + capture.length);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), capture.subarray(start, end + 1));
    assert.equal(transfer.lastDownload.paced, true);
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
