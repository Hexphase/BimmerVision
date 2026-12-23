'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {Transfer} = require('../recorder/files/transfer');
const {UI} = require(path.resolve(process.env.BV_TEST_APP_ROOT || path.join(__dirname, '../idrive'), 'src/native-ui'));

function gate() {
  let resolve;
  const wait = new Promise(done => { resolve = done; });
  return {wait, resolve};
}
async function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bv-pairing-'));
  const key = path.join(tmp, 'key.pem'), cert = path.join(tmp, 'cert.pem');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost'], {stdio:'ignore'});
  let now = 1000, visit = 'phone-visit', list = async () => [];
  const transfer = new Transfer({
    host: '127.0.0.1', httpPort: 0, httpsPort: 0, nowMs: () => now,
    tls: {key: fs.readFileSync(key), cert: fs.readFileSync(cert)},
    lease: () => ({visit, atMs: now}), library: {list: () => list()}
  });
  await transfer.visit(visit, now);
  const values = {}, visible = {}, bundle = {resourceFolder: tmp, resourceTable: {}, async createResourceHandles() {}};
  const ui = new UI({
    nowMs: () => now,
    rhmi: {getByName(name) { return {
      setValue: async (_, key, value) => { values[name] = value; },
      setVisible: async show => { visible[name] = show; },
      setEnabled: async () => {}, setRowGraphic: async () => {}, getResourceBundle: () => bundle
    }; }},
    recording: {read: () => ({drive: {name:'USB'}, transfer: transfer.info()}), intent: () => ({}), update() {}}
  });
  ui.visible = true; ui.page = 'connect'; ui.visit = visit;
  t.after(async () => { await transfer.stop(); fs.rmSync(tmp, {recursive:true, force:true}); });
  return {ui, transfer, visible, values,
    advance(ms) { now += ms; },
    setList(fn) { list = fn; },
    async paint() { await ui.paint(); return values.PHONE_STATUS; },
    async reopen() { await transfer.stop(); visit = 'another-visit'; ui.visit = visit; await transfer.visit(visit, now); },
    request(method, route, body, token, signal) {
      const headers = {};
      if (token) headers.Authorization = 'Bearer ' + token;
      if (body) headers['Content-Type'] = 'application/json';
      return fetch('http://127.0.0.1:' + transfer.boundHttpPort + route,
        {method, headers, body: body && JSON.stringify(body), signal});
    },
    async pair(code, confirmViewerReady) {
      return this.request('POST', '/api/v1/pair', {code, clientId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', confirmViewerReady});
    }
  };
}

test('native pairing reports authentication before the first catalog and remains loading until the viewer confirms', async t => {
  const f = await fixture(t);
  const code = new URL(f.transfer.info().url).searchParams.get('code');
  assert.match(await f.paint(), new RegExp(code));
  assert.equal(f.visible.PHONE_QR,true);
  const pair = await f.pair(code,true);
  assert.equal(pair.status,200);
  const {token} = await pair.json();
  assert.match(await f.paint(), /Connecting…/);
  assert.equal(f.visible.PHONE_QR,false);
  f.advance(2000);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
  assert.equal((await f.request('GET','/api/v1/recordings',null,'wrong')).status,401);
  f.advance(1000);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
  const entered = gate(), finish = gate();
  f.setList(async () => { entered.resolve(); await finish.wait; return []; });
  const request = f.request('GET','/api/v1/recordings',null,token);
  await entered.wait;
  assert.match(await f.paint(), /Loading recordings…/);
  f.advance(17000);
  assert.match(await f.paint(), /Loading recordings…/);
  await f.request('GET','/api/v1/viewer-heartbeat',null,token);
  finish.resolve();
  assert.deepEqual((await (await request).json()).recordings,[]);
  assert.match(await f.paint(), /Loading recordings…/);
  await f.request('GET','/api/v1/viewer-heartbeat',null,token);
  assert.match(await f.paint(), /One device connected/);
  await f.request('GET','/api/v1/recordings',null,token);
  assert.match(await f.paint(), /One device connected/);
  f.advance(16000);
  assert.match(await f.paint(), /Phone disconnected/);
  await f.request('GET','/api/v1/viewer-heartbeat',null,token);
  assert.match(await f.paint(), /One device connected/);
  f.ui.visit = 'new-screen-before-recorder-restarts';
  assert.doesNotMatch(await f.paint(), /One device connected/);
  await f.reopen();
  assert.equal(f.transfer.session,null);
  assert.match(await f.paint(), /IP address: 127\.0\.0\.1:\d+\nPairing code: \d{8}/);
});

test('a legacy browser loads an empty catalog between iDrive polls and every phase gets screen time', async t => {
  const f = await fixture(t), qr = new URL(f.transfer.info().url);
  await f.request('GET','/',null);
  assert.doesNotMatch(await f.paint(), /Connecting…/);
  await f.request('GET',qr.pathname + qr.search);
  const {token} = await (await f.pair(qr.searchParams.get('code'))).json();
  await f.request('GET','/api/v1/viewer-heartbeat',null,token);
  await f.request('GET','/api/v1/recordings',null,token);
  // Even if the recorder and screen skipped several updates, the real RHMI
  // status label must present each event in order on successive paint cycles.
  f.advance(4000);
  assert.match(await f.paint(), /Connecting…/);
  f.advance(350);
  assert.match(await f.paint(), /Connecting…/);
  f.advance(1200);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
  f.advance(350);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
  f.advance(1200);
  assert.match(await f.paint(), /Loading recordings…/);
  f.advance(350);
  assert.match(await f.paint(), /Loading recordings…/);
  f.advance(1200);
  assert.match(await f.paint(), /One device connected/);
  await f.request('POST','/api/v1/logout',null,token);
  assert.match(await f.paint(), /Phone disconnected/);
  assert.equal(f.visible.PHONE_QR,true);
});

test('an old recorder reporting a connected viewer remains compatible', async t => {
  const f = await fixture(t);
  f.ui.recording.read = () => ({drive:{name:'USB'},transfer:{on:true,paired:true}});
  assert.match(await f.paint(), /One device connected/);
});

test('rejection, abandoned scans, catalog failures and retries interrupt pending display phases', async t => {
  const f = await fixture(t), code = f.transfer.code;
  assert.equal((await f.pair(code === '00000000' ? '11111111' : '00000000',true)).status,401);
  assert.match(await f.paint(), /Connection failed/);
  assert.equal(f.visible.PHONE_QR,true);
  await f.request('GET','/?code=' + code);
  assert.match(await f.paint(), /Connecting…/);
  f.advance(100000);
  assert.match(await f.paint(), /Connection failed/);
  const {token} = await (await f.pair(code,true)).json();
  assert.match(await f.paint(), /Connecting…/);
  f.setList(async () => { throw Error('Unavailable USB'); });
  assert.equal((await f.request('GET','/api/v1/recordings',null,token)).status,500);
  assert.match(await f.paint(), /Connection failed/);
  await f.request('POST','/api/v1/logout?setup=failed',null,token);
  assert.match(await f.paint(), /Connection failed/);
  const retry = f.transfer.info().code;
  assert.match(retry,/^\d{8}$/);
  assert.equal(f.visible.PHONE_QR,true);
  assert.equal((await f.pair(retry,true)).status,200);
  assert.match(await f.paint(), /Connecting…/);
});

test('closing a catalog request reports loss immediately and an earlier request cannot finish a new session', async t => {
  const f = await fixture(t);
  const {token} = await (await f.pair(f.transfer.code,true)).json();
  const entered = gate(), released = gate(), controller = new AbortController();
  f.setList(async () => { entered.resolve(); await released.wait; return []; });
  const request = f.request('GET','/api/v1/recordings',null,token,controller.signal);
  await entered.wait;
  controller.abort();
  await assert.rejects(request);
  // The local socket close event arrives after the fetch rejection.
  for (let i=0;i<40 && f.transfer.info().connectionPhase!=='disconnected';i++) {
    await new Promise(resolve => setTimeout(resolve,10));
  }
  assert.match(await f.paint(), /Phone disconnected/);
  await f.request('POST','/api/v1/logout',null,token);
  const retry = await f.pair(f.transfer.code,true);
  assert.equal(retry.status,200);
  released.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(await f.paint(), /Connecting…/);
  f.advance(1100);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
  f.advance(15500);
  assert.match(await f.paint(), /Phone disconnected/);
});

test('iDrive can paint Connecting before the full native pair request is received', async t => {
  const f = await fixture(t);
  const payload = JSON.stringify({clientId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',code:f.transfer.code});
  const request = require('node:http').request({hostname:'127.0.0.1',port:f.transfer.boundHttpPort,
    path:'/api/v1/pair',method:'POST',headers:{'Content-Length':Buffer.byteLength(payload)}});
  const response = new Promise((resolve,reject) => {
    request.on('error',reject);
    request.on('response',res => { res.resume(); resolve(res.statusCode); });
  });
  request.write(payload.slice(0,12));
  for (let i=0;i<100 && f.transfer.info().connectionPhase!=='connecting';i++) {
    await new Promise(resolve => setTimeout(resolve,10));
  }
  assert.equal(f.transfer.session,null);
  assert.match(await f.paint(), /Connecting…/);
  request.end(payload.slice(12));
  assert.equal(await response,200);
  f.advance(1100);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
});

test('a large catalog stays connected across the normal ten-second idle socket timeout', async t => {
  const f = await fixture(t);
  const {token} = await (await f.pair(f.transfer.code,true)).json();
  const entered = gate(), released = gate();
  f.setList(async () => { entered.resolve(); await released.wait; return []; });
  const request = f.request('GET','/api/v1/recordings',null,token);
  request.catch(() => {});
  await entered.wait;
  assert.match(await f.paint(), /Connecting…/);
  f.advance(1000);
  assert.match(await f.paint(), /Connect Phone · Connected\n/);
  f.advance(1000);
  assert.match(await f.paint(), /Loading recordings…/);
  await new Promise(resolve => setTimeout(resolve,10700));
  released.resolve();
  assert.equal((await request).status,200);
  await f.request('GET','/api/v1/viewer-heartbeat',null,token);
  f.advance(1000);
  assert.match(await f.paint(), /One device connected/);
});

test('overlapping first requests preserve loading when one fails, and later refreshes preserve the ready state', async t => {
  const f = await fixture(t), slow = gate(), entered = gate();
  const {token} = await (await f.pair(f.transfer.code,true)).json();
  f.setList(async () => { entered.resolve(); await slow.wait; return []; });
  const pending = f.request('GET','/api/v1/recordings',null,token);
  await entered.wait;
  f.setList(async () => { throw Error('Temporary USB error'); });
  assert.equal((await f.request('GET','/api/v1/recordings',null,token)).status,500);
  assert.equal(f.transfer.info().connectionPhase,'loading');
  slow.resolve();
  assert.equal((await pending).status,200);
  await f.request('GET','/api/v1/viewer-heartbeat',null,token);
  assert.equal(f.transfer.info().connectionPhase,'connected');
  assert.equal((await f.request('GET','/api/v1/recordings',null,token)).status,500);
  assert.equal(f.transfer.info().connectionPhase,'connected');
});

test('connected preview identifies each session, measured transfer rates and backup activity', async t => {
  const {ui, values, visible} = await fixture(t);
  const phone = {paired:true, sessionHandle:'phone-one', clientKind:'phone',
    connectionPhase:'connected', viewerTraffic:{bytesPerSecond:1572864}};
  const tail = {browserConnected:true, sessionHandle:'browser-two', viewerTraffic:{bytesPerSecond:524288}};
  await ui.paintConnection(phone, tail, {phone:{active:true}});
  assert.match(values.SESSION_ACTIVITY, /Phone connected\nTailscale browser connected/);
  assert.match(values.SESSION_ACTIVITY, /Transferring to phone · 1.5 MiB\/s/);
  assert.match(values.SESSION_ACTIVITY, /Transferring to browser · 0.5 MiB\/s/);
  assert.match(values.SESSION_ACTIVITY, /Google Drive backup via phone/);
  assert.equal(visible.DISCONNECT_CAR, true);
  assert.equal(visible.DISCONNECT_TAIL, true);
  await ui.paintConnection(phone, {}, {diagnosticPhase:'uploading', bytesPerSecond:2097152});
  assert.match(values.SESSION_ACTIVITY, /Google Drive backup via car · 2.0 MiB\/s/);
  assert.equal(visible.DISCONNECT_TAIL, false);
  await ui.paintConnection({}, {}, {});
  assert.equal(visible.DISCONNECT_CAR, false);
});

test('Connect Phone shows the CPU notice on the first successful pairing per phone',async t=>{
 const f=await fixture(t);
 const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-notice-')));
 fs.chmodSync(dir,0o700);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 f.ui.recording.preferenceDirectory=dir;
 const first='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 async function pair(id){
  const response=await fetch('http://127.0.0.1:'+f.transfer.boundHttpPort+'/api/v1/pair',
   {method:'POST',headers:{'X-BV-iPhone':'1','Content-Type':'application/json'},
    body:JSON.stringify({code:f.transfer.code,clientId:id})});
  assert.equal(response.status,200);await response.json();f.advance(2000);
 }
 assert.doesNotMatch(await f.paint(),/CPU/i);
 await pair(first);
 assert.match(await f.paint(),/recording[\s\S]*CPU/i);
 assert.match(f.values.SESSION_ACTIVITY,/CPU/i);
 assert.ok(!JSON.stringify(f.transfer.info()).includes(first));
 f.advance(2000);assert.match(await f.paint(),/CPU/i);
 await f.reopen();await pair(first);
 assert.doesNotMatch(await f.paint(),/CPU/i);
 await f.reopen();await pair('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
 assert.match(await f.paint(),/CPU/i);
 assert.ok(!fs.readFileSync(path.join(dir,'phone-cpu-notices.json'),'utf8').includes(first));
});
