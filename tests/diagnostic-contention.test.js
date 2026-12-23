'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {correlate}=require('../recorder/files/diagnostic-session');

test('contention analysis distinguishes head-unit CPU pressure from USB write pressure',()=>{
 const both=correlate('Head unit CPU busy · over 95% in use',{queuedBytes:40*1024*1024,queueLimit:64*1024*1024,maxWriteUs:1200000,maxSyncUs:3000000});
 assert.deepEqual(both,{cpuPressure:true,writePressure:true,queuePercent:62.5,likelyCause:'combined-head-unit-and-usb-pressure'});
 const cpu=correlate('Head unit CPU busy · over 95% in use',{queuedBytes:0,queueLimit:64*1024*1024,maxWriteUs:1000,maxSyncUs:2000});
 assert.equal(cpu.likelyCause,'head-unit-cpu-pressure');
 const usb=correlate('',{queuedBytes:40*1024*1024,queueLimit:64*1024*1024,maxWriteUs:1200000,maxSyncUs:3000000});
 assert.equal(usb.likelyCause,'usb-write-pressure');
});

test('USB health includes camera outcomes without copying raw watchdog data',()=>{
 const {DiagnosticSession}=require('../recorder/files/diagnostic-session');
 const session=new DiagnosticSession({enabled:true});
 let health;
 session.logger={log(kind,row){if(kind==='health')health=row;return false;}};
 session.observe({recordingEnabled:true,cameraWatchdog:{parkingChecks:1,events:['private'],
  activation:{phase:'retry',unconfirmed:3,readTimeouts:1,lastFailure:'read-timeout',raw:'private'}}});
 assert.deepEqual(health.camera,{parkingChecks:1,phase:'retry',unconfirmed:3,readTimeouts:1,lastFailure:'read-timeout'});
});
