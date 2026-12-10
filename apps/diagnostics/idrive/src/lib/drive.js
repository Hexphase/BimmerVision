'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const flags=fs.constants;
function candidates(table, usbDevice, hasLibrary) {
  return table.trim().split('\n').map(line=>line.split(/\s+/)).filter(cols=>{
    const device=cols[0], mount=cols[1];
    return /^\/dev\/sd[a-z]+\d*$/.test(device) && mount && mount.startsWith('/media/') &&
      cols[3].split(',').includes('rw') && usbDevice(device);
  }).map(cols=>cols[1].replace(/\\([0-7]{3})/g,(_,v)=>String.fromCharCode(parseInt(v,8))))
    .filter(hasLibrary);
}
function openDrive(){
  const matches=candidates(fs.readFileSync('/proc/mounts','utf8'),device=>{
    try{return /\/usb\d+\//.test(fs.realpathSync('/sys/class/block/'+path.basename(device)));}catch(e){return false;}
  },mount=>{try{return fs.realpathSync(mount)===mount && fs.lstatSync(path.join(mount,'BimmerVision')).isDirectory();}catch(e){return false;}});
  if(matches.length!==1)throw Error('Connect one writable USB with a BimmerVision folder');
  const mount=matches[0], fd=fs.openSync(mount,flags.O_RDONLY|flags.O_DIRECTORY|flags.O_NOFOLLOW);
  const root='/proc/self/fd/'+fd,dev=fs.fstatSync(fd).dev;
  return {root,check(){if(fs.statSync(mount).dev!==dev||fs.statSync(root).dev!==dev)throw Error('USB changed');},
    close(){fs.closeSync(fd);}};
}
function saveFile(drive,name,bytes){
  drive.check();
  const final=path.join(drive.root,name);
  const fd=fs.openSync(final,flags.O_WRONLY|flags.O_CREAT|flags.O_EXCL|flags.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);drive.check();}
  catch(e){try{fs.unlinkSync(final);}catch(ignore){}throw e;}
  finally{fs.closeSync(fd);}
}
function prefix(type,date){return 'DIAGNOSTICS-BV-'+date.toISOString().replace(/:/g,'-')+'-'+type+'-'+crypto.randomBytes(3).toString('hex');}
module.exports={openDrive,candidates,saveFile,prefix};
