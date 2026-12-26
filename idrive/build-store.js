'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

function readPackage() {
  const bytes = fs.readFileSync(path.join(__dirname, 'store-package.tgz'));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== 'f63aa690bb4840673a39b500962bc245f5b30cc3638ac1c752086ccf5ce98b73') {
    throw Error('BimmerVision package checksum mismatch');
  }
  return bytes;
}

if (require.main === module) fs.writeFileSync(path.join(__dirname, 'store-output.tgz'), readPackage());
module.exports = {readPackage};
