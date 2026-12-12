'use strict';
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const data=fs.readFileSync(path.join(__dirname,'store-package.tgz'));
if(crypto.createHash('sha256').update(data).digest('hex')!=='2790275043e71b7814f6abbdd0fa01005b188f7f70d772fb4d9dd228f08c5a4e') throw Error('Package checksum mismatch');
fs.writeFileSync(path.join(__dirname,'store-output.tgz'),data);
