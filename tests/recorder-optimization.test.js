'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto');
function packet(index,len=1200){
 const p=Buffer.alloc(len,index%256);p[0]=128;p[1]=224;p.writeUInt16BE(index&65535,2);
 p.writeUInt32BE(index*3000,4);p.writeUInt32BE(123,8);p[12]=101;
 return p;
}
function envelope(p){
 const h=Buffer.alloc(8);h.write('CAMP');h.writeUInt32LE(p.length,4);
 return Buffer.concat([h,p]);
}
for(const base of ['../recorder/files/','../apps/idrive8/recorder/files/']){
 const rtp=require(base+'rtp'),archive=require(base+'archive');
 test(base+'framing after splits, corruption and source reuse preserves every byte',()=>{
  const originals=[packet(1,14),packet(2,31),packet(3,1400),packet(4,65536),packet(5,32)];
  const invalid=Buffer.from('43414d500b00000000ff44','hex');
  const stream=Buffer.concat([envelope(originals[0]),invalid,...originals.slice(1).map(envelope)]);
  for(const borrow of [false,true])for(const size of [1,7,13,57,32768,65536,131072]){
   const received=[],errors=[];
   const camp=new rtp.Camp(p=>received.push(borrow?Buffer.from(p):p),e=>errors.push(e),{borrow});
   for(let i=0;i<stream.length;i+=size){
    const b=Buffer.from(stream.subarray(i,i+size));
    camp.push(b,i);b.fill(0);
   }
   assert.deepEqual(received,originals);assert.equal(errors.length,1);assert.equal(camp.length,0);
  }
 });
 test(base+'archive fast path agrees with validated RTP headers, padding and extensions',()=>{
  const p=packet(32,88),extended=packet(83,144);
  extended[0]=0xb1;extended.writeUInt16BE(2,18);extended[143]=7;
  for(const b of [p,extended,packet(2,13)]){
   const data=archive.record(1,45000000,b),full=rtp.parsePacket(b),parsed=rtp.archivedPacket(data);
   for(const key of ['ssrc','timestamp','sequence','marker','payload'])assert.deepEqual(parsed[key],full[key]);
  }
  for(const b of [Buffer.alloc(12,128),Buffer.alloc(18),Buffer.alloc(4),Buffer.alloc(22,0x9f)]){
   assert.throws(()=>rtp.archivedPacket(archive.record(1,1,b)));
  }
 });
 test(base+'queued packets and events survive a blocked writer, rotation and caller buffer reuse',async t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bv-backlog-'));
  let now=1e6,unblock;
  const blocked=new Promise(resolve=>{unblock=resolve;});
  const rec=new (require(base+'recorder').Recorder)({root,guard:{check:()=>blocked},nowUs:()=>now,segmentUs:5000000});
  t.after(async()=>{unblock();await rec.stop('cleanup');fs.rmSync(root,{recursive:true,force:true});});
  const digest=()=>crypto.createHash('sha256'),want=digest(),got=digest();
  for(let i=0;i<5000;i++){
   const b=packet(i,128+(i%512)),e={type:'adas-value',signal:'statusPDCDistanceRear2',value:{distance:i}};
   assert.ok(rec.packet(b,now));want.update(archive.record(1,now,b));b.fill(255);
   if(i%3===0){assert.ok(rec.event(e,now));want.update(archive.record(2,now,Buffer.from(JSON.stringify(e))));}
   now+=3000;
  }
  unblock();await rec.stop('done');
  assert.equal(rec.error,null);assert.equal(rec.queuedBytes,0);assert.equal(rec.writtenVideoPackets,5000);
  const clips=fs.readdirSync(root).map(name=>({name,m:JSON.parse(fs.readFileSync(path.join(root,name,'manifest.json')))})).sort((a,b)=>a.m.sequence-b.m.sequence);
  assert.ok(clips.length>1);
  for(const c of clips){
   const buf=fs.readFileSync(path.join(root,c.name,'capture.bvr'));
   assert.equal(buf.length,c.m.bytes);
   const scan=archive.scan(buf);assert.equal(scan.error,null);
   for(const r of scan.records)if(r.type===1||JSON.parse(r.payload).type==='adas-value')got.update(archive.record(r.type,r.atUs,r.payload));
  }
  assert.equal(got.digest('hex'),want.digest('hex'));
 });
 test(base+'sensor snapshots retain property order, units, age and freshness, without aliasing',()=>{
  const tel=new (require(base+'telemetry').Telemetry)();
  tel.take({kind:'speed',name:'source'},{speed:15,speedUnit:'km/h'},10000);
  tel.take({kind:'indicator',name:'test'},{indicator:'left'},20000);
  for(const t of [1,20000,2010000,2010001,6000000]){
   const out=tel.snapshot(t);
   for(const k of ['speed','blinker']){
    const f=tel.fields[k],prior=Object.assign({},f,{ageUs:Math.max(0,t-f.atUs),sourceValid:f.valid,latched:k==='blinker',valid:f.valid&&t>=f.atUs&&(k==='blinker'||t-f.atUs<=2000000)});
    assert.equal(JSON.stringify(out[k]),JSON.stringify(prior));assert.notEqual(out[k],f);
   }
  }
  tel.stop();
 });
}

test('archive checksum matches the independent standard vector and reference implementation on unaligned slices',()=>{
 function reference(b){
  let c=0xffffffff;
  for(const v of b){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}
  return (c^0xffffffff)>>>0;
 }
 const data=Buffer.alloc(65546);
 for(let i=0;i<data.length;i++)data[i]=(i*i+i*7)>>>5;
 for(const root of ['../recorder/files/','../apps/idrive8/recorder/files/']){
  const a=require(root+'archive');
  assert.equal(a.crc32(Buffer.from('123456789')),0xcbf43926);
  for(const size of [0,1,2,3,5,7,8,9,15,16,17,31,32,33,1401,65536]){
   const p=data.slice(3,size+3);
   assert.equal(a.crc32(p),reference(p));
   if(size)assert.equal(a.record(1,1,p).readUInt32LE(20),reference(p));
  }
 }
});
test('full and metadata-only parsers agree on long, interrupted and reordered fragments',()=>{
 const {AccessUnits}=require('../recorder/files/rtp');
 function run(metadataOnly){
  const output=[];
  const parser=new AccessUnits(u=>output.push([u.idr,u.atUs,u.rtpTimestamp,u.nals[0].slice(0,32).toString('hex')]),e=>output.push([e.reason,e.atUs]),{metadataOnly});
  function push(i,ts,marker,bytes){
   parser.push({ssrc:1,sequence:i,timestamp:ts,marker,payload:Buffer.from(bytes)},i);
  }
  push(1,1,true,[103,55]);push(2,2,true,[104,20]);
  push(3,3,false,[124,133,1]);
  push(5,3,false,[124,5,3]);push(4,3,false,[124,5,...Array(55).fill(2)]);
  push(6,3,false,[124,5,7,6]);push(7,3,true,[124,69,233]);
  push(8,4,false,[124,129,...Array(64).fill(1)]);push(9,4,true,[124,1,7]);
  push(10,5,false,[124,129,...Array(64).fill(1)]);push(11,5,false,[124,33,1]);
  parser.flush();return output;
 }
 const full=run(false);assert.deepEqual(run(true),full);
 assert.equal(full[0][0],true);assert.equal(full[1][0],'incomplete-fragment');assert.equal(full[2][0],'malformed-fu');
});
