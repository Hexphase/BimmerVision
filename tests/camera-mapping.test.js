'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = {
  schemaVersion: 1, confirmed: true, phase0: 'frontRear', phase1: 'leftRight', flipHalves: false
};
const correction = { atUs: 51000000, phase0: 'leftRight', flipHalves: false };

for (const [platform, modulePath] of [
  ['iDrive 7', '../recorder/files/library'],
  ['iDrive 8', '../apps/idrive8/recorder/files/library']
]) {
  const { Library } = require(modulePath);
  test(platform + ' persists clip-relative calibration corrections without changing the original video', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'bv-mapping-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const folder = path.join(root, id);
    await fs.mkdir(folder);
    const video = path.join(folder, 'capture.bvr');
    await fs.writeFile(video, 'original video');
    await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify({
      id, schemaVersion: 1, format: 'bvr1', complete: true, durationSeconds: 120
    }));
    const library = new Library(root, { guard: { check: async () => {} } });
    assert.deepEqual(await library.setMapping(id, base), base);

    const mapping = { ...base, changes: [correction, { atUs: 92500000, phase0: 'frontRear', flipHalves: true }] };
    assert.deepEqual(await library.setMapping(id, mapping), mapping);
    const mappingPath = await library.resolve(id, 'mapping.json');
    assert.deepEqual(JSON.parse(await fs.readFile(mappingPath, 'utf8')), mapping);
    assert.equal(await fs.readFile(video, 'utf8'), 'original video');

    const invalidChanges = [
      null, [null], [{ ...correction, atUs: -1 }], [{ ...correction, atUs: 2.5 }],
      [{ ...correction, atUs: Number.MAX_SAFE_INTEGER + 1 }], [correction, correction],
      [correction, { ...correction, atUs: 5 }], [{ ...correction, phase0: 'rear' }],
      [{ ...correction, flipHalves: 'false' }],
      Array.from({ length: 33 }, (_, atUs) => ({ ...correction, atUs }))
    ];
    for (const changes of invalidChanges) {
      await assert.rejects(library.setMapping(id, { ...base, changes }), { statusCode: 400 });
    }
    assert.deepEqual(JSON.parse(await fs.readFile(mappingPath, 'utf8')), mapping);
    assert.deepEqual(await library.setMapping(id, { ...base, changes: [] }), base);
  });
}
