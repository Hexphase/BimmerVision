'use strict';

const fs = require('fs'), os = require('os'), path = require('path');
const zlib = require('zlib');
const {execFileSync} = require('child_process');
const files = ['LICENSE','config','icon.png','manifest.json','npm-shrinkwrap.json','package.json','permissions.json','rhmiData','rhmiDataStartWidget','src'];
const stableTime = new Date('2026-12-06T00:00:00Z');

function copy(source, destination) {
  const stat = fs.lstatSync(source);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, {mode:0o755});
    fs.chmodSync(destination, 0o755);
    for (const entry of fs.readdirSync(source).sort()) {
      if (entry.startsWith('.')) continue;
      copy(path.join(source, entry), path.join(destination, entry));
    }
  } else if (stat.isFile()) {
    fs.copyFileSync(source, destination);
    fs.chmodSync(destination, 0o644);
  } else {
    throw Error('Unsupported app package input: ' + source);
  }
  fs.utimesSync(destination, stableTime, stableTime);
}

function readPackage() {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'bimmervision-id8-'));
  try {
    const pkg = path.join(stage, 'package');
    fs.mkdirSync(pkg, {mode:0o755});
    fs.chmodSync(pkg, 0o755);
    for (const item of files) copy(path.join(__dirname, item), path.join(pkg, item));
    fs.utimesSync(pkg, stableTime, stableTime);
    const archive = execFileSync('tar', ['--format', 'ustar', '-cf', '-', '-C', stage, 'package'], {env:{...process.env,COPYFILE_DISABLE:'1'},maxBuffer:8*1024*1024});
    return zlib.gzipSync(archive, {level:9});
  } finally {
    fs.rmSync(stage, {recursive:true,force:true});
  }
}

if (require.main === module) {
  // Store builds run on the head unit, with its Node version and tar utility.
  const pinned = fs.readFileSync(path.join(__dirname, 'store-package.tgz'));
  const expected = fs.readFileSync(path.join(__dirname, 'store-package.sha256'), 'utf8').trim();
  if (require('crypto').createHash('sha256').update(pinned).digest('hex') !== expected) {
    throw Error('Unexpected iDrive 8 Beta package checksum');
  }
  fs.writeFileSync(path.join(__dirname, 'store-output.tgz'), pinned);
}
module.exports = {readPackage};
