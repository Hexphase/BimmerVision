'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const cp = require('child_process');
const registry = '/var/opt/public/oap';
const recorder = '/var/opt/bimmervision-recorder/current';
const idPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const counters = ['packets', 'writtenVideoPackets', 'applicationDroppedPackets', 'observedSequenceGaps', 'queuedBytes', 'maxSyncUs', 'lastVideoWriteMonotonicUs'];
function clockUs() {
  const t = process.hrtime();
  return t[0] * 1000000 + Math.floor(t[1] / 1000);
}
function readJSON(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.size > 524288) return {};
    const data = Buffer.alloc(s.size);
    return JSON.parse(data.toString('utf8', 0, fs.readSync(fd, data, 0, data.length, 0))) || {};
  } catch (_) { return {}; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function app(name) {
  const uid = readJSON(path.join(registry, 'oap_12201/data/apps', name + '.json')).userId;
  if (!Number.isInteger(uid) || uid < 12203 || uid > 65535) return {};
  const pkg = readJSON(path.join(registry, 'oap_' + uid, 'source/package.json'));
  return pkg.name === name ? {uid, version:version(pkg.version)} : {};
}
function version(v) { return typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ? v : null; }
function cleanStatus(s, now) {
  const age = Number.isSafeInteger(s.heartbeatMonotonicUs) ? now - s.heartbeatMonotonicUs : null;
  if (age === null || age < 0 || age > 6000000) return {fresh:false};
  const result = {fresh:true, ageMs:Math.round(age / 1000), enabled:typeof s.recordingEnabled === 'boolean' ? s.recordingEnabled : null,
    clipId:idPattern.test(s.activeId || '') ? s.activeId : null, error:!!s.error, storageWarning:!!s.storageWarning, usbReady:!!s.drive,
    backupPause:s.recordingPausedForBackup === true, metrics:{}};
  counters.forEach(k => {
    if (s.metrics && Number.isSafeInteger(s.metrics[k]) && s.metrics[k] >= 0) result.metrics[k] = s.metrics[k];
  });
  return result;
}
function status(uid) {
  return cleanStatus(uid ? readJSON('/tmp/bimmervision-' + uid + '/recorder-status.json') : {}, clockUs());
}
function recorderVersion() { return version(readJSON(path.join(recorder, 'version.json')).version); }
// The installed recorder owns camera selection. This separate client only reads current state.
function observe(onChange) {
  const child = cp.spawn(path.join(recorder, 'perception-receiver'), ['serve'], {stdio:['pipe','pipe','ignore']});
  let value = null, at = 0, alive = true;
  const lines = readline.createInterface({input:child.stdout});
  lines.on('line', line => {
    const match = /^ok ([a-f0-9]{6})\s*$/i.exec(line);
    if (!match || !alive) return;
    const now = clockUs(), hex = match[1].toLowerCase();
    if (hex !== value || now - at > 2500000) onChange(hex, now);
    value = hex; at = now;
  });
  const lost = () => { alive = false; };
  child.on('error', lost); child.on('exit', lost); child.stdin.on('error', lost);
  function poll() { if (alive && child.stdin.writable && !child.stdin.writableLength) child.stdin.write('call 0x3003 1 17 1\n'); }
  poll();
  const timer = setInterval(poll, 1000);
  return {read(now) { return alive && at && now - at >= 0 && now - at <= 2500000 ? {hex:value, ageMs:Math.round((now-at)/1000)} : null; },
    close() { alive=false; clearInterval(timer); lines.close(); child.kill(); }};
}
module.exports = {app, cleanStatus, status, recorderVersion, observe, clockUs};

module.exports.hardware=function(){
 const v=readJSON('/var/opt/bimmervision-recorder/data/hardware.json');
 return {hardwareTest:typeof v.hardwareTest==='boolean'?v.hardwareTest:null,adapterVerified:typeof v.adapterVerified==='boolean'?v.adapterVerified:null,
 enrolledStreamCount:Number.isInteger(v.streams)?v.streams:null,vehicleViewEnablement:'unavailable'};
};

// Fixed, read-only field getters from BMW's ID7 XView3D v1 interface.
module.exports.viewSettings=function(){
 const fields=[['activationMode',5,['automatic','fixed rear camera']],['topView',32,['no degradation','camera degraded']],
  ['sideView',33,['no degradation','camera degraded']],['driveRecorderDegradationRaw',37,null]];
 return new Promise(resolve=>{
  const child=cp.spawn(path.join(recorder,'perception-receiver'),['serve'],{stdio:['pipe','pipe','ignore']});
  let output='';
  const timer=setTimeout(()=>child.kill('SIGKILL'),8000);
  function done(){
   clearTimeout(timer);
   const lines=output.trim().split('\n'),result={};
   fields.forEach(([name,id,labels],i)=>{
    const m=lines.length===fields.length && /^ok ([0-9a-f]{2})$/i.exec(lines[i]);
    const code=m?parseInt(m[1],16):null;
    result[name]=code===null?null:labels?(labels[code]||'unknown ('+code+')'):code;
   });
   resolve(result);
  }
  child.once('error',done);child.once('close',done);child.stdin.on('error',()=>{});
  child.stdout.on('data',b=>{if(output.length<1024)output+=b;});
  child.stdin.end(fields.map(f=>'call 0x3003 1 '+f[1]+' 1\n').join(''));
 });
};
