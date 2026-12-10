'use strict';
var crypto = require('crypto'), http = require('http');
var execFile = require('child_process').execFile;
var preference = require('./recording-preference');
var transfer = require('./transfer');
var PORT = 8765;
var HOST_TTL_MS = 15000;
var BROWSER_AGE_SECONDS = 365 * 24 * 60 * 60;
var COOKIE = 'bv_tailnet';
var RECORDING = /^\/api\/v1\/recordings\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/(?:capture\.bvr|manifest\.json|mapping\.json|raw\.zip|download)$/;
var READ_ROUTES = ['/api/v1/capabilities','/api/v1/recordings','/api/v1/viewer-heartbeat',
  '/api/v1/version','/api/v1/status','/api/v1/speed-limit'];
function hostName(value) {
  var name = typeof value === 'string' ? value.replace(/\.$/, '').toLowerCase() : '';
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/.test(name) ? name : '';
}
function discoverHost() {
  return new Promise(function (resolve) {
    execFile('/var/opt/iteriodev-tailscale/current/ts', ['status','--json'], {timeout:1500,maxBuffer:1024*1024}, function (error, output) {
      if (error) return resolve('');
      try {
        var value = JSON.parse(output);
        resolve(value.BackendState === 'Running' && value.Self ? hostName(value.Self.DNSName) : '');
      } catch (e) { resolve(''); }
    });
  });
}
function digest(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
function Tailnet(o) {
  this.directory = o.directory;
  this.uid = o.uid;
  this.status = o.status;
  this.screen = o.screen || function () { return this.visit; }.bind(this);
  this.findHost = o.findHost || discoverHost;
  this.reads = o.reads;
  this.listenPort = o.listenPort === undefined ? PORT : o.listenPort;
  this.server = null;
  this.sockets = new Set();
  this.nextLookup = 0;
  this.epoch = 0;
}
Tailnet.prototype.setting = function () {
  try { return preference.tailnet(this.directory,this.uid); }
  catch (e) { return null; }
};
Tailnet.prototype.info = function () {
  var enabled = this.setting() !== null;
  var live = enabled && this.listener && this.isCurrent(this.listener);
  var paired = !!(live && this.approved());
  return {enabled:enabled,url:live ? 'http://' + this.authority() + '/' : '',
    sessionHandle:paired ? this.listener.session.handle : null,
    viewerTraffic:paired ? this.listener.viewerTraffic() : null,
    browserConnected:!!(live && this.viewerConnected()),
    paired:paired,code:live && !paired && this.visit && this.visit === this.screen() ? this.code : '',
    error:enabled ? this.error || '' : ''};
};
Tailnet.prototype.authority = function () { return this.host + ':' + PORT; };
Tailnet.prototype.isCurrent = function (listener) { return !!this.server && this.listener === listener; };
Tailnet.prototype.approved = function () { return this.approval && this.approval.expiresAt > Date.now(); };
Tailnet.prototype.viewerConnected = function () {
  return !!(this.listener && this.approved() && this.listener.viewerConnected());
};
Tailnet.prototype.forceDisconnect = function (handle) {
  const l = this.listener;
  if (!handle || !l || !this.approved() || l.session.handle !== handle) return false;
  preference.saveTailnetApproval(this.directory,this.uid,null);
  this.approval = null;
  l.session = {handle:crypto.randomBytes(16).toString("hex"),catalogLoaded:false,catalogRequests:0};
  l.viewerUntil = 0;
  l.lastDownload = null;
  this.code = this.visit && this.visit === this.screen() ? transfer.code() : "";
  this.sockets.forEach(socket => socket.destroy());
  return true;
};
Tailnet.prototype.close = function () {
  this.epoch++;
  this.generation = null;
  this.visit = '';
  this.code = '';
  this.approval = null;
  this.nextLookup = 0;
  this.host = '';
  this.listener = null;
  this.sockets.forEach(function (socket) { socket.destroy(); });
  this.sockets.clear();
  var server = this.server;
  this.server = null;
  if (!server) return Promise.resolve();
  return new Promise(function (resolve) { server.close(resolve); });
};
Tailnet.prototype.update = async function (library, visit) {
  var generation = this.setting();
  if (generation !== this.generation || this.listener && library !== this.listener.library || !library) {
    var closing = this.close(), epochAfterClose = this.epoch;
    await closing;
    if (this.epoch !== epochAfterClose || this.setting() !== generation) return;
  }
  if (!generation || !library) return;
  this.generation = generation;
  if (visit !== this.visit) {
    this.visit = visit;
    this.code = '';
    this.attempts = [];
  }
  if (visit && !this.code && !this.approved()) this.code = transfer.code();
  if (this.lookup || Date.now() < this.nextLookup) return;
  var self = this, epoch = this.epoch;
  this.lookup = Promise.resolve().then(function () { return self.findHost(); }).catch(function () { return ''; }).then(async function (host) {
    if (epoch !== self.epoch || generation !== self.setting()) return;
    host = hostName(host);
    if (self.listener && self.host !== host) {
      await self.close();
      if (self.epoch !== epoch + 1 || generation !== self.setting()) return;
      self.generation = generation;
    }
    if (self.server) return;
    if (!host) { self.error = 'Connect Tailscale in MGU Store first.'; return; }
    self.host = host;
    await self.start(library);
  }).catch(function () { self.error = 'Could not start Tailscale access.'; }).then(function () {
    self.lookup = null;
    if (self.generation === generation) self.nextLookup = Date.now() + HOST_TTL_MS;
  });
  return this.lookup;
};
Tailnet.prototype.start = async function (library) {
  var self = this, epoch = this.epoch;
  var value;
  try { value = preference.tailnetApproval(this.directory,this.uid); } catch (e) { value = null; }
  this.approval = value && value.generation === this.generation && value.host === this.host &&
    typeof value.expiresAt === 'number' && typeof value.digest === 'string' && /^[a-f0-9]{64}$/.test(value.digest) ? value : null;
  var listener = new transfer.Transfer({library:library,status:this.status,tailnet:this,reads:this.reads});
  listener.session = {handle:crypto.randomBytes(16).toString("hex"),catalogLoaded:false,catalogRequests:0};
  var server = http.createServer(function (req,res) {
    listener.handle(req,res,listener.generation).catch(function (e) {
      if (!res.headersSent) listener.json(res,e.statusCode || 500,{error:e.statusCode ? e.message : 'Tailscale access unavailable'});
      else res.destroy();
    });
  });
  server.maxHeadersCount = 32;
  server.headersTimeout = 2000;
  server.timeout = 10000;
  server.keepAliveTimeout = 3000;
  server.on('connection',function (socket) {
    if (!self.isCurrent(listener) || self.sockets.size >= 16) { socket.destroy(); return; }
    self.sockets.add(socket);
    socket.setTimeout(10000,function () { socket.destroy(); });
    socket.on('close',function () { self.sockets.delete(socket); });
  });
  await new Promise(function (resolve,reject) {
    server.once('error',reject);
    server.listen(self.listenPort,'127.0.0.1',function () {
      server.removeListener('error',reject);
      server.on('error',function () {
        if (self.isCurrent(listener)) self.close().catch(function () {});
      });
      if (epoch !== self.epoch || self.generation !== self.setting()) { server.close(resolve); return; }
      self.server = server;
      self.listener = listener;
      self.error = '';
      resolve();
    });
  });
};
Tailnet.prototype.authorize = function (req) {
  var cookie = /(?:^|;\s*)bv_tailnet=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
  if (!this.approved() || !cookie || !transfer.equal(digest(cookie[1]),this.approval.digest))
    throw transfer.failure(401,'Approve this browser in Connect Phone on iDrive.');
};
Tailnet.prototype.route = function (req,res,route) {
  if (this.generation !== this.setting()) throw transfer.failure(403,'Tailscale access is off.');
  var origin = 'http://' + this.authority(), sentOrigin = req.headers.origin;
  if (sentOrigin && sentOrigin !== origin) throw transfer.failure(403,'Origin not allowed.');
  if (req.method === 'POST' && route === '/api/v1/pair') {
    if (sentOrigin !== origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
      throw transfer.failure(403,'Pair from this browser only.');
    return this.pair(req,res);
  }
  if (route.indexOf('/api/v1/') !== 0 && (req.method === 'GET' || req.method === 'HEAD')) return false;
  if (req.method !== 'GET' || !(READ_ROUTES.indexOf(route) !== -1 || RECORDING.test(route) || /^\/api\/v1\/tiles\/\d+\/\d+\/\d+\.png$/.test(route)))
    throw transfer.failure(403,'Tailscale access is read-only.');
  this.authorize(req);
  return false;
};
Tailnet.prototype.pair = async function (req,res) {
  var listener = this.listener, visit = this.visit, generation = this.generation;
  function available(access) {
    return access.isCurrent(listener) && generation === access.setting() && visit &&
      access.visit === visit && access.screen() === visit && access.code && !access.approved();
  }
  if (!available(this)) throw transfer.failure(403,'Open Connect Phone on iDrive to approve a browser.');
  var body = await listener.body(req);
  if (!available(this)) throw transfer.failure(403,'Open Connect Phone on iDrive to approve a browser.');
  var now = Date.now();
  this.attempts = (this.attempts || []).filter(function (time) { return now - time < 60000; });
  if (this.attempts.length >= 5) {
    res.setHeader('Retry-After','60');
    throw transfer.failure(429,'Too many pairing attempts.');
  }
  if (!transfer.equal(body.code,this.code)) {
    this.attempts.push(now);
    throw transfer.failure(401,'Invalid Tailscale pairing code.');
  }
  var token = crypto.randomBytes(32).toString('hex');
  var approval = {generation:generation,host:this.host,digest:digest(token),expiresAt:now+BROWSER_AGE_SECONDS*1000};
  preference.saveTailnetApproval(this.directory,this.uid,approval);
  this.approval = approval;
  this.code = '';
  res.setHeader('Set-Cookie',COOKIE+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+BROWSER_AGE_SECONDS);
  listener.json(res,200,{apiVersion:1,cookieSession:true,readOnly:true});
};
module.exports = {Tailnet:Tailnet};
