'use strict';
const issues={
 'no-input':'No complete camera frames','usb-stalled':'Video writes stalled',
 'limited-coverage':'Limited camera coverage',
 'timestamp-stalled':'Camera time stalled','possible-freeze':'Possible frozen video',
 'write-lag':'Video writes delayed','receiver-down':'Video receiver stopped',
 'missing-recovery':'Waiting for a recovery frame','camera-degraded':'Camera fault reported',
 'camera-unavailable':'Camera service unavailable','waiting-camera':'Waiting for camera',
 'clip-check':'Check the last recording'
};
const bufferWarning='Recording buffer nearly full.';
const droppedWarning='Some video was dropped.';
// The supervisor's usb-pressure signal throttles optional work well before
// the buffer is at risk. Only the live queue should trigger a buffer warning.
function bufferNearlyFull(m){
 return !!m&&!m.usbGrace&&Number.isFinite(m.queueLimit)&&m.queueLimit>0&&
  Number.isFinite(m.queuedBytes)&&m.queuedBytes>=m.queueLimit*0.75;
}
// Recorder 0.2.142 sends these advisories as text. Preserve other storage faults.
function storageWarning(d){
 const warning=d.storageWarning;
 if(warning==='Frames dropped · slow USB writes'||warning==='Frames dropped · slow USB flushes'||
    warning==='Frames dropped · recording backlog')return droppedWarning;
 if(warning&&warning!=='Recording writes are falling behind.')return warning;
 return d.activeId&&bufferNearlyFull(d.metrics)?bufferWarning:'';
}
function current(t,now,ms){return Number.isFinite(t)&&now*1000>=t&&now*1000-t<ms*1000;}
function view(d,now,raw){
 const v=d.videoHealth,h=d.supervision||{};
 if(!v)return null; // Legacy recorders expose only write timestamps.
 const offline=!current(d.heartbeatMonotonicUs,now,5001);
 const saving=!!d.activeId&&d.state==='Recording'&&!d.error&&!offline&&
  current(v.lastFrameUs,now,3000)&&current((d.metrics||{}).lastVideoWriteMonotonicUs,now,3000)&&
  h.healthy!==false&&!v.stalledTimestamp&&!(v.syncPendingMs>=3000||v.writePendingMs>=3000);
 const buffering=!!(!raw&&!offline&&d.activeId&&!d.error&&d.metrics&&d.metrics.usbGrace&&
  !d.metrics.writeErrors&&!v.stalledTimestamp&&current(v.incomingUs,now,3000)&&
  (!h.issue||['usb-stalled','usb-pressure','write-lag'].indexOf(h.issue)>=0));
 const warning=buffering?null:issues[h.issue]||null;
 const label=offline?'Recorder offline':saving?'Recording':buffering?'Buffering video':warning||
  (h.recovering?'Recovering video':h.coverage==='limited'||h.coverage==='other'?'Camera in use':'Waiting for video');
 return {saving,warning,label,buffering};
}
const sections=['Overview','Video timing','Cameras','Receiver','USB & system'];
function details(d,now,section){
 const v=d.videoHealth||{},w=d.cameraWatchdog||{},a=w.activation||{},h=d.supervision||{},
  m=d.metrics||{},t=h.timing||{},state=view(d,now,true),g=d.degradation||{},r=d.systemHealth||{};
 const n=(x,suffix)=>Number.isFinite(x)?x+(suffix||''):'–';
 const ms=x=>!Number.isFinite(x)?'–':x>=60000?Math.round(x/60000)+' min':x>=1000?(x/1000).toFixed(1)+' s':Math.round(x)+' ms';
 const age=x=>Number.isFinite(x)&&now>=x/1000?ms(now-x/1000):'–';
 const pc=m.queueLimit>0?Math.round(100*m.queuedBytes/m.queueLimit):null;
 const mode=v.missingSources?'Missing source':({mosaic:'Mosaic',limited:'Limited view',off:'Camera off',other:'Camera in use'}[h.coverage]||'View unknown');
 const fault=x=>x===1?'fault':x===0?'OK':'–';
 const status=state?(state.saving&&state.warning?state.warning:state.label):d.state||'Unavailable';
 const pair=(left,right)=>left+'   ·   '+right;
 function lines(top,middle,bottom){return {HEALTH_VIDEO:top,HEALTH_CAMERA:middle,HEALTH_USB:bottom};}
 switch(section){
  case 1:return lines(pair('Last frame '+age(v.lastFrameUs),'Keyframe '+age(v.lastIntraUs)),
   pair('Frame gaps '+n(v.gapCount),'RTP gaps '+n(m.observedSequenceGaps)),
   (t.wake?'Wake':'Startup')+' to first frame   '+ms(t.savedMs));
  case 2:return lines(pair(mode,w.hex||'–'),
   pair('ECU '+(a.phase||'unknown'),'Requests '+n(a.attempts)),
   'Top '+fault(g.top)+'   ·   Side '+fault(g.side)+'   ·   DR '+n(g.recorderRaw));
  case 3:return lines(pair('Receiver '+(h.receiverUp?'up':'idle'),'Dropped '+n(m.applicationDroppedPackets)),
   pair('Restarts '+n(h.restarts),'Exits '+n(h.exits)),
   pair('Incomplete '+n(v.incomplete),'Malformed '+n(v.malformed)));
  case 4:return lines(pair('USB queue '+n(pc,'%'),'Errors '+n(m.writeErrors)),
   pair('Write '+ms(v.writeMs),'Sync '+ms(v.syncMs)),
   pair('CPU '+n(r.cpuPercent,'%'),'Free '+n(r.availableMiB,' MiB')));
  default:return lines(status.length>22||!state?status:pair(status,mode),
   pair('In '+n(v.incomingFps,' fps'),'Saved '+n(v.savedFps,' fps')),
   pair('USB queue '+n(pc,'%'),'CPU '+n(r.cpuPercent,'%')));
 }
}
module.exports={view,details,sections,bufferNearlyFull,bufferWarning,droppedWarning,storageWarning};
