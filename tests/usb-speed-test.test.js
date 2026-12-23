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
