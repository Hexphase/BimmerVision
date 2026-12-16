'use strict';

// Standalone OAP compatibility check. No recorder, writes, or network calls.
const fs = require('fs');

function report(runtime, exists) {
  const match = runtime.platform === 'linux' && runtime.arch === 'arm64';
  const paths = ['/usr/lib', '/usr/lib/aarch64-linux-gnu', '/opt/ext/rootfs/usr/lib'];
  const bridge = paths.some(dir => exists(dir + '/libias-media_transport-avb_ufipc_bridge.so.1'));
  return [
    match ? 'ARM64 Linux runtime detected' : 'Expected ARM64 Linux. This runtime is ' + runtime.platform + ' ' + runtime.arch,
    'Node ' + runtime.version + '   /   N-API ' + (runtime.versions.napi || 'unknown'),
    bridge ? 'AVB bridge file visible. Capture untested.' : 'AVB bridge not visible in standard paths.',
    'Recording and playback unavailable in this build.'
  ];
}

async function start(app, runtime, exists) {
  const entry = require('../rhmiData/application.json').application.entryPoints[0].uuid;
  let closed = false, ready = false, pending = false, presses = 0;
  let home, status, button, rhmi;
  const info = report(runtime, exists);
  const paint = async () => {
    if (closed) return;
    await status.setValue(0, 'Text', info.join('\n'), 'Text');
    await button.setValue(0, 'Text', presses ? 'Input received (' + presses + ') · Test again' : 'Test iDrive controller or touch', 'Text');
  };
  function fail(err) { console.error('BimmerVision ARM64 UI', err.message); }
  function test() { presses++; paint().catch(fail); }
  async function open() {
    if (closed) return;
    if (!ready) { pending = true; return; }
    await rhmi.openEntryState(entry);
    await rhmi.openState('HOME');
    await paint();
  }
  function active() {
    if (!closed && app.registerActive) Promise.resolve(app.registerActive()).catch(fail);
  }
  app.on('shutdown', () => {
    closed = true;
    if (button) button.removeListener('action', test);
  });
  app.on('appStatusProxyReady', active);
  app.on('entryPointExecute', () => open().catch(fail));
  await app.start();
  if (closed) return;
  active();
  for (let n = 0; !app.rhmiApplication && !closed && n < 90; n++)
    await new Promise(resolve => setTimeout(resolve, 1000));
  if (closed) return;
  rhmi = app.rhmiApplication;
  if (!rhmi) throw Error('BMW Remote HMI unavailable');
  if (app.initialized) await app.initialized();
  home = rhmi.getByName('HOME');
  status = rhmi.getByName('HOME_STATUS');
  button = rhmi.getByName('HOME_ALL');
  if (home.updateResources) await home.updateResources();
  await rhmi.mapEntryState(entry, home);
  button.on('action', test);
  await paint();
  ready = true;
  if (pending || ['ENTRY_POINT','BOOKMARK','LUM'].indexOf(app.startReason) !== -1 ||
      (process.argv.indexOf('--startReason') >= 0 && ['ENTRY_POINT','BOOKMARK','LUM'].indexOf(process.argv[process.argv.indexOf('--startReason')+1]) !== -1)) await open();
}

module.exports = { start, report };
if (require.main === module)
  start(new (require('oap-sdk').OnlineApp)(), process, fs.existsSync)
    .catch(err => { console.error(err.message); process.exitCode = 1; });
