'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {auditBuffer} = require('../scripts/audit-public-release');

test('the known compressed car mesh is reviewed and edits still trigger the credential audit', () => {
  const file = 'recorder/files/mobile-web/standard-fleet.js';
  const bytes = fs.readFileSync(require.resolve('../'+file));
  const encoded = /atob\('([A-Za-z0-9+/=]+)'\)/.exec(bytes.toString())[1];
  const mesh = require('node:zlib').gunzipSync(Buffer.from(encoded,'base64'));
  assert.equal(mesh.length,653908);
  assert.equal(auditBuffer('geometry.bin',mesh).filter(f=>f.severity==='blocker').length,0);
  for (const path of [file,'recorder.tgz!gzip!files/mobile-web/standard-fleet.js']) {
    const findings = auditBuffer(path,bytes);
    assert.ok(findings.some(f=>f.kind==='compressed-mesh-match' && f.severity==='review'));
    assert.ok(!findings.some(f=>f.severity==='blocker'));
    const edited = Buffer.concat([bytes,Buffer.from('\n// 1//'+'x'.repeat(32))]);
    assert.ok(auditBuffer(path,edited).some(f=>f.kind==='oauth-refresh-token' && f.severity==='blocker'));
  }
});
