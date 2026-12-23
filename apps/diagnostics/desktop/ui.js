'use strict';
const clips=[], runs=[];
const byId=id=>document.getElementById(id);
function el(name,text,parent){const n=document.createElement(name);if(text!==null)n.textContent=text;if(parent)parent.append(n);return n;}
const fmt=us=>(us/1e6).toFixed(2)+' s';
const layouts=['Four-camera mosaic','Parking / 360°','Car-wash','Panoramic','Black image','Other / unclear'];
const phases=['baseline','parking','afterParking','panorama','afterPanorama'];
const phaseNames={baseline:'Baseline',parking:'Factory view test',afterParking:'After factory screen closed',panorama:'Panoramic test',afterPanorama:'After panoramic closed'};
const scenarios=['Parking view','Car-wash view','Parking with recording off'];
const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function cleanRun(data){
  if(!data || data.schema!==2 || !['0.2.0','0.2.1','0.2.2','0.2.3','0.2.4','0.2.5','0.2.6','0.2.7','0.2.8','0.2.9','0.2.10','0.2.11','0.2.12','0.2.13','0.2.15','0.2.16'].includes(data.version) || !scenarios.includes(data.scenario) || !Number.isSafeInteger(data.startUs) ||
    !Array.isArray(data.samples) || !data.samples.length || data.samples.length>1000 || !Array.isArray(data.markers) || data.markers.length>20) throw Error('Expected a parked Camera Diagnostics 0.2.x report.json.');
  const msOk=t=>Number.isFinite(t) && t>=0 && t<=600000;
  const samples=data.samples.map(s=>{
    if(!s || !s.recorder || !msOk(s.ms)||!phases.includes(s.phase)) throw Error('Invalid recorder sample in report.');
    return {ms:s.ms,phase:s.phase,recorder:{fresh:s.recorder.fresh===true,clipId:uuid.test(s.recorder.clipId||'')?s.recorder.clipId:null}};
  }).sort((a,b)=>a.ms-b.ms);
  const markers=data.markers.map(m=>{
    if(!m || !msOk(m.ms)||!phases.includes(m.phase)) throw Error('Invalid marker in report.');
    return {ms:m.ms,phase:m.phase};
  }).sort((a,b)=>a.ms-b.ms);
  return {startUs:data.startUs,scenario:data.scenario,samples,markers};
}
function table(parent,headers,rows){
  const wrap=el('div',null,parent);wrap.className='scroll';
  const t=el('table',null,wrap), h=el('tr',null,el('thead',null,t));
  headers.forEach(x=>el('th',x,h));const body=el('tbody',null,t);
  rows.forEach(values=>{const r=el('tr',null,body);values.forEach(v=>el('td',v,r));});
}
function runMatches(clip){return runs.map(r=>CameraInspector.correlate(clip,r)).filter(Boolean);}
function phaseName(at,matches){return matches.map(m=>phaseNames[CameraInspector.phaseAt(at,m)]).filter(Boolean).join(' / ')||'—';}
function visualChecks(parent,c,start){
  const box=el('details',null,parent);
  el('summary','Add a playback observation',box);
  el('p','Review this clip in your usual player. Enter the time and the layout you actually saw. Use a separate entry for each point you checked.',box);
  const controls=el('div',null,box);controls.className='inline';
  const tLabel=el('label','Seconds into clip ',controls), t=el('input',null,tLabel);
  t.type='number';t.min='0';t.step='0.1';t.style.width='100px';
  const lLabel=el('label','Image layout ',controls), select=el('select',null,lLabel);
  layouts.forEach(v=>el('option',v,select));
  const labelField=el('label','Player label (optional) ',controls), playerLabel=el('select',null,labelField);
  ['Not checked','Recorder view','Parking / bird’s-eye','Wide view','Other / unavailable'].forEach(v=>el('option',v,playerLabel));
  const add=el('button','Add observation',controls), list=el('ul',null,box),msg=el('output','',box);
  msg.setAttribute('role','status');
  function draw(){list.replaceChildren();c.visualChecks.forEach((v,i)=>{
    const observed=CameraInspector.lastObservation(c.events,start+v.seconds*1e6);
    const note=observed?'Last recorded observation: '+observed.reported+' ('+observed.ageSeconds.toFixed(1)+' s earlier).':'No earlier recorded observation.';
    const li=el('li',v.seconds.toFixed(1)+' s · image: '+v.layout+' · player label: '+v.playerLabel+'. '+note+' ',list);
    const del=el('button','Remove',li);del.onclick=()=>{c.visualChecks.splice(i,1);draw();};
  });}
  draw();
  add.onclick=()=>{
    const seconds=t.valueAsNumber;
    if(!Number.isFinite(seconds)||seconds<0||c.lastUs===null||seconds>(c.lastUs-start)/1e6){msg.textContent='Enter a time within the scanned clip.';return;}
    c.visualChecks.push({seconds,layout:select.value,playerLabel:playerLabel.value,source:'owner playback review'});t.value='';msg.textContent='Observation added.';draw();
  };
}
function exportClip(c){
  const matches=runMatches(c), start=c.startUs===null?c.firstUs:c.startUs;
  return Object.assign({},c,{parkedRuns:matches,visualChecks:c.visualChecks.map(v=>Object.assign({},v,{phase:phaseName(start+v.seconds*1e6,matches),lastObservation:CameraInspector.lastObservation(c.events,start+v.seconds*1e6)}))});
}
function render(){
  const parent=byId('results');parent.replaceChildren();byId('exportBox').hidden=!clips.length;
  for(const r of runs){
    const card=el('article',null,parent);el('h2','Parked test · '+r.scenario,card);
    const ids=[...new Set(r.samples.map(s=>s.recorder.clipId).filter(Boolean))];
    el('p',ids.length?'Clip folders from this test: '+ids.join(', '):'No active recording ID was captured. Automatic clip matching is unavailable.',card);
    if(ids.length)el('small','Matched '+ids.filter(id=>clips.some(c=>c.clipId===id)).length+' of '+ids.length+' clip folders.',card);
  }
  clips.forEach((c,index)=>{
    const card=el('article',null,parent),start=c.startUs===null?c.firstUs:c.startUs,matches=runMatches(c);
    el('h2','Clip '+(index+1),card);el('small',c.clipId||'Clip ID unavailable',card);
    el('p',c.videoPackets.toLocaleString()+' video packet records · '+c.events.length+' camera events · '+(c.lastUs===null?'No timed records':fmt(c.lastUs-start)+' scanned duration'),card);
    if(c.coverage!=='complete'||c.cameraCrcErrors||c.omittedEvents||c.invalidCameraRows) el('p',[...c.warnings,c.cameraCrcErrors+' camera CRC failures',c.invalidCameraRows+' invalid metadata rows',c.omittedEvents+' events above limit'].join(' · '),card).className='warning';
    if(!c.events.length) el('p','No usable camera-control events were found. Use the parked capture or add a playback observation below.',card);
    if(matches.length){
      for(const m of matches){
        const rows=m.marks.filter(x=>x.clipSeconds>=0 && x.clipSeconds<=(c.lastUs-start)/1e6).map(x=>[fmt(x.clipSeconds*1e6),phaseNames[x.phase]]);
        if(rows.length)table(card,['Clip time','Parked-test marker'],rows);
        for(const phase of ['afterParking','afterPanorama']){
          const mark=m.marks.find(x=>x.phase===phase);if(!mark)continue;
          const events=c.events.filter(e=>CameraInspector.phaseAt(e.atUs,m)===phase);
          if(!events.length)continue;
          const req=events.find(e=>e.action==='requested' && e.requested==='323207');
          const mosaic=events.find(e=>['observed','snapshot'].includes(e.action)&&CameraInspector.label(e.current)==='Recorder mosaic');
          el('p',phaseNames[phase]+' · '+(req?'First logged mosaic request at '+fmt(req.atUs-start):'No logged mosaic request in this clip interval')+' · '+(mosaic?'First mosaic observation at '+fmt(mosaic.atUs-start):'No mosaic observation in this clip interval')+'.',card);
        }
      }
    }else if(runs.length) el('p','No matching clip ID in the loaded parked report.',card);
    if(c.events.length){
      const details=el('details',null,card);details.open=true;el('summary','Recorded camera timeline',details);
      table(details,['Clip time','Recorder event','Reported state','Target / restore','Parked phase'],c.events.slice(0,350).map(e=>[
        fmt(e.atUs-start),e.action,e.action==='unavailable'?'Unavailable':CameraInspector.label(e.current)+(e.current?' · '+e.current:''),
        e.requested||e.restored||'—',phaseName(e.atUs,matches)]));
      if(c.events.length>350)el('small','First 350 rows shown. The evidence file includes all retained rows.',details);
    }
    visualChecks(card,c,start);
  });
}
byId('files').onchange=async ev=>{
  const input=ev.target,files=Array.from(input.files),errors=[];input.disabled=true;byId('download').disabled=true;
  for(const file of files){
    try{
      if(/\.json$/i.test(file.name)){
        if(file.size>2*1024*1024)throw Error('Parked report exceeds 2 MiB.');
        const run=cleanRun(JSON.parse(await file.text()));
        if(!runs.some(r=>r.startUs===run.startUs && JSON.stringify(r.markers)===JSON.stringify(run.markers)))runs.push(run);
      }else{
        const r=await CameraInspector.inspect(file,p=>{byId('status').textContent='Reading '+file.name+' · '+p+'%';});
        if(!r.clipId || !clips.some(c=>c.clipId===r.clipId))clips.push(r);
      }
    }catch(err){errors.push(file.name+' — '+err.message);}
  }
  render();byId('status').textContent=(errors.length?errors.join('\n')+'\n':'')+clips.length+' clip(s) loaded · '+runs.length+' parked report(s).';
  input.disabled=false;input.value='';byId('download').disabled=false;
};
byId('download').onclick=()=>{
  const bundle={schema:'bimmervision-camera-evidence/v1',clips:clips.map(exportClip)};
  const url=URL.createObjectURL(new Blob([JSON.stringify(bundle,null,2)],{type:'application/json'}));
  const a=el('a',null,document.body);a.href=url;a.download='camera-evidence.json';a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
};
