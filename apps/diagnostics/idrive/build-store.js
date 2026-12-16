'use strict';
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const data=fs.readFileSync(path.join(__dirname,'store-package.tgz'));
if(crypto.createHash('sha256').update(data).digest('hex')!=='0d4d838cb9a74097908580e6b14898f33549e0fd4a384034d0bf85234251efb4') throw Error('Package checksum mismatch');
fs.writeFileSync(path.join(__dirname,'store-output.tgz'),data);
