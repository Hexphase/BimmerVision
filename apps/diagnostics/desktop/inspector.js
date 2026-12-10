'use strict';
// Reads one block at a time and discards media bytes after counting records.
const CameraInspector = (() => {
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const hex = value => typeof value==='string' && /^[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
  const states = ['observed','snapshot','requested','yielding','released','unavailable'];
  const ascii = (v,i) => String.fromCharCode(v[i],v[i+1],v[i+2],v[i+3]);
  const table = Array.from({length:256},(_,n)=>{ for(let b=0;b<8;b++) n=(n>>>1)^((n&1)?0xedb88320:0); return n>>>0; });
  function crc32(bytes) { let crc=0xffffffff; for(const b of bytes) crc=table[(crc^b)&255]^(crc>>>8); return (crc^0xffffffff)>>>0; }
  function label(raw) {
    if(!raw) return 'Unavailable';
    const [app,mode,p]=raw.match(/../g).map(x=>parseInt(x,16));
    if(app===255 || mode===255) return 'Unavailable';
    if([50,51,52].includes(app) && mode===50 && [7,9,10].includes(p)) return 'Recorder mosaic';
    if(app===1) return mode===3?'Bird’s-eye parking':'Parking';
    if(app===2) return 'Wide camera';
    if(app===0) return 'Idle';
    return 'Other camera state';
  }
  async function inspect(file, progress=()=>{}) {
    const block=2*1024*1024, decoder=new TextDecoder(), report={clipId:null,startUs:null,firstUs:null,lastUs:null,
      bytes:file.size,scannedBytes:0,videoPackets:0,metadataRecords:0,cameraCrcErrors:0,invalidCameraRows:0,omittedEvents:0,
      events:[],coverage:'complete',warnings:[],visualChecks:[]};
    let position=0,carry=new Uint8Array(),header=false;
    function finish(reason){report.coverage='partial';report.warnings.push(reason);return report;}
    while(position<file.size) {
      const chunk=new Uint8Array(await file.slice(position,position+block).arrayBuffer());
      if(!chunk.length) return finish('File read ended early.');
      position+=chunk.length;
      let bytes=chunk;
      if(carry.length){bytes=new Uint8Array(carry.length+chunk.length);bytes.set(carry);bytes.set(chunk,carry.length);}
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength); let i=0;
      if(!header){
        if(bytes.length<16 || ascii(bytes,0)!=='BVR1' || view.getUint32(4,true)!==1 || view.getUint32(8,true)!==16 || view.getUint32(12,true)!==0) throw Error('Unsupported or incomplete BVR1 file header.');
        header=true;i=16;
      }
      while(i+24<=bytes.length){
        const type=bytes[i+4], size=view.getUint32(i+8,true), at=view.getUint32(i+12,true)+4294967296*view.getUint32(i+16,true);
        if(ascii(bytes,i)!=='BVRR' || bytes[i+5]!==0 || view.getUint16(i+6,true)!==24 || ![1,2].includes(type) || !size || size>(type===1?65536:262144) || !Number.isSafeInteger(at)){
          report.scannedBytes=position-bytes.length+i;return finish('Invalid record header at byte '+report.scannedBytes+'.');
        }
        if(i+24+size>bytes.length) break;
        if(report.firstUs===null || at<report.firstUs) report.firstUs=at;
        report.lastUs=report.lastUs===null?at:Math.max(at,report.lastUs);
        if(type===1) report.videoPackets++;
        else{
          report.metadataRecords++;
          if(size<=8192){
            const data=bytes.subarray(i+24,i+24+size), str=decoder.decode(data);
            if(str.includes('"camera-control"') || (report.clipId===null && str.includes('"start"'))){
              let obj;try{obj=JSON.parse(str);}catch(_){report.invalidCameraRows++;}
              if(obj && obj.type==='start' && uuid.test(obj.id||'') && crc32(data)===view.getUint32(i+20,true)){report.clipId=obj.id;report.startUs=at;}
              if(obj && obj.type==='camera-control' && obj.source==='ICAM.XView3D'){
                if(crc32(data)!==view.getUint32(i+20,true)) report.cameraCrcErrors++;
                else if(obj.schemaVersion!==1 || !states.includes(obj.state)) report.invalidCameraRows++;
                else if(report.events.length>=20000) report.omittedEvents++;
                else report.events.push({atUs:at,action:obj.state,current:hex(obj.currentStateHex),
                  requested:hex(obj.requestedStateHex),restored:hex(obj.restoredStateHex),owned:typeof obj.requestOwned==='boolean'?obj.requestOwned:null});
              }
            }
          }
        }
        i+=24+size;
      }
      report.scannedBytes=position-bytes.length+i;carry=bytes.slice(i);
      progress(Math.round(100*position/file.size));
    }
    if(!header) throw Error('The selected file is empty.');
    if(carry.length) return finish('Incomplete final record. Earlier complete records are included.');
    return report;
  }
  function correlate(clip,run) {
    if(!run || !clip.clipId) return null;
    const hits=run.samples.filter(s=>s.recorder && s.recorder.fresh===true && s.recorder.clipId===clip.clipId);
    if(!hits.length) return null;
    return {startUs:run.startUs,endUs:run.startUs+run.samples[run.samples.length-1].ms*1000,marks:run.markers.map(m=>({phase:m.phase,runMs:m.ms,clipSeconds:(run.startUs+m.ms*1000-(clip.startUs===null?clip.firstUs:clip.startUs))/1e6}))};
  }
  function phaseAt(at,match) {
    if(!match || at>match.endUs) return null;
    let name=null;
    for(const m of match.marks){if(at>=match.startUs+m.runMs*1000) name=m.phase;}
    return name;
  }
  function lastObservation(events,atUs) {
    let latest=null;
    for(const e of events) {
      if(e.atUs<=atUs && (!latest || e.atUs>=latest.atUs) && ['snapshot','observed','unavailable'].includes(e.action)) latest=e;
    }
    if(!latest) return null;
    return {event:latest.action,atUs:latest.atUs,current:latest.current,
      reported:latest.action==='unavailable'?'Unavailable':label(latest.current),ageSeconds:(atUs-latest.atUs)/1e6};
  }
  return {inspect,correlate,phaseAt,label,lastObservation};
})();
if(typeof module!=='undefined' && module.exports) module.exports=CameraInspector;
