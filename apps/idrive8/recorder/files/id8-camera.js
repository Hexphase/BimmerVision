'use strict';

var fs = require('fs'), path = require('path'), setup = require('./setup');
var CameraControl = require('./camera-control').CameraControl;
var applications = {OFF:0, TOPREARVIEW:1, SIDEVIEW:2, RFK:3, DR_STANDBY:50, DR_ACTIVE:51};
var modes = {OFF:0, MODE_MOSAIK:50};

function id(member) {
  return Number(member && typeof member === 'object' ? member.id : member);
}

function cameraProfile(config) {
  if (!config || Number(config.serviceId) !== 0x3003) return null;
  var methods = config.methods || {}, fields = config.fields || {};
  var setter = Object.keys(methods).find(function (key) { return id(methods[key]) === 20; });
  var getter = Object.keys(fields).find(function (key) { return id(fields[key].getter) === 17; });
  if (!setter || !getter) return null;
  var profile = Object.assign({}, config, {methods:{}, fields:{}, events:{}});
  profile.methods[setter] = methods[setter];
  profile.fields[getter] = fields[getter];
  return {config:profile, getter:getter, setter:setter};
}

function discover(root) {
  var apps = fs.readdirSync(root).filter(function (entry) { return /^oap_\d+$/.test(entry); });
  for (var i = 0; i < apps.length; i++) {
    var file = path.join(root, apps[i], 'someipInterfaces', 'de_bmw_dass_XView3D.json');
    try {
      var stat = setup.safe(file, true);
      if (!stat || !stat.isFile() || stat.size > 2097152) continue;
      var result = cameraProfile(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (result) return result;
    } catch (error) {
      if (error.code === 'EACCES' || error instanceof SyntaxError) continue;
      throw error;
    }
  }
  throw Error('BMW XView3D camera profile with the expected getter and method is unavailable');
}

function number(value, labels) {
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(labels, value)) return labels[value];
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255) return value;
  if (typeof value === 'string' && /^\d{1,3}$/.test(value) && Number(value) <= 255) return Number(value);
  return null;
}

function stateHex(value) {
  if (Buffer.isBuffer(value) && value.length === 3) return value.toString('hex');
  if (!value || typeof value !== 'object') return null;
  var result = [number(value.application, applications), number(value.mode, modes), number(value.perspective, {})];
  return result.indexOf(null) < 0 ? Buffer.from(result).toString('hex') : null;
}

function perspective(hex) {
  if (hex === '323207') return {application:'DR_STANDBY', mode:'MODE_MOSAIK', perspective:7};
  if (hex === '000000') return {application:0, mode:0, perspective:0};
  throw Error('Unsupported BimmerVision camera request');
}

function bounded(operation, label) {
  var timer;
  var timeout = new Promise(function (resolve, reject) {
    timer = setTimeout(function () { reject(Error(label + ' timed out')); }, 2500);
  });
  return Promise.race([operation, timeout]).finally(function () { clearTimeout(timer); });
}

function Session(options) {
  var o = options || {};
  this.options = o;
  this.report = o.report || function () {};
  this.controller = new CameraControl({nowMs:o.nowMs, nowUs:o.nowUs, onEvent:this.report});
  this.retryAt = 0;
  this.running = false;
}
Session.prototype.start = async function () {
  if (this.running || this.pendingStop || Date.now() < this.retryAt) return;
  this.running = true;
  var self = this;
  this.operation = (async function () {
    var profile = (self.options.discover || discover)(self.options.profileRoot || '/var/opt/public/oap');
    var native = self.options.someip || require('/usr/lib/someip.node');
    var proxy = await bounded(native.buildProxy(profile.config, '1'), 'BMW camera proxy creation');
    self.proxy = proxy;
    await bounded(proxy.init(), 'BMW camera proxy initialization');
    if (!self.running) return;
    if (typeof proxy.callMethod !== 'function') throw Error('BMW camera proxy method calls are unavailable');
    var write = Promise.resolve();
    self.controller.start(function (request) {
      if (request === 'call 0x3003 1 17 1') return;
      var state = perspective(request.slice(-6));
      write = write.then(function () { return bounded(proxy.callMethod(profile.setter, state, 1500), 'BMW camera mode request'); }).catch(function (error) {
        self.health('request-failed', error.message);
      });
      self.write = write;
    });
    async function poll() {
      if (!self.running || self.polling) return;
      self.controller.tick();
      self.polling = (async function () {
        try {
          var state = stateHex(await bounded(proxy.getValue(profile.getter, 1500), 'BMW camera state read'));
          if (self.running) self.controller.observe(state);
        } catch (error) {
          if (self.running) self.health('read-failed', error.message);
        }
      })();
      try { await self.polling; } finally { self.polling = null; }
    }
    self.timer = setInterval(poll, 1000);
    if (self.timer.unref) self.timer.unref();
    self.health('connected', 'BMW XView3D camera state proxy initialized');
    await poll();
  })();
  try { await this.operation; }
  catch (error) {
    this.health('unavailable', error.message);
    this.retryAt = Date.now() + 15000;
    if (this.running) {
      this.running = false;
      if (this.proxy) await bounded(this.proxy.shutdown(), 'BMW camera proxy shutdown').catch(function () {});
      this.proxy = null;
    }
  } finally { this.operation = null; }
};
Session.prototype.health = function (state, reason) {
  this.report({type:'camera-transport', state:state, reason:String(reason || '').slice(0,160)});
};
Session.prototype.snapshot = function (atUs) { return this.controller.snapshot(atUs); };
Session.prototype.stop = function () {
  if (this.pendingStop) return this.pendingStop;
  this.running = false;
  clearInterval(this.timer);
  var self = this;
  this.pendingStop = (async function () {
    if (self.operation) await self.operation.catch(function () {});
    if (self.polling) await self.polling;
    self.controller.stop();
    if (self.write) await self.write;
    self.write = null;
    if (self.proxy) await bounded(self.proxy.shutdown(), 'BMW camera proxy shutdown').catch(function () {});
    self.proxy = null;
  })().finally(function () { self.pendingStop = null; });
  return this.pendingStop;
};

module.exports = {Session:Session, cameraProfile:cameraProfile, stateHex:stateHex, perspective:perspective};
