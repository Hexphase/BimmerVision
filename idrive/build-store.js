'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

function readPackage() {
  const bytes = fs.readFileSync(path.join(__dirname, 'store-package.tgz'));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== 'e7fa88da7c0193781d690f2e22a5f8014ae983550869a730bd94c2d313c4aca9') {
    throw Error('BimmerVision package checksum mismatch');
  }
  return bytes;
}

if (require.main === module) fs.writeFileSync(path.join(__dirname, 'store-output.tgz'), readPackage());
module.exports = {readPackage};
