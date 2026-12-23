'use strict';
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const data=fs.readFileSync(path.join(__dirname,'store-package.tgz'));
if(crypto.createHash('sha256').update(data).digest('hex')!=='486d2a87e36c13b4d9942770e599e3b5227355c58e1b5e950928e4a8c1448ba3') throw Error('Package checksum mismatch');
fs.writeFileSync(path.join(__dirname,'store-output.tgz'),data);
