'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

function readPackage() {
  const bytes = fs.readFileSync(path.join(__dirname, 'store-package.tgz'));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== '2ae1e981ca067ff60fb02a3f7192ab02791f69653abfac323913e37e6b706e4a') {
    throw Error('BimmerVision package checksum mismatch');
  }
  return bytes;
}

if (require.main === module) fs.writeFileSync(path.join(__dirname, 'store-output.tgz'), readPackage());
module.exports = {readPackage};
