'use strict';
const cp=require('child_process');
const sources={'door':'door','hood':'hood','bonnet':'hood','trunk':'trunk','tailgate':'trunk','tilt':'tilt','interior motion':'interior motion','panic button':'panic button','power interruption':'power interruption'};
// Keep only explicit anti-theft event statements. Other head-unit alarms include
// timers, thermal warnings and diagnostic tests.
function classify(line){
 if(typeof line!=='string'||line.length>600)return null;
 const m=/^\s*(?:\[(?:DWA|anti-theft)\]\s*|(?:DWA|anti[- ]theft alarm|burglar alarm|Diebstahlwarnanlage)\s*[:=-]?\s*)(?:alarm\s+)?(triggered|activated|ausgelöst)(?:\s*(?:by\s+|(?:[,;:-]\s*)?(?:trigger|cause|reason|source)\s*[:=]\s*)([a-z ]+))?[.!]?\s*$/i.exec(line);
 if(!m||m[1].toLowerCase()==='activated'&&!m[2])return null;
 const key=(m[2]||'').trim().toLowerCase();
 return {kind:'journal reports alarm activation',reportedTrigger:Object.prototype.hasOwnProperty.call(sources,key)?sources[key]:null};
}
function scan(from,to){
 const out={coverage:'unavailable',events:[]};
 if(!Number.isFinite(from)||to<from)return out;
 const r=cp.spawnSync('/bin/journalctl',['--no-pager','-o','json','--output-fields=MESSAGE,_COMM,_SYSTEMD_UNIT','--since','@'+Math.floor(from/1000),'--until','@'+(Math.floor(to/1000)+1),'-n','512'],{encoding:'utf8',maxBuffer:2*1024*1024,timeout:1600});
 if(r.status!==0||r.stderr&&r.stderr.trim())return out;
 const lines=(r.stdout||'').trim().split('\n').filter(v=>v&&v!=='-- No entries --');
 out.coverage=lines.length>=512?'limited to latest 512 journal entries':'journal window read';out.entriesExamined=lines.length;
 for(const line of lines){
  let row;try{row=JSON.parse(line);}catch(_){out.coverage='partial journal window';continue;}
  const at=Number(row.__REALTIME_TIMESTAMP)/1000;
  if(!Number.isFinite(at)||at<=from||at>to)continue;
  const event=classify(row.MESSAGE);if(!event)continue;
  const origin=row._SYSTEMD_UNIT||row._COMM;
  out.events.push(Object.assign({at,origin:typeof origin==='string'&&/^[a-z0-9_.@-]{1,64}$/i.test(origin)?origin:null},event));
 }
 return out;
}
module.exports={scan,classify};
