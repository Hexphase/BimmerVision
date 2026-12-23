'use strict';

var assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
var AppSampler = require('../recorder/files/head-unit-resources').AppSampler;
var DiagnosticSession = require('../recorder/files/diagnostic-session').DiagnosticSession;

function fixture() {
  var root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bv-app-resources-'));
  var options = {proc: path.join(root, 'proc'), registry: path.join(root, 'registry'), deploy: path.join(root, 'deploy.json')};
  fs.mkdirSync(options.proc);
  fs.mkdirSync(options.registry);
  fs.writeFileSync(options.deploy, JSON.stringify({apps: {bimmervision: {}, mapapp: {}, music: {}, installed: {}, '../../private': {}}}));
  [['bimmervision',12203], ['mapapp',12204], ['music',12205], ['installed',12206]].forEach(function(entry) {
    fs.writeFileSync(path.join(options.registry, entry[0] + '.json'), JSON.stringify({userId:entry[1]}));
  });
  function system(ticks) {
    var totals = ' ' + ticks + ' 0 0 ' + ticks + ' 0 0 0 0 ' + ticks/2 + ' 0\n';
    fs.writeFileSync(path.join(options.proc, 'stat'), 'cpu' + totals + 'cpu0' + totals + 'cpu2' + totals + 'intr 4\n');
  }
  function proc(pid, uid, rss, utime, stime, start, state) {
    var dir = path.join(options.proc, String(pid));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir);
    state = state || 'S';
    var fields = [state].concat(new Array(19).fill(0));
    fields[11] = utime;
    fields[12] = stime;
    fields[19] = start;
    fs.writeFileSync(path.join(dir, 'stat'), pid + ' (arbitrary ) process name) ' + fields.join(' ') + '\n');
    fs.writeFileSync(path.join(dir, 'status'), 'Name:\tSensitiveName\nState:\t' + state + '\nUid:\t' + uid + '\t' + uid + '\t' + uid + '\t' + uid + '\n' +
      (rss == null ? '' : 'VmRSS:\t' + rss + ' kB\n'));
  }
  function exit(pid) { fs.rmSync(path.join(options.proc, String(pid)), {recursive:true}); }
  return {root:root, options:options, system:system, proc:proc, exit:exit};
}

async function main() {
  var f = fixture();
  try {
    var sampler = new AppSampler(f.options);
    f.system(1000);
    f.proc(42, 12204, 10240, 40, 5, 25);
    f.proc(43, 12204, 2048, 30, 5, 32);
    f.proc(44, 12205, 4096, 330, 5, 20);
    f.proc(45, 12203, 512, 3, 4, 24);
    f.proc(46, 0, 8192, 300, 5, 20);
    f.proc(48, 13000, 6144, 12, 3, 22);
    fs.writeFileSync(path.join(f.options.registry, 'road-ahead.json'), JSON.stringify({userId:12223}));
    f.proc(49, 12223, 4096, 10, 2, 13);
    f.proc(47, 12204, 8192, 300, 5, 20, 'Z');
    var warm = await sampler.sample();
    assert.deepStrictEqual(warm, {coverage:'oap-apps-and-unregistered-uids', metricsVersion:3, running:[
      {app:'bimmervision', processes:1, rssBytesSum:524288, cpuPercent:null},
      {app:'mapapp', processes:2, rssBytesSum:12582912, cpuPercent:null},
      {app:'music', processes:1, rssBytesSum:4194304, cpuPercent:null},
      {app:'road-ahead', processes:1, rssBytesSum:4194304, cpuPercent:null},
      {app:'third-party-uid-13000', processes:1, rssBytesSum:6291456, cpuPercent:null}
    ]});

    f.system(1100);
    f.proc(49, 12223, 4096, 20, 2, 13);
    f.proc(42, 12204, 10240, 60, 10, 25);
    f.proc(43, 12204, 3072, 35, 15, 32);
    var usage = (await sampler.sample()).running;
    assert.deepStrictEqual(usage[1], {app:'mapapp', processes:2, rssBytesSum:13631488, cpuPercent:40});
    assert.strictEqual(usage[2].cpuPercent, 0);
    assert.strictEqual(usage.find(row=>row.app==='road-ahead').cpuPercent,10);
    assert(!JSON.stringify(usage).includes('SensitiveName'));

    f.system(1200);
    f.proc(43, 12204, 2048, 200, 30, 1400);
    f.proc(44, 12205, null, 335, 5, 20);
    var reused = (await sampler.sample()).running;
    assert.strictEqual(reused[1].cpuPercent, null);
    assert.strictEqual(reused[2].cpuPercent, 5);
    assert.strictEqual(reused[2].rssBytesSum, null);

    f.system(1300);
    f.exit(43);
    var exited = (await sampler.sample()).running;
    assert.strictEqual(exited[1].processes, 1);
    assert.strictEqual(exited[1].cpuPercent, null);
    f.system(1400);
    assert.strictEqual((await sampler.sample()).running[1].cpuPercent, 0);
    f.system(1500);
    f.proc(42, 12204, 10240, 210, 10, 25);
    assert.strictEqual((await sampler.sample()).running[1].cpuPercent, 150, 'A multithreaded app can exceed one core');

    await checkSession(f);
  } finally {
    fs.rmSync(f.root, {recursive:true, force:true});
  }
  console.log('head-unit app resource regression passed');
}

async function checkSession(f) {
  var now = 10_000;
  var usb = path.join(f.root, 'usb');
  fs.mkdirSync(usb);
  var session = new DiagnosticSession({enabled:true, nowMs:function(){return now;}, appResources:f.options});
  assert.strictEqual(session.attach(usb, {check:async function(){}}), true);
  var log = session.logger;
  var events = [];
  var write = log.log;
  log.log = function(event, data) { events.push(event); return write.call(this,event,data); };
  try {
    session.observe({recordingEnabled:true});
    assert.strictEqual(events.includes('running-apps'), false, 'observe must return before scanning processes');
    await session.appWork;
    assert.strictEqual(events.filter(function(event){return event === 'running-apps';}).length, 1);
    await session.flush();
    var directory = path.join(usb, 'BimmerVision-Logs');
    var file = fs.readdirSync(directory)[0];
    var rows = fs.readFileSync(path.join(directory,file), 'utf8').trim().split('\n').map(JSON.parse);
    var sample = rows.find(function(row){return row.event==='running-apps';});
    assert.strictEqual(sample.data.metricsVersion, 3);
    assert.strictEqual(sample.data.running[0].app, 'bimmervision');
    assert.strictEqual(sample.data.running[0].cpuPercent, null);
    var health = rows.find(function(row){return row.event==='health';});
    assert.ok(health.data.analysis);
    now += 5000;
    session.observe({recordingEnabled:true});
    assert.strictEqual(session.appWork, null);
    now += 25000;
    session.observe({recordingEnabled:true});
    var pending = session.appWork;
    await session.setEnabled(false);
    await pending;
    assert.strictEqual(events.filter(function(event){return event === 'running-apps';}).length, 1,
      'A scan from a stopped USB session must not append');
  } finally {
    await session.close();
  }
}

main().catch(function(error) { console.error(error); process.exitCode = 1; });
