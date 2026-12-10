'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const app = path.resolve(process.env.BV_TEST_APP_ROOT || path.join(__dirname, '../idrive'));
const {frames} = require(path.join(app, 'src/widget-image'));
const recording = {
  status: 'Recording', action: 'Tap to save', space: '30.1 GB free of 68.7 GB', percent: 44
};

// These widgets are emitted by the app's PNG encoder with unfiltered scanlines.
function pixels(png) {
  const data = [];
  for (let offset = 8; offset < png.length;) {
    const size = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT')
      data.push(png.subarray(offset + 8, offset + 8 + size));
    offset += size + 12;
  }
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const channels = png[25] === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(data)), stride = width * channels + 1;
  assert.equal(raw.length, stride * height);
  for (let y = 0; y < height; y++) assert.equal(raw[y * stride], 0);
  return {width, height, channels, at(x, y) {
    const i = y * stride + 1 + x * channels;
    return raw.subarray(i, i + channels);
  }};
}

function changed(a, b) {
  let count = 0, left = a.width, top = a.height, right = -1, bottom = -1;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    if (a.at(x, y).equals(b.at(x, y))) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    count++;
  }
  return {left, top, right, bottom, count};
}

test('the large image keeps the phone on screen throughout the red blink', () => {
  const phone = frames({...recording, phoneConnected: true}), alone = frames(recording);
  const lit = changed(pixels(phone.primary), pixels(alone.primary));
  assert.ok(lit.count >= 140 && lit.bottom - lit.top > lit.right - lit.left, 'recognizable handset');
  assert.deepEqual(lit, changed(pixels(phone.alternate), pixels(alone.alternate)));
  const blink = changed(pixels(phone.primary), pixels(phone.alternate));
  assert.ok(blink.count >= 250 && blink.left >= 48 && blink.right <= 336, 'large inset light');
});

test('save prompt and confirmed time window appear in the large tile’s readable center', () => {
  const render = model => pixels(frames(model).primary);
  const cue = changed(render(recording), render({...recording, action: ''}));
  assert.ok(cue.left >= 48 && cue.right <= 336 && cue.top >= 64 && cue.bottom <= 182);
  assert.ok(cue.bottom - cue.top >= 18, 'save action is readable at tile size');
  const saved = {...recording, action: 'Recording locked', window: '30s before + 30s after'};
  const plus = changed(render({...saved, window: '+'}), render({...saved, window: ' '}));
  assert.ok(plus.count >= 8, 'window separator has ink in the embedded font');
  const duration = changed(render(saved), render({...saved, window: ' '}));
  assert.ok(duration.count >= 240 && duration.top > cue.bottom && duration.bottom < 193);
  const warning = changed(render({...saved, detail: 'USB disconnected during save'}),
    render({...saved, detail: ' '}));
  assert.ok(warning.count >= 100 && warning.top > duration.bottom, 'warning and window have distinct lines');
});

test('the native compact slot composes the same phone and red light in all four states', () => {
  const folder = path.join(app, 'rhmiDataStartWidget/variantGroups/Common/images');
  const load = name => pixels(fs.readFileSync(path.join(folder, 'bv-indicator-' + name + '.png')));
  const idle = load('idle'), red = load('recording'), phone = load('phone'), both = load('phone-recording');
  for (const p of [idle, red, phone, both]) assert.deepEqual([p.width,p.height,p.channels],[121,68,4]);
  let redPixels = 0, phonePixels = 0;
  for (let y = 0; y < idle.height; y++) for (let x = 0; x < idle.width; x++) {
    assert.equal(idle.at(x,y)[3], 0);
    const r = red.at(x,y), p = phone.at(x,y);
    assert.ok(!(r[3] && p[3]), 'the light and phone are distinct');
    assert.deepEqual(both.at(x,y), r[3] ? r : p);
    if (r[3] > 128 && r[0] > 200 && r[1] < 120) redPixels++;
    if (p[3] > 128) phonePixels++;
  }
  assert.ok(redPixels >= 300 && phonePixels >= 500, 'icons remain visible at native size');
});
