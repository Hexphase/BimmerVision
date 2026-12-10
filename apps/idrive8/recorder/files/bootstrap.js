'use strict';

var fs = require('fs'), path = require('path'), setup = require('./setup'), io = require('./io');
var main = require('./main');

async function run() {
  process.umask(63);
  setup.platform();
  var root = __dirname;
  var base = '/var/opt/bimmervision-id8-recorder';
  var data = path.join(base, 'data');
  var marker = path.join(base, 'setup-status.json');
  var version = require('./version.json').version;
  var boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  var receiverHash = setup.json(path.join(root, 'RECEIVER-PROVENANCE.json')).sha256;
  if (setup.digest(path.join(root, 'receiver')) !== receiverHash) throw Error('Camera receiver checksum mismatch');
  setup.privateDir(data);
  var active, uid, timer, busy, stopped = false;

  async function publish(phase, state, app) {
    await io.atomicJSON(marker, {version:version, phase:phase, state:state, bootId:boot, uid:app ? app.uid : null});
    await io.chmod(marker, 420);
  }

  async function tick() {
    var app;
    try {
      app = setup.findApp();
      if (active && (!app || app.uid !== uid)) {
        await active.stop();
        active = null;
      }
      if (stopped || active) return;
      if (!app) {
        await publish('preparing', 'Waiting for BimmerVision iDrive 8 Beta app', app);
        return;
      }
      await publish('preparing', 'Starting iDrive 8 Beta recorder', app);
      var tls = await setup.ensureTLS(data);
      var captureConfig = path.join(data, 'beta-hardware.json');
      await io.atomicJSON(captureConfig, {betaCapture:true, uid:app.uid});
      if (stopped) return;
      active = await main.start({root:root, configFile:captureConfig, cacheDir:path.join(data,'route-cache'), tlsKey:tls.key, tlsCert:tls.cert});
      uid = app.uid;
      await publish('ready', 'iDrive 8 Beta recorder ready', app);
    } catch (error) {
      console.error('iDrive 8 Beta setup: ' + error.message);
      await publish('preparing', error.message, app).catch(function () {});
    }
  }

  function step() {
    busy = tick().finally(function () {
      if (!stopped) timer = setTimeout(step, 5000);
    });
  }
  async function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    if (busy) await busy;
    if (active) await active.stop();
  }
  ['SIGTERM','SIGINT'].forEach(function (signal) {
    process.once(signal, function () { stop().catch(function (error) { console.error(error.message); process.exitCode = 1; }); });
  });
  step();
}
module.exports = {run:run};
if (require.main === module) run().catch(function (error) { console.error(error.message); process.exitCode = 1; });
