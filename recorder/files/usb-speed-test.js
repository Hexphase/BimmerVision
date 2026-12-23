'use strict';
var fs=require('fs'),path=require('path'),crypto=require('crypto'),io=require('./io');
var MIB=1024*1024,BLOCK=4*MIB,DURATION_US=90*1000000,RING_BYTES=64*MIB,RESERVE=64*MIB;
async function measure(guard,space,now,checkIntent,onProgress,options){
 options=options||{};var durationUs=Number.isSafeInteger(options.durationUs)&&options.durationUs>0?options.durationUs:DURATION_US;
 var ringBytes=Number.isSafeInteger(options.ringBytes)&&options.ringBytes>=BLOCK?options.ringBytes:RING_BYTES;
 var root=guard.mount,free=await space(root);
 if(free.free<ringBytes+RESERVE)throw Error('Speed test needs at least '+Math.ceil((ringBytes+RESERVE)/MIB)+' MiB free.');
 var file=path.join(root,'.bimmervision-speed-'+crypto.randomBytes(16).toString('hex')+'.tmp');
 var fd=null,opened=false,identity,began,total=0,worstFlushUs=0,lastProgress=-1;
 function progress(at){
  if(typeof onProgress!=='function')return;
  var elapsed=Math.max(0,at-began),value=Math.min(1,elapsed/durationUs);
  if(value===lastProgress)return;
  lastProgress=value;onProgress({progress:value,elapsedUs:elapsed,durationUs:durationUs,bytes:total});
 }
 try{
  checkIntent();
  await guard.check();
  fd=await io.open(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),384);
  opened=true;await guard.check(fd);identity=await io.fstat(fd);
  began=now();progress(began);
  while(true){
   checkIntent();
   var data=crypto.randomBytes(BLOCK);
   await guard.check(fd);await io.writeAll(fd,data,total%ringBytes);
   await guard.check(fd);
   var start=now();await io.fsync(fd);worstFlushUs=Math.max(worstFlushUs,now()-start);
   total+=BLOCK;
   var at=now();progress(at);
   if(at-began>=durationUs)break;
  }
  await guard.check(fd);
  var measuredAtUs=now(),testDurationUs=Math.max(1,measuredAtUs-began),rate=total/testDurationUs,worstFlushMs=Math.round(worstFlushUs/1000);
  progress(measuredAtUs);
  return {bytes:total,measuredAtUs:measuredAtUs,durationUs:durationUs,testDurationUs:testDurationUs,mbps:Math.round(rate*10)/10,worstFlushMs:worstFlushMs,
    result:rate<3?'slow':rate<10||worstFlushMs>=2000?'limited':'headroom'};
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
module.exports={measure:measure,DURATION_US:DURATION_US,RING_BYTES:RING_BYTES};
