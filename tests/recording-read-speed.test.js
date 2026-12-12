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
test('starts uncapped with no samples, stale tests or historical stalls', () => {
  const b = new RecordingReadBudget();
  assert.equal(b.limit(capture,now),0);
  const old = {...metrics, applicationDroppedPackets:2, maxSyncUs:1637667, maxWriteUs:600000};
  assert.equal(b.limit({...capture,metrics:old},now),0);
  for (const change of [{measuredAtUs:now*1000-3600000001},{measuredAtUs:now*1000+1000},{error:'failed'}])
    assert.equal(b.limit({...capture,usbSpeedTest:{...freshTest,result:'slow',...change}},now),0);
});
test('slow drive measurements throttle while recent, ordinary drives stay uncapped', () => {
  for (const [mbps,result,limit] of [[2,'slow',MiB],[8,'limited',MiB],[15,'limited',MiB],[10,'headroom',0],[80,'headroom',0]]) {
    const state = {...capture,usbSpeedTest:{...freshTest,mbps,result}};
    assert.equal(new RecordingReadBudget().limit(state,now),limit);
  }
  const b = budgetWithRead(3);
  assert.equal(b.limit(capture,now),0);
  b.observe(MiB/2,150,now+150);
  assert.equal(b.limit(capture,now+150),MiB);
  assert.equal(b.limit(capture,now+4000),0);
  b.observe(MiB/2,10,now+200);
  assert.equal(b.limit(capture,now+200),0);
});
test('new stalls and drops back off temporarily, even across requests', () => {
  for (const change of [{applicationDroppedPackets:1},{syncUs:600000},{writeUs:900000},{writeErrors:1}]) {
    const b = new RecordingReadBudget(), before = {...capture,metrics:{...metrics,writeErrors:0}};
    const after = {...capture,metrics:{...before.metrics,...change}};
    assert.equal(b.limit(before,now),0);
    b.recordingSpeed(after,now+1);
    assert.equal(b.limit(after,now+2),MiB);
    assert.equal(b.limit(after,now+2500),MiB);
    assert.equal(b.limit(after,now+3100),0);
  }
});
test('live queue and resource pressure protect capture without penalizing normal batches', () => {
  const b = new RecordingReadBudget();
  for (const change of [{queuedBytes:MiB},{metrics:{queueLimit:512*1024,queuedBytes:192*1024}},
                        {resourceWarning:'high load'},{activeId:null},{finalizing:true}])
    assert.equal(b.limit({...capture,...change},now),MiB);
  assert.equal(b.limit({...capture,queuedBytes:65536},now),0);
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

test('64 MiB writer tolerates flush bursts and reduces throughput in steps', () => {
  const b = new RecordingReadBudget();
  for (const [queued, limit] of [[0,0],[2,0],[4,4],[6,4],[8,2],[12,1],[2,0]]) {
    const state = {...capture, metrics:{...metrics,queueLimit:64*MiB,queuedBytes:queued*MiB}};
    assert.equal(b.limit(state,now),limit*MiB);
  }
  const live = {...metrics,queueLimit:64*MiB,queuedBytes:MiB,syncUs:1500000};
  assert.equal(b.limit({...capture,metrics:live},now+1),0);
  assert.equal(b.limit({...capture,metrics:{...live,applicationDroppedPackets:1}},now+2),MiB);
});
