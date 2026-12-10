'use strict';
const assert=require('assert');
const {compare,counters,powerLines}=require('../collector/files/sleep-monitor');
const sources=counters('name active_count wakeup_count prevent_suspend_time\nusb1 42 3 100');
const a={boot:'a',uptime:100,monotonic:80,sources,written:200};
const b={boot:'a',uptime:180,monotonic:90,sources:[['usb1',4,150]],written:400};
assert.equal(compare(a,b).suspendedSeconds,70);
assert.deepEqual(compare(a,b).wakeSources,[{name:'usb1',delta:1}]);assert.deepEqual(compare(a,b).preventSuspendTime,[{name:'usb1',deltaMs:50}]);
assert.equal(compare(a,b).videoPacketsAdded,200);
assert.equal(compare(a,Object.assign({},b,{boot:'b'})).suspendedSeconds,null);
assert.equal(compare(a,Object.assign({},b,{written:1})).videoPacketsAdded,null);
assert.deepEqual(powerLines('[1.01] PM: suspend entry\n[2.25] private payload\n[3.1] PM: suspend exit',2,4),[{monotonicSeconds:3.1,kind:'kernel resume'}]);
console.log('Sleep interval, boot boundary, counter reset, wake source and kernel filtering checks passed');

assert.deepEqual(powerLines('[2.0] PM: suspend entry (deep)',1,3),[{monotonicSeconds:2,kind:'kernel suspend entry',suspendMode:'deep'}]);
