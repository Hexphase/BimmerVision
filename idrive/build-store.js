'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

function readPackage() {
  const bytes = fs.readFileSync(path.join(__dirname, 'store-package.tgz'));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== '7adf9582fafa8af998b5cae0f2270a3e13e47ae06863434a4d74485799e9ca67') {
    throw Error('BimmerVision package checksum mismatch');
  }
  return bytes;
}

if (require.main === module) fs.writeFileSync(path.join(__dirname, 'store-output.tgz'), readPackage());
module.exports = {readPackage};
