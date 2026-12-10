'use strict';

var fs = require('fs');
var promisify = require('util').promisify;
var readFile = promisify(fs.readFile);
var readDir = promisify(fs.readdir);
var count = require('./resource-schema').count;
var APP_REGISTRY = '/var/opt/public/oap';
var MAX_SCAN = 1024;
var MAX_EXPORT = 128;
var ROLE_BY_COMM = new Map([
  ['perception-rece', 'icam-readout'], ['receiver', 'rtp-receiver'], ['oapcontroller', 'oap-controller'],
  ['systemd', 'init'], ['dbus-daemon', 'system-bus'], ['systemd-journal', 'journal'], ['wpa_supplicant', 'wifi']
]);

function processStat(text) {
  var end = text.lastIndexOf(')');
  if (end < 0) return null;
  var fields = text.slice(end + 1).trim().split(/\s+/);
  var cpu = Number(fields[11]) + Number(fields[12]);
  var start = Number(fields[19]);
  if (fields[0] === 'Z' || !count(cpu) || !count(start)) return null;
  return { cpu: cpu, start: start,
    role: ROLE_BY_COMM.get(text.slice(text.indexOf('(') + 1, end)) || null };
}
function cpuCounters(text) {
  var line = text.split('\n')[0].trim().split(/\s+/);
  var ticks = line.slice(1, 9).map(Number);
  if (line[0] !== 'cpu' || ticks.length < 4 || !ticks.every(count)) return null;
  return { total: ticks.reduce(function (sum, n) { return sum + n; }, 0),
    idle: ticks[3] + (ticks[4] || 0) };
}
function metrics(text, labels) {
  var out = {};
  Object.keys(labels).forEach(function (label) {
    var match = new RegExp('^' + label + ':\\s*(\\d+)\\s+kB$', 'm').exec(text);
    var bytes = match && Number(match[1]) * 1024;
    if (count(bytes)) out[labels[label]] = bytes;
  });
  return out;
}
function memoryCounters(text) {
  var result = metrics(text, {
    MemTotal: 'totalBytes', MemAvailable: 'availableBytes',
    SwapTotal: 'swapTotalBytes', SwapFree: 'swapFreeBytes'
  });
  if (result.availableBytes <= result.totalBytes) result.usedBytes = result.totalBytes - result.availableBytes;
  if (result.swapFreeBytes <= result.swapTotalBytes) result.swapUsedBytes = result.swapTotalBytes - result.swapFreeBytes;
  delete result.swapFreeBytes;
  return result;
}
function portion(part, whole) {
  if (!(whole > 0) || part < 0 || part > whole) return null;
  return Math.round(part * 10000 / whole) / 100;
}
function quiet(promise, fallback) {
  return promise.catch(function () { return fallback; });
}

function Sampler(options) {
  var o = options || {};
  this.read = o.read || function (file) { return readFile(file, 'utf8'); };
  this.list = o.list || readDir;
  this.self = String(process.pid);
  this.previousCpu = null;
  this.previous = new Map();
  this.appSlots = new Map();
  this.nextSlot = 0;
}
Sampler.prototype.readProcess = async function (pid, registered) {
  var dir = '/proc/' + pid;
  var stat = processStat(await quiet(this.read(dir + '/stat'), ''));
  if (!stat) return null;
  var status = await quiet(this.read(dir + '/status'), '');
  var after = processStat(await quiet(this.read(dir + '/stat'), ''));
  if (!after || after.start !== stat.start) return null;
  var uid = /^Uid:[ \t]+(\d+)[ \t]/m.exec(status);
  var rss = metrics(status, { VmRSS: 'rssBytes' }).rssBytes;
  var oap = null;
  if (uid && registered.has(uid[1])) {
    if (!this.appSlots.has(uid[1])) this.appSlots.set(uid[1], this.appSlots.size + 1);
    oap = this.appSlots.get(uid[1]);
  }
  var prior = this.previous.get(pid);
  if (!prior || prior.start !== stat.start) prior = null;
  return { pid: pid, start: stat.start, cpu: after.cpu, prior: prior, oap: oap,
    role: pid === this.self ? null : after.role,
    rssBytes: rss === undefined ? null : rss };
};
Sampler.prototype.run = async function () {
  var inputs = await Promise.all([
    quiet(this.read('/proc/stat'), ''), quiet(this.read('/proc/meminfo'), ''),
    quiet(this.list('/proc'), null), quiet(this.list(APP_REGISTRY), null)
  ]);
  var pids = (inputs[2] || []).filter(function (name) { return /^\d{1,10}$/.test(name); });
  var registered = new Set((inputs[3] || []).reduce(function (out, entry) {
    var match = /^oap_(\d{5})$/.exec(entry);
    if (match && Number(match[1]) >= 12203 && Number(match[1]) <= 65535) out.push(match[1]);
    return out;
  }, []));
  // Read on the libuv pool in small batches so sampling yields to camera I/O.
  var sorted = pids.slice().sort(function (a, b) { return Number(a) - Number(b); });
  if (sorted.indexOf(this.self) >= MAX_SCAN) {
    sorted.splice(sorted.indexOf(this.self), 1);
    sorted.unshift(this.self);
  }
  var scanned = sorted.slice(0, MAX_SCAN);
  var rows = [];
  for (var start = 0; start < scanned.length; start += 8) {
    var batch = await Promise.all(scanned.slice(start, start + 8).map(function (pid) {
      return this.readProcess(pid, registered);
    }, this));
    rows = rows.concat(batch.filter(Boolean));
  }

  var cpu = cpuCounters(inputs[0]);
  var delta = cpu && this.previousCpu && cpu.total - this.previousCpu.total;
  var idle = cpu && this.previousCpu && cpu.idle - this.previousCpu.idle;
  var systemPct = idle === null || idle < 0 ? null : portion(delta - idle, delta);
  var previous = new Map();
  var apps = new Map();
  var processes = rows.map(function (row) {
    var slot = row.prior ? row.prior.slot : ++this.nextSlot;
    previous.set(row.pid, { start: row.start, slot: slot, cpu: row.cpu });
    var ticks = row.prior && row.cpu >= row.prior.cpu ? row.cpu - row.prior.cpu : null;
    var cpuPct = ticks === null ? null : portion(ticks, delta);
    if (row.oap !== null) {
      var app = apps.get(row.oap) || { slot: row.oap, processes: 0, ticks: 0, rssBytes: 0,
        cpuMeasured: 0, rssMeasured: 0 };
      app.processes++;
      if (cpuPct !== null) { app.cpuMeasured++; app.ticks += ticks; }
      if (row.rssBytes !== null) { app.rssMeasured++; app.rssBytes += row.rssBytes; }
      apps.set(row.oap, app);
    }
    return { slot: slot, oap: row.oap, role: row.role, cpuPct: cpuPct, rssBytes: row.rssBytes };
  }, this);
  this.previous = previous;
  this.previousCpu = cpu;

  var byCpu = processes.slice().sort(function (a, b) { return (b.cpuPct || 0) - (a.cpuPct || 0); });
  var byRss = processes.slice().sort(function (a, b) { return (b.rssBytes || 0) - (a.rssBytes || 0); });
  var top = new Map();
  processes.filter(function (p) { return p.role === 'recorder'; }).forEach(function (p) { top.set(p.slot, p); });
  for (var i = 0; top.size < MAX_EXPORT && i < processes.length; i++) {
    top.set(byCpu[i].slot, byCpu[i]);
    if (top.size < MAX_EXPORT) top.set(byRss[i].slot, byRss[i]);
  }
  var appRows = Array.from(apps.values()).map(function (app) {
    app.cpuPct = app.cpuMeasured ? portion(app.ticks, delta) : null;
    if (!app.rssMeasured) app.rssBytes = null;
    delete app.ticks;
    return app;
  });
  appRows.sort(function (a, b) { return (b.cpuPct || 0) - (a.cpuPct || 0) || (b.rssBytes || 0) - (a.rssBytes || 0); });
  return { cpuPct: systemPct, memory: memoryCounters(inputs[1]), visiblePids: inputs[2] ? pids.length : null,
    readPids: rows.length, unreadPids: scanned.length - rows.length, oapRegistryAvailable: inputs[3] !== null,
    oapApps: appRows.slice(0, 64), processes: Array.from(top.values()) };
};

module.exports = { Sampler: Sampler, processStat: processStat };
