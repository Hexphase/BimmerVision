'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RecordingReadBudget } = require('../recorder/files/recording-read-budget');
const MiB = 1024 * 1024, now = 8000000;
const freshTest = {result:'headroom', mbps:80, bytes:16*MiB, worstFlushMs:50, measuredAtUs:now*1000};
const metrics = {writeBytes:32*MiB, writeUs:300000, writeGuardUs:20000,
  syncUs:80000, syncCalls:8, maxSyncUs:40000, maxWriteUs:20000,
  applicationDroppedPackets:0, lastVideoWriteMonotonicUs:now*1000};
const capture = {activeId:'recording', writeInProgress:true, queuedBytes:0};
function budgetWithRead(mbps = 100) {
  const budget = new RecordingReadBudget();
  budget.observe(512 * 1024, (512 * 1024) / (mbps * 1000), now);
  return budget;
}
test('active read cap needs both measured read speed and write headroom', () => {
  for (const [readMBps, writeMBps, limit] of [[8,80,1],[80,8,1],[10,80,2],[80,10,2],[20,80,0],[80,20,0],[80,80,0]]) {
    const state = {...capture, usbSpeedTest:{...freshTest, mbps:writeMBps}};
    assert.equal(budgetWithRead(readMBps).limit(state, now), limit*MiB);
  }
  assert.equal(new RecordingReadBudget().limit({...capture, usbSpeedTest:freshTest}, now), MiB);
  assert.equal(budgetWithRead().limit({...capture,linkSpeedMbps:5000}, now), MiB);
});
test('recent flushed recording writes can qualify without a manual speed test', () => {
  const b = budgetWithRead();
  assert.equal(b.limit({...capture, metrics}, now), 0);
  for (const change of [{writeBytes:4*MiB},{syncCalls:1},{lastVideoWriteMonotonicUs:0},
                        {writeUs:NaN},{syncUs:0},{applicationDroppedPackets:1},{maxSyncUs:500000}]) {
    assert.equal(b.limit({...capture,metrics:{...metrics,...change}}, now), MiB);
  }
  assert.equal(b.limit({...capture, metrics, usbSpeedTest:{...freshTest,result:'limited'}}, now), MiB);
});
test('stale samples, increased writer pressure and recently slow reads fall back', () => {
  const b = budgetWithRead(), state = {...capture, usbSpeedTest:freshTest};
  for (const bench of [{measuredAtUs:now*1000-3600000001},{measuredAtUs:now*1000+1000},
                       {bytes:4*MiB},{worstFlushMs:700},{mbps:Infinity},{result:'slow'}]) {
    assert.equal(b.limit({...state,usbSpeedTest:{...freshTest,...bench}}, now), MiB);
  }
  assert.equal(b.limit({...state, queuedBytes:MiB}, now), MiB);
  assert.equal(b.limit({...state, metrics:{...metrics,queueLimit:512*1024,queuedBytes:192*1024}}, now), MiB);
  assert.equal(b.limit({...state, metrics:{...metrics,maxWriteUs:600000}}, now), MiB);
  assert.equal(b.limit({...state, activeId:null}, now), MiB);
  assert.equal(b.limit(state, now+4000), MiB);
  b.observe(32768, 100, now+1);
  assert.equal(b.limit(state,now+1), MiB);
});

test('a write fault overrides headroom until a genuine pause and returns on resume', () => {
  const budget = budgetWithRead();
  const status = {...capture, metrics, recordingTransferActive:true, recordingWriteFaultLatched:true};
  assert.equal(budget.limit(status, now), MiB);
  assert.equal(budget.limit({...status, activeId:null, recordingTransferActive:false}, now), 0);
  assert.equal(budget.limit({...status, activeId:null}, now), MiB);
  assert.equal(budget.limit({...status, activeId:'rotated'}, now), MiB);
  assert.equal(budget.limit({...status, recordingWriteFaultLatched:false}, now), 0);
});
