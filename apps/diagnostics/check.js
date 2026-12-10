'use strict';
const assert = require('node:assert/strict');
const fs=require('fs'), os=require('os'), path=require('path');
const {choices,Session,owner,summarize}=require('./collector/files/session');
const {capture}=require('./collector/files/service');
const {cleanStatus}=require('./collector/files/observe');
const archive=require('./tests/archive'), inspector=require('./desktop/inspector');
const clipId='11111111-2222-4333-8444-555555555555';
const startUs=1200000000;
const rawStatus={heartbeatMonotonicUs:startUs,recordingEnabled:true,activeId:clipId,drive:{},metrics:{writtenVideoPackets:88},transfer:{code:'test secret'},telemetry:{location:'private'}};
function captureChecks(){
  assert.equal(cleanStatus(rawStatus,startUs).metrics.writtenVideoPackets,88);
  assert.equal(cleanStatus(rawStatus,startUs+6000001).fresh,false);
  assert.equal(cleanStatus(rawStatus,startUs-1).fresh,false);
  assert.doesNotMatch(JSON.stringify(cleanStatus(rawStatus,startUs)),/private|test secret/);
  assert.equal(cleanStatus({},startUs).fresh,false);
  assert.equal(owner('323207'),'recorder mosaic');assert.equal(owner('010300'),'parking');assert.equal(owner('ffffff'),'unavailable');assert.equal(owner(null),'unavailable');
  const s=new Session(choices[0]);s.confirm(200);assert.equal(s.phase,'baseline');s.tick(15000);s.confirm(25000);s.confirm(26000);assert.equal(s.phase,'afterParking');
  s.tick(44999);assert.equal(s.phase,'afterParking');s.tick(45000);s.confirm(60000);s.tick(80000);assert.equal(s.end,'completed');
  const timeout=new Session(choices[2]);timeout.tick(15000);assert.match(timeout.prompt(),/recording off/i);timeout.tick(240000);assert.equal(timeout.end,'timed out');
  const rows=[{ms:0,packets:10},{ms:1000,packets:12},{ms:2000,packets:1},{ms:3000,packets:4},{ms:10000,packets:20}].map(v=>({ms:v.ms,phase:'baseline',camera:null,recorder:{fresh:true,enabled:true,metrics:{packets:v.packets}}}));
  const p=summarize({samples:rows}).phases.baseline;assert.equal(p.packetDelta,5);assert.equal(p.counterResets,1);assert.equal(p.writeDelta,null);
}
async function simulate(result){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bv-capture-test-'));
  let us=startUs,closed=false,checks=0;
  const r={session:new Session(choices[0])};
  const deps={
    usb:{discover:async options=>{assert.equal(options.remount,false);return [{mount:root,free:50000000}];},verify:()=>({check:()=>{checks++; if(result==='detached' && us-startUs>=9000000) throw Error('removed');}})},
    directoryPath:(_,real)=>real,
    observation:{app:()=>({uid:12345,version:'0.2.104'}),recorderVersion:()=>'0.2.104',clockUs:()=>us,
      status:()=>cleanStatus(Object.assign({},rawStatus,{heartbeatMonotonicUs:us,metrics:{packets:(us-startUs)/1000,writtenVideoPackets:(us-startUs)/1000}}),us),
      observe:add=>({read:()=>{const t=us-startUs;const hex=t<15000000||t>=55000000?'323207':'010300';if([0,15000000,55000000].includes(t))add(hex,us);return {hex,ageMs:0};},close:()=>{closed=true;}})},
    sleep:async()=>{us+=1000000;const ms=(us-startUs)/1000;if(ms===26000 || ms===55000)r.session.confirm(ms);if(result==='early' && ms===21000)r.session.end='owner finished early';}
  };
  try{
    await capture(r,deps);assert(closed);assert(checks>3);
    const folder=path.join(root,fs.readdirSync(root)[0]);
    const log=fs.readFileSync(path.join(folder,'timeline.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(log[0].type,'session');
    if(result==='detached'){assert(!fs.existsSync(path.join(folder,'report.json')));assert(log.some(r=>r.type==='sample'));return;}
    const raw=fs.readFileSync(path.join(folder,'report.json'),'utf8'),report=JSON.parse(raw);
    assert.doesNotMatch(raw,/private|test secret/);assert.equal(log[log.length-1].type,'end');
    assert.equal(report.endReason,result==='early'?'owner finished early':'completed');
    if(result==='early') assert(!report.phases.afterParking);
    else {
      assert.equal(report.markers.length,5);assert(report.phases.afterParking.camera.parking>=15);
      assert(report.phases.afterParking.writeDelta>0);assert(report.phases.afterPanorama.camera['recorder mosaic']>=15);
      assert.match(fs.readFileSync(path.join(folder,'summary.txt'),'utf8'),/after the panoramic cycle/);
    }
  }finally{fs.rmSync(root,{recursive:true,force:true});}
}
function event(at,obj){return archive.record(2,startUs+at,Buffer.from(JSON.stringify(obj)));}
function fixture(){
  const packets=[];for(let i=0;i<35;i++)packets.push(archive.record(1,startUs+50000+i,Buffer.alloc(62000,1)));
  const ctl=(state,current,extra={})=>Object.assign({schemaVersion:1,type:'camera-control',source:'ICAM.XView3D',state,currentStateHex:current},extra);
  return Buffer.concat([archive.header(),event(0,{type:'start',id:clipId}),event(0,ctl('snapshot','323207')),...packets,
    event(18000000,ctl('yielding','010300')),event(28000000,ctl('requested','000000',{requestedStateHex:'323207',reason:'private'})),
    event(54000000,ctl('observed','010300')),event(56000000,ctl('observed','323207')),event(76000000,{type:'end'})]);
}
async function fileChecks(){
  const bytes=fixture(),r=await inspector.inspect(new Blob([bytes]));
  assert.equal(r.coverage,'complete');assert.equal(r.events.length,5);assert.equal(r.clipId,clipId);assert.equal(r.videoPackets,35);assert.doesNotMatch(JSON.stringify(r),/private/);
  const run={samples:[{ms:72000,recorder:{fresh:true,clipId}}],markers:[{phase:'afterParking',ms:26000}],startUs};
  const match=inspector.correlate(r,run);assert.equal(inspector.phaseAt(startUs+27000000,match),'afterParking');
  assert.equal(inspector.phaseAt(startUs+74000000,match),null);
  assert.equal(inspector.phaseAt(startUs,match),null);
  assert.equal(inspector.correlate(Object.assign({},r,{clipId:'another'}),run),null);
  const truncated=await inspector.inspect(new Blob([bytes.subarray(0,-1)]));assert.equal(truncated.coverage,'partial');assert.equal(truncated.events.length,5);
  const corrupt=Buffer.from(bytes);const key=corrupt.indexOf('"snapshot"');corrupt[key+3]^=1;
  const damaged=await inspector.inspect(new Blob([corrupt]));assert.equal(damaged.cameraCrcErrors,1);assert.equal(damaged.events.length,4);
  await assert.rejects(()=>inspector.inspect(new Blob([Buffer.alloc(16)])));
  const wrongHeader=Buffer.from(bytes);wrongHeader[16]=0;assert.equal((await inspector.inspect(new Blob([wrongHeader]))).coverage,'partial');
  const legacy=await inspector.inspect(new Blob([archive.header(),archive.record(1,startUs,Buffer.from([1]))]));
  assert.equal(legacy.events.length,0);assert.equal(legacy.clipId,null);
}
async function main(){
  await require('./tests/idrive')();captureChecks();await simulate('complete');await simulate('early');await simulate('detached');await fileChecks();
  console.log('Passed ID7 button routing, session flow, stale status, privacy, phase deltas, completed/early/interrupted USB capture, BVR parsing, CRC, truncation, legacy clips and run matching.');
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={fixture};
