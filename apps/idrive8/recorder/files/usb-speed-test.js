'use strict';
var fs=require('fs'),path=require('path'),crypto=require('crypto'),io=require('./io');
var Profile=require('./usb-write-profile');
var MIB=1024*1024,BLOCK=4*MIB,TOTAL=16*MIB,RESERVE=64*MIB;
async function measure(guard,space,now,checkIntent){
 var root=guard.mount,free=await space(root);
 if(free.free<TOTAL+RESERVE)throw Error('Speed test needs at least 80 MiB free.');
 var file=path.join(root,'.bimmervision-speed-'+crypto.randomBytes(16).toString('hex')+'.tmp');
 var fd=null,opened=false,identity,began,total=0,profile;
 try{
  checkIntent();
  await guard.check();
  fd=await io.open(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),384);
  opened=true;await guard.check(fd);identity=await io.fstat(fd);
  began=now();profile=new Profile(began);
  while(total<TOTAL){
   checkIntent();
   var data=crypto.randomBytes(BLOCK);
   await guard.check(fd);var writeStart=now();await io.writeAll(fd,data);
   var writeUs=now()-writeStart;
   await guard.check(fd);
   var start=now();await io.fsync(fd);
   var at=now();profile.record(BLOCK,at,writeUs,at-start);
   total+=BLOCK;
   if(at-began>=15000000)break;
  }
  await guard.check(fd);
  var measuredAtUs=now(),testDurationUs=Math.max(1,at-began),rate=total/testDurationUs;
  return Object.assign({bytes:total,measuredAtUs:measuredAtUs,testDurationUs:testDurationUs,
    mbps:Math.round(rate*10)/10},profile.result(rate));
 }finally{
  if(fd!==null)try{await io.close(fd);}catch(ignore){}
  if(opened&&identity){
   await guard.check();
   var st=await io.lstat(file);
   if(st.isFile()&&st.ino===identity.ino&&st.dev===identity.dev){
    await guard.check();await io.unlink(file);
   }
  }
 }
}
module.exports={measure:measure};
