'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {measure,DURATION_US}=require('../recorder/files/usb-speed-test');

test('speed test writes, flushes and removes only its own temporary file',async t=>{
 const mount=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-speed-')));
 t.after(()=>fs.rmSync(mount,{recursive:true,force:true}));
 fs.writeFileSync(path.join(mount,'keep'),'original');
 const guard={mount,check(){}};
 let elapsed=0,progress=[];
 const result=await measure(guard,()=>({free:128*1024*1024}),()=>elapsed+=100000,()=>{},sample=>progress.push(sample),{durationUs:500000});
 assert.equal(DURATION_US,90*1000000);
 assert.equal(result.durationUs,500000);
 assert.ok(result.testDurationUs>=500000);
 assert.equal(progress.at(-1).progress,1);
 assert.ok(progress.some(sample=>sample.progress>0&&sample.progress<1));
 assert.equal(result.result,'headroom');
 assert.equal(result.worstFlushMs,100);
 assert.deepEqual(fs.readdirSync(mount),['keep']);
 await assert.rejects(measure(guard,()=>({free:1}),()=>0,()=>{}),/128 MiB/);
 assert.deepEqual(fs.readdirSync(mount),['keep']);
});

test('a single slow write limits a fast drive and estimates time to catch up at 3 MB/s',async t=>{
 const mount=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-spike-')));
 t.after(()=>fs.rmSync(mount,{recursive:true,force:true}));
 const io=require('../recorder/files/io'),write=io.writeAll,sync=io.fsync;
 let time=0,blocks=0;
 t.mock.method(io,'writeAll',async(...a)=>{await write(...a);time+=(blocks++===0?3010000:20000);});
 t.mock.method(io,'fsync',async fd=>{await sync(fd);time+=10000;});
 const result=await measure({mount,check(){}},()=>({free:512*1048576}),()=>time,()=>{},null,{durationUs:3350000});
 assert.ok(result.mbps>10);
 assert.equal(result.worstFlushMs,10);
 assert.equal(result.result,'limited');
 assert.equal(result.worstWriteMs,3010);
 assert.equal(result.worstBlockMs,3020);
 assert.equal(result.stallCount,1);
 assert.equal(result.estimatedPeakBytes,9060000);
 assert.equal(result.estimatedRecoveryMs,60);
 assert.equal(result.backlogRemaining,false);
 assert.deepEqual(fs.readdirSync(mount),[]);
});
test('the drive test flags a backlog still pending at the end of the test',async t=>{
 const mount=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bv-slow-')));
 t.after(()=>fs.rmSync(mount,{recursive:true,force:true}));
 const io=require('../recorder/files/io'),sync=io.fsync;
 let time=0;
 t.mock.method(io,'fsync',async fd=>{await sync(fd);time+=5316000;});
 const result=await measure({mount,check(){}},()=>({free:512*1048576}),()=>time,()=>{},null,{durationUs:1000000});
 assert.equal(result.worstFlushMs,5316);
 assert.equal(result.result,'slow');
 assert.equal(result.backlogRemaining,true);
 assert.equal(result.estimatedRecoveryMs,null);
});
