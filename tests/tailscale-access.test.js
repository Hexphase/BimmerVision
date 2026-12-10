'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const preferences = require('../recorder/files/recording-preference');
const transfer = require('../recorder/files/transfer');
const hostname = 'garage.subnet-name.ts.net';
const visit = 'in-car-visit';
const origin = 'http://' + hostname + ':8765';

function request(server, route, {method='GET', headers={}, body}={}) {
  return new Promise((resolve, reject) => {
    const req = http.request({host:'127.0.0.1', port:server.address().port, path:route, method,
      headers:{host:hostname + ':8765', ...headers}}, res => {
      const chunks = [];
      res.on('data', bytes => chunks.push(bytes));
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks).toString()}));
    });
    req.on('error', reject);
    req.end(body);
  });
}
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bv-tailnet-'));
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  const uid = process.getuid();
  const modulePath = '../recorder/files/tailscale-access';
  const {Tailnet} = require(modulePath);
  const reads = {active:0};
  const library = {list:async () => [{complete:true, id:'clip'}], acquire:async () => () => {}};
  const options = {directory, uid, listenPort:0, findHost:async () => hostname, reads};
  function create(overrides) { const access = new Tailnet({...options, ...overrides}); t.after(() => access.close()); return access; }
  const enable = value => preferences.setTailnet(directory, uid, value);
  return {uid, directory, library, enable, create, reads, access:create()};
}
async function pair(server, code, headers={}) {
  return request(server, '/api/v1/pair', {method:'POST', headers:{origin, 'content-type':'application/json', ...headers}, body:JSON.stringify({code})});
}
function cookieFrom(response) { return response.headers['set-cookie'][0].split(';')[0]; }

test('Tailscale is opt-in and resolves only its exact MagicDNS host', async t => {
  const f = fixture(t);
  await f.access.update(f.library, visit);
  assert.equal(f.access.server, null);
  f.enable(true);
  await f.access.update(f.library, visit);
  assert.equal(f.access.server.address().address, '127.0.0.1');
  assert.equal(f.access.info().url, origin + '/');
  assert.equal((await request(f.access.server, '/', {headers:{host:'other.subnet-name.ts.net:8765'}})).status, 403);
  assert.equal((await request(f.access.server, '/', {headers:{host:'127.0.0.1:8765'}})).status, 403);
});

test('one in-car approval grants a read-only browser session that survives recorder restarts', async t => {
  const f = fixture(t);
  f.enable(true);
  await f.access.update(f.library, '');
  assert.equal((await pair(f.access.server, '12345678')).status, 403);
  assert.equal((await request(f.access.server, '/api/v1/recordings')).status, 401);
  await f.access.update(f.library, visit);
  const code = f.access.info().code;
  assert.match(code, /^\d{8}$/);
  assert.equal((await pair(f.access.server, code, {origin:'https://other.example'})).status, 403);
  const approval = await pair(f.access.server, code);
  assert.equal(approval.status, 200);
  assert.match(approval.headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Max-Age=/);
  const cookie = cookieFrom(approval);
  assert.equal((await pair(f.access.server, code)).status, 403);
  await f.access.close();
  const restarted = f.create();
  await restarted.update(f.library, '');
  assert.equal(restarted.info().browserConnected,false);
  const recordings = await request(restarted.server, '/api/v1/recordings', {headers:{cookie}});
  assert.equal(recordings.status, 200);
  assert.equal(restarted.info().browserConnected,true);
  restarted.listener.viewerUntil=0;
  assert.equal(restarted.info().browserConnected,false);
  assert.deepEqual(JSON.parse(recordings.body).recordings, [{complete:true, id:'clip'}]);
  const capabilities = await request(restarted.server, '/api/v1/capabilities', {headers:{cookie}});
  assert.equal(JSON.parse(capabilities.body).readOnly, true);
  for (const [method, route] of [['POST','/api/v1/recordings/11111111-1111-4111-8111-111111111111/lock'], ['GET','/api/v1/remote-backup'], ['PATCH','/api/v1/settings'], ['POST','/api/v1/iphone/reconnect']]) {
    assert.equal((await request(restarted.server, route, {method,headers:{cookie,origin}})).status, 403);
  }
});

test('opting out revokes the previously approved browser across re-enable', async t => {
  const f = fixture(t);
  f.enable(true);
  await f.access.update(f.library, visit);
  const cookie = cookieFrom(await pair(f.access.server, f.access.info().code));
  f.enable(false);
  const previous = f.access.server;
  assert.equal((await request(previous, '/api/v1/recordings', {headers:{cookie}})).status, 403);
  await f.access.update(f.library, visit);
  assert.equal(f.access.server, null);
  f.enable(true);
  await f.access.update(f.library, visit);
  assert.equal((await request(f.access.server, '/api/v1/recordings', {headers:{cookie}})).status, 401);
});

test('the local and Tailscale routes share a single recording download slot', async t => {
  const f = fixture(t);
  f.enable(true);
  await f.access.update(f.library, visit);
  const cookie = cookieFrom(await pair(f.access.server, f.access.info().code));
  const local = new transfer.Transfer({library:f.library, reads:f.reads});
  local.active++;
  assert.equal((await request(f.access.server, '/api/v1/recordings/11111111-1111-4111-8111-111111111111/raw.zip', {headers:{cookie}})).status, 429);
});

test('an approval is invalid on a different MagicDNS hostname', async t => {
  const f = fixture(t);
  f.enable(true);
  await f.access.update(f.library, visit);
  const cookie = cookieFrom(await pair(f.access.server, f.access.info().code));
  await f.access.close();
  const renamed = f.create({findHost:async () => 'renamed.subnet-name.ts.net'});
  await renamed.update(f.library, '');
  assert.equal((await request(renamed.server, '/api/v1/recordings', {
    headers:{cookie,host:'renamed.subnet-name.ts.net:8765'}
  })).status, 401);
});

test('Tailscale stops accepting requests when the in-car pairing screen hides', async t => {
  const f = fixture(t);
  let currentScreen = visit;
  const access = f.create({screen:() => currentScreen});
  f.enable(true);
  await access.update(f.library, visit);
  const code = access.info().code;
  currentScreen = '';
  assert.equal(access.info().code, '');
  assert.equal((await pair(access.server, code)).status, 403);
});

test('the local web API does not expose the iDrive Tailscale pairing code', async () => {
  const local = new transfer.Transfer({devMode:true,status:()=>({state:'Stopped',tailscale:{code:'12345678'}})});
  const req = {method:'GET',headers:{},url:'/api/v1/status'};
  let status, body;
  const res = {setHeader(){},writeHead(code){status=code;},end(bytes){body=JSON.parse(bytes);}};
  await local.handle(req,res,local.generation);
  assert.equal(status,200);
  assert.deepEqual(body,{apiVersion:1,state:'Stopped'});
});

test('revocation closes an authenticated request before it can deliver recordings', async t => {
  const f = fixture(t);
  let start, release;
  const started = new Promise(resolve => { start=resolve; });
  f.library.list = async () => {
    start();
    await new Promise(resolve => { release=resolve; });
    return [{id:'unreleased-recording', complete:true}];
  };
  f.enable(true);
  await f.access.update(f.library, visit);
  const cookie = cookieFrom(await pair(f.access.server, f.access.info().code));
  const interrupted = assert.rejects(request(f.access.server, '/api/v1/recordings', {headers:{cookie}}), {code:'ECONNRESET'});
  await started;
  try {
    f.enable(false);
    await f.access.update(f.library, visit);
    await interrupted;
  } finally { release(); }
});

test('disconnecting a Tailscale viewer revokes its cookie and rotates pairing without disabling access', async t=>{
 const f=fixture(t); f.enable(true); await f.access.update(f.library,visit);
 const cookie=cookieFrom(await pair(f.access.server,f.access.code));
 const headers={cookie};assert.equal((await request(f.access.server,'/api/v1/viewer-heartbeat',{headers})).status,200);
 const id=f.access.info().sessionHandle;
 assert.equal(f.access.forceDisconnect("stale"),false);
 assert.equal(f.access.forceDisconnect(id),true);
 assert.equal((await request(f.access.server,'/api/v1/viewer-heartbeat',{headers})).status,401);
 assert.equal(f.access.info().browserConnected,false);
 assert.ok(f.access.info().code);assert.equal(f.access.info().enabled,true);
 await f.access.close();await f.access.update(f.library,visit);
 assert.equal((await request(f.access.server,'/api/v1/viewer-heartbeat',{headers})).status,401);
});
