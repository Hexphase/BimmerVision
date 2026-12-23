'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

function readPackage() {
  const bytes = fs.readFileSync(path.join(__dirname, 'store-package.tgz'));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== '4b46d877a6a784fda6c1df0fceca5b83a88eddc586452ef42b0175bf827fad0b') {
    throw Error('BimmerVision package checksum mismatch');
  }
  return bytes;
}

if (require.main === module) fs.writeFileSync(path.join(__dirname, 'store-output.tgz'), readPackage());
module.exports = {readPackage};
