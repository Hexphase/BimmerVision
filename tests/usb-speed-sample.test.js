'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { measure } = require('../recorder/files/usb-speed-test');

test('an explicitly requested paused drive test timestamps its own flushed sample', async t => {
  const mount = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bv-usb-sample-')));
  t.after(() => fs.rmSync(mount, {recursive:true,force:true}));
  let time = 1000000;
  const sample = await measure({mount,check:async()=>{}}, () => ({free:128*1024*1024}),
    () => time += 30000000, () => {}, undefined, {durationUs:90000000});
  assert.equal(sample.measuredAtUs, time);
  assert.equal(sample.durationUs, 90*1000000);
  assert.ok(sample.testDurationUs>=90*1000000);
  assert.deepEqual(fs.readdirSync(mount), []);
});
