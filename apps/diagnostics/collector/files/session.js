'use strict';
const choices = ['Parking view', 'Car-wash view', 'Parking with recording off'];
const prompts = {
  baseline:'Stay in Park. Leave the factory camera screen closed for 15 seconds.',
  parking:'Open the selected factory view for 10 seconds, close it, then confirm here.',
  afterParking:'Keep the camera screen closed for 20 seconds. Do not cycle panoramic yet.',
  panorama:'Optional: press panoramic on, then off. Return and confirm, or finish here.',
  afterPanorama:'Keep the camera screen closed for 20 seconds while Diagnostics samples.'
};
const nextLabels = {parking:'Confirm factory view closed',panorama:'Confirm panoramic on then off'};
class Session {
  constructor(scenario) { this.scenario = scenario; this.phase='baseline'; this.markers=[]; this.samples=[]; this.changes=[]; this.since=0; this.end=null; }
  move(phase, ms, by) { this.phase=phase; this.since=ms; this.markers.push({ms,phase,by}); }
  tick(ms) {
    if (ms >= 240000) this.end='timed out';
    else if (this.phase==='baseline' && ms>=15000) this.move('parking',ms,'timer');
    else if (this.phase==='afterParking' && ms-this.since>=20000) this.move('panorama',ms,'timer');
    else if (this.phase==='afterPanorama' && ms-this.since>=20000) this.end='completed';
  }
  confirm(ms) {
    if (this.phase==='parking') this.move('afterParking',ms,'owner confirmed factory view closed');
    else if (this.phase==='panorama') this.move('afterPanorama',ms,'owner confirmed panoramic on then off');
  }
  prompt() {
    if (this.phase==='parking' && this.scenario===choices[2]) return 'With recording off, open then close parking view. Turn recording on, return and confirm.';
    return prompts[this.phase];
  }
}
function owner(hex) {
  if (typeof hex !== 'string' || !/^[a-f0-9]{6}$/i.test(hex)) return 'unavailable';
  const app=parseInt(hex.slice(0,2),16), mode=parseInt(hex.slice(2,4),16), perspective=parseInt(hex.slice(4),16);
  if (app===255 || mode===255) return 'unavailable';
  if ([50,51,52].includes(app) && mode===50 && [7,9,10].includes(perspective)) return 'recorder mosaic';
  if (app===1) return 'parking';
  if (app===2) return 'wide';
  if (app===0) return 'idle';
  return 'other';
}
function summarize(s) {
  const phases={}; let last=null;
  for (const row of s.samples) {
    const p = phases[row.phase] || (phases[row.phase]={samples:0,camera:{},fresh:0,disabled:0,errors:0,packetDelta:null,writeDelta:null,dropDelta:null,counterResets:0});
    const kind=owner(row.camera && row.camera.hex);
    p.samples++; p.camera[kind]=(p.camera[kind]||0)+1;
    if(row.recorder.fresh) {
      p.fresh++; if(row.recorder.enabled===false) p.disabled++; if(row.recorder.error) p.errors++;
      if(last && last.phase===row.phase && last.recorder.fresh && row.ms-last.ms<=3500) {
        for(const [key,out] of [['packets','packetDelta'],['writtenVideoPackets','writeDelta'],['applicationDroppedPackets','dropDelta']]){
          const a=last.recorder.metrics[key], b=row.recorder.metrics[key];
          if(!Number.isFinite(a)||!Number.isFinite(b)) continue;
          if(b>=a) p[out]=(p[out]||0)+b-a;
          else if(key==='packets') p.counterResets++;
        }
      }
    }
    last=row;
  }
  const lines=['BimmerVision camera diagnostics 0.2.12',s.scenario+' | '+s.end];
  for(const phase of Object.keys(phases)){
    const p=phases[phase];
    lines.push(phase+' | camera samples '+JSON.stringify(p.camera)+' | video packets written +'+(p.writeDelta===null?'unknown':p.writeDelta)+' | fresh recorder status '+p.fresh+'/'+p.samples);
  }
  const closed=phases.afterParking, recovered=phases.afterPanorama;
  if(!closed || closed.samples<2) lines.push('Insufficient samples after the owner confirmed closure.');
  else {
    if(closed.camera.parking && closed.writeDelta>0) lines.push('Parking ownership and continued video writes were both observed in the closed-screen interval. Review the recorded camera events and the visible layout at those times.');
    if(closed.camera['recorder mosaic']) lines.push('The camera getter reported recorder mosaic during the closed-screen interval. Compare the recorded pixels and the playback layout label at the same time.');
    if(closed.writeDelta===0) lines.push('No increase in comparable video-write counters during the closed-screen interval. Check recording preference, USB readiness and recorder errors.');
    if(!Object.keys(closed.camera).some(k=>k!=='unavailable')) lines.push('Camera getter unavailable after closure. The clip inspector can still extract events from a saved recording.');
  }
  if(recovered && recovered.camera['recorder mosaic']) lines.push('Recorder mosaic was observed after the panoramic cycle. Use the timeline to locate its first observation and compare with the earlier interval.');
  lines.push('The getter describes reported camera state. Confirm the visible layout by reviewing the indicated clip and offset. A sent request alone does not establish a change in the image.');
  return {phases,lines};
}
module.exports = {choices, nextLabels, Session, owner, summarize};
