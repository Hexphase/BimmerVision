'use strict';
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const data=fs.readFileSync(path.join(__dirname,'store-package.tgz'));
if(crypto.createHash('sha256').update(data).digest('hex')!=='d5d9466ced3813e0e9daac4b008cf26f8a6020cd337519c41d9a3af3cbab6483') throw Error('Package checksum mismatch');
fs.writeFileSync(path.join(__dirname,'store-output.tgz'),data);
