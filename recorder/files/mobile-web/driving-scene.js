import {byTime,gpsPoints,gpsAt,recordedTrace,localOffsets} from './map-tracks.mjs?v=21';
import {prepareVehicleTracks,trackOffset} from './vehicle-tracks.mjs?v=17';
import {makeNeighbourhood,tintNeighbourhood,streetPaths} from './street-scene.mjs?v=18';
import * as THREE from './vendor/three/three.module.min.js';
import {createDrivingHistory} from './driving-history.mjs?v=garage-44';
import {RoomEnvironment} from './vendor/three/RoomEnvironment.js';
import {loadStandardFleet} from './standard-fleet.js?v=garage-44';
import {createReplayTrajectory, createLaneLookAhead, sampleRecordedBoundary} from './road-estimation.js?v=garage-44';

// Keep lane topology, sample times, and all discrete states immutable. Only the
// display copy is fitted. Each row contains one new LaneBoundary observation.
// Built once per loaded recording. Each row addresses packed, vehicle-relative
// road strips. Keep their provenance and measured warning rails separate.
// Built once per loaded recording. Each row addresses packed, vehicle-relative
// road strips. Keep their provenance and measured warning rails separate.
async function compileRoad(data,report,cooperate){
// Local odometry only spans continuous recording data. Accumulating distance
// makes the last few metres of paint available throughout a long stop or seek.
const mpsPerMph=.44704;
function paintAtCar(lines,slot){
  const line=lines.find(l=>l[0]===slot);
  if(!line || ![1,2,3,5,6,7,8].includes(line[7]) || Math.abs(line[1])>2)return null;
  return {y:line[2]-line[1]*Math.tan(line[3]*Math.PI/180),style:line[7],color:line[9],id:line[8]};
}
function estimateSpeed(window){
  const first=window[0],last=window.at(-1);
  if(window.length<4 || last.t-first.t<.65)return null;
  // Fit ego travel + longitudinal gap against time. Averaging over the
  // window also accounts for changes in the recording vehicle's speed.
  let sumT=0,sumD=0,cross=0,squares=0;
  for(const p of window){
    const t=p.t-first.t,d=p.d-first.d;
    sumT+=t;sumD+=d;cross+=t*d;squares+=t*t;
  }
  const n=window.length,slope=(cross-sumT*sumD/n)/(squares-sumT*sumT/n);
  const intercept=(sumD-slope*sumT)/n;
  if(window.some(p=>Math.abs(p.d-first.d-intercept-slope*(p.t-first.t))>1.8))return null;
  return slope>=-1 && slope<90?Math.max(0,slope)/mpsPerMph:null;
}
function createDrivingHistory(frames){
  const poses=[],trail=[];
  let x=0,y=0,angle=0,s=0,run=0,window=[],lastObjectTime=null,leadKey=null,speed=null;
  for(let i=0;i<frames.length;i++){
    const f=frames[i],prev=frames[i-1],dt=prev?f.t-prev.t:0;
    if(!prev || dt>.35 || dt<=0 || !Number.isFinite(f.v) || !Number.isFinite(prev.v)){
      run++;s=0;x=0;y=0;angle=0;window=[];speed=null;lastObjectTime=null;
    }else{
      const ds=(prev.v+f.v)*.5*mpsPerMph*dt;
      const curvature=Math.tan(((prev.steering??0)+(f.steering??0))/30*Math.PI/180)/2.85;
      const turn=ds*Math.max(-.18,Math.min(.18,curvature));
      x+=ds*Math.cos(angle+turn/2);y+=ds*Math.sin(angle+turn/2);angle+=turn;s+=ds;
    }
    const lead=f.o.find(o=>o[0]===f.lead && o[1]>0 && [3,4,5,6].includes(o[3]) && (o[6]==null||o[6]>=30));
    const key=lead?lead[0]+'/'+lead[7]:null;
    if(!lead || key!==leadKey){window=[];speed=null;lastObjectTime=null;}
    leadKey=key;
    const ot=f.objectT??f.t;
    if(lead && Number.isFinite(f.v) && ot!==lastObjectTime && Math.abs(f.t-ot)<.001){
      const d=s+lead[1],last=window.at(-1);
      if(last && (ot-last.t>.35 || ot<=last.t || Math.abs(d-last.d)>2+70*(ot-last.t)))window=[];
      window.push({t:ot,d});
      while(window.length && ot-window[0].t>1.35)window.shift();
      speed=estimateSpeed(window);lastObjectTime=ot;
    }
    const pose={x,y,angle,s,run,leadSpeed:speed,end:trail.length};
    if(Number.isFinite(f.v)&&(trail.at(-1)?.run!==run || s-trail.at(-1).s>=.45)){
      trail.push({...pose,paint:[0,1].map(slot=>paintAtCar(f.b,slot))});
    }
    pose.end=trail.length;poses.push(pose);
  }
  function at(index,t,measured){
    const current=poses[index],next=poses[index+1],segments=[],traces=[[],[]];
    let pose=current;
    if(current&&next&&next.run===current.run&&Number.isFinite(t)){
      const u=Math.max(0,Math.min(1,(t-frames[index].t)/(frames[index+1].t-frames[index].t)));
      pose={...current};
      for(const key of ['s','x','y','angle'])pose[key]=current[key]+(next[key]-current[key])*u;
    }
    if(!pose)return {segments,traces,leadSpeed:null};
    const cos=Math.cos(pose.angle),sin=Math.sin(pose.angle);
    function point(row,mark){
      const dx=row.x-Math.sin(row.angle)*mark.y-pose.x;
      const dy=row.y+Math.cos(row.angle)*mark.y-pose.y;
      return {x:dx*cos+dy*sin,y:dy*cos-dx*sin};
    }
    let newer={...pose,paint:[0,1].map(slot=>paintAtCar(measured||frames[index].b,slot))};
    for(let i=pose.end-1;i>=0;i--){
      const older=trail[i];
      if(older.run!==pose.run || pose.s-older.s>12)break;
      for(let slot=0;slot<2;slot++){
        const a=older.paint[slot],b=newer.paint[slot];
        if(!a||!b||a.id!==b.id||a.style!==b.style||a.color!==b.color||Math.abs(a.y-b.y)>.32 || newer.s-older.s<.01)continue;
        const start=point(older,a),end=point(newer,b);
        if(start.x>.1 || end.x>.1)continue;
        traces[slot].push({a:start,b:end});
        const dashed=[1,3,5,7].includes(a.style),period=a.style===3?2:9;
        const on=a.style===3?.5:3.5;
        const length=newer.s-older.s;
        for(let d=0;d<length-1e-6;){
          const phase=(older.s+d)%period,painted=!dashed || phase<on-1e-6;
          const next=dashed?Math.min(length,d+Math.max(.001,(painted?on:period)-phase)):length;
          const lerp=k=>({x:start.x+(end.x-start.x)*k/length,y:start.y+(end.y-start.y)*k/length});
          if(painted)segments.push({a:lerp(d),b:lerp(next),yellow:a.color===2,double:[5,6].includes(a.style)});
          d=next;
        }
      }
      newer=older;
    }
    return {segments,traces,leadSpeed:pose.leadSpeed,distance:pose.s};
  }
  // Query by recording time, including after a backwards seek.
  function pose(index,time){
    const a=poses[index],b=poses[index+1];
    if(!a||!b||a.run!==b.run||time<=frames[index].t)return a;
    const u=Math.min(1,(time-frames[index].t)/(frames[index+1].t-frames[index].t));
    const p={run:a.run};
    for(const key of ['s','x','y','angle'])p[key]=a[key]+(b[key]-a[key])*u;
    return p;
  }
  return {at,pose};
}
/* Retrospective local road sketch. GPS supplies the driven route, not mapped lanes. */
function anchorDrivePath(distance, estimated, blendDistance = 16) {
  // The car model is centered at (0,0), with positive x pointing forward.
  const t = Math.min(1, distance / blendDistance);
  const blend = t * t * (3 - 2 * t);
  return {
    x: distance + (estimated.x - distance) * blend,
    y: estimated.y * blend
  };
}

const replayStep = .2;
const replayGap = 1.25;
const clampReplay = (value, min, max) => Math.max(min, Math.min(max, value));

function smoothReplayCurve(curve) {
  if (curve.length < 3) return curve;
  // Use equal spacing so slow turns get the same rounding as faster ones.
  let points = [curve[0]], segment = 1;
  for (let distance = 2.5; distance < curve.at(-1).s; distance += 2.5) {
    while (curve[segment].s < distance) segment++;
    const a = curve[segment-1], b = curve[segment], weight = (distance-a.s)/(b.s-a.s);
    points.push({x:a.x + (b.x-a.x)*weight,y:a.y + (b.y-a.y)*weight});
  }
  points.push(curve.at(-1));
  for (let pass = 0; pass < 2; pass++) {
    const rounded = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const a = points[i-1], b = points[i];
      for (const weight of [.25,.75]) {
        rounded.push({x:a.x + (b.x-a.x)*weight,y:a.y + (b.y-a.y)*weight});
      }
    }
    rounded.push(points.at(-1));
    points = rounded;
  }
  let distance = 0;
  return points.map((point,i) => {
    if (i) distance += Math.hypot(point.x-points[i-1].x,point.y-points[i-1].y);
    return {...point,s:distance};
  });
}

function createReplayTrajectory({gps = [], frames = [], events = []}) {
  function position(points, time) {
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (points[mid][0] <= time) lo = mid;
      else hi = mid - 1;
    }
    const a = points[lo], b = points[lo + 1];
    if (!b) return a.slice(1);
    const fraction = clampReplay((time - a[0]) / (b[0] - a[0]), 0, 1);
    return [a[1] + (b[1] - a[1]) * fraction, a[2] + (b[2] - a[2]) * fraction];
  }

  const runs = [];
  let run = [];
  for (const point of gps) {
    if (point.length < 3 || !point.slice(0,3).every(Number.isFinite)) continue;
    const previous = run.at(-1);
    if (previous) {
      const elapsed = point[0] - previous[0];
      if (elapsed <= 0) continue;
      if (elapsed > replayGap || Math.hypot(point[1] - previous[1], point[2] - previous[2]) > Math.max(12, elapsed * 65)) {
        if (run.length > 1) runs.push(run);
        run = [];
      }
    }
    run.push(point);
  }
  if (run.length > 1) runs.push(run);

  // Overlapping reports for the same maneuver should contribute one correction.
  const changes = [];
  for (const event of events.filter(event => event.kind === 'change').sort((a,b) => a.start - b.start)) {
    const previous = changes.at(-1);
    if (previous?.side === event.side && event.start <= previous.end) previous.end = Math.max(previous.end, event.end);
    else changes.push({...event});
  }

  const tracks = runs.map(rows => {
    const start = rows[0][0], end = rows.at(-1)[0], uniform = [];
    for (let time = start; time < end; time += replayStep) uniform.push([time, ...position(rows,time)]);
    uniform.push([end, ...rows.at(-1).slice(1)]);
    let points = uniform.map(([time,east,north], i) => {
      if (i < 3 || i >= uniform.length - 3) return [time,east,north];
      // Symmetric smoothing preserves the timing of turns while removing GPS steps.
      let e = 0, n = 0;
      for (let j = -3; j <= 3; j++) {
        const weight = 4 - Math.abs(j);
        e += uniform[i+j][1] * weight;
        n += uniform[i+j][2] * weight;
      }
      return [time,e/16,n/16];
    });
    const corrections = [];
    for (const change of changes) {
      if (change.start - .6 < start || change.end + .6 > end || change.end <= change.start) continue;
      const [e0,n0] = position(points,change.start - 1.6), [e1,n1] = position(points,change.start);
      const [e2,n2] = position(points,change.end), [e3,n3] = position(points,change.end + 1.6);
      const approach = Math.hypot(e1-e0,n1-n0), exit = Math.hypot(e3-e2,n3-n2);
      if (approach < 3 || exit < 3) continue;
      const east = (e1-e0)/approach + (e3-e2)/exit, north = (n1-n0)/approach + (n3-n2)/exit;
      const norm = Math.hypot(east,north);
      if (norm < 1.8) continue;
      const side = change.side === 'left' ? 1 : -1;
      const observed = side * ((n2-n1)*east - (e2-e1)*north)/norm;
      const measuredWidth = frames.find(frame => Math.abs(frame.t-change.start) < .5 && frame.w >= 2.4 && frame.w <= 4.8)?.w;
      const width = measuredWidth ?? 3.5;
      // Add only the missing lateral movement when navigation GPS hugs a road centerline.
      const missing = observed >= width * .8 ? 0 : width - Math.max(0,observed);
      if (missing > 0) corrections.push({...change,east:-north/norm*side*missing,north:east/norm*side*missing});
    }
    if (corrections.length) {
      points = points.map(([time,east,north]) => {
        for (const change of corrections) {
          const u = clampReplay((time-change.start)/(change.end-change.start),0,1);
          const easing = u**3 * (10 - 15*u + 6*u*u);
          east += change.east * easing;
          north += change.north * easing;
        }
        return [time,east,north];
      });
    }
    return {start,end,points};
  });

  function poseAt(time) {
    const track = tracks.find(({start,end}) => time >= start - .1 && time <= end);
    if (!track) return null;
    const {start,end,points} = track, origin = position(points,time);
    let east = 0, north = 0;
    for (const span of [.8,1.6,3]) {
      const before = position(points,Math.max(start,time-span));
      const after = position(points,Math.min(end,time+.16));
      east = after[0] - before[0];
      north = after[1] - before[1];
      if (Math.hypot(east,north) >= 2) break;
    }
    if (Math.hypot(east,north) < 2) {
      const ahead = position(points,Math.min(end,time+1.6));
      east = ahead[0] - origin[0];
      north = ahead[1] - origin[1];
    }
    const norm = Math.hypot(east,north);
    return {track,origin,forward:norm < 1 ? null : [east/norm,north/norm]};
  }

  function pathAt(time, secondsAhead = 9) {
    const pose = poseAt(time);
    if (!pose) return null;
    const curve = [{x:0,y:0,s:0}];
    if (!pose.forward) return curve;
    const {origin,track:{end,points},forward:[east,north]} = pose;
    const limit = Math.min(end,time+secondsAhead);
    for (let future = Math.min(limit,time+.25); future > time;) {
      const [e,n] = position(points,future);
      const de = e-origin[0], dn = n-origin[1];
      const x = de*east+dn*north, y = dn*east-de*north;
      const previous = curve.at(-1), length = Math.hypot(x-previous.x,y-previous.y);
      if (length >= .25) {
        const s = previous.s + length;
        if (s > 80) break;
        curve.push({x,y,s});
      }
      if (future >= limit) break;
      future = Math.min(limit,future+.25);
    }
    return smoothReplayCurve(curve);
  }
  return {pathAt,poseAt};
}

function laneChangeBend(change, time, width, boundary, mergeDistance, estimatedLateral) {
  const direction = change.side === 'left' ? 1 : -1;
  const destination = boundary ? boundary[2] + direction * width / 2 : direction * width;
  // The estimated path may already include part of the same maneuver.
  const missingShift = Math.max(0, Math.min(width, direction * (destination - estimatedLateral)));
  const ramp = Math.max(0, Math.min(1, (time - change.start) / .25, (change.end - time) / .5));
  return distance => {
    const t = Math.min(1, distance / mergeDistance);
    return direction * missingShift * ramp * t * t * (3 - 2 * t);
  };
}

const markingStyles = {
  1: {period: 9, painted: 3.5},
  2: {},
  3: {period: 2, painted: 0.5},
  5: {period: 9, painted: 3.5, double: true},
  6: {double: true},
  7: {period: 9, painted: 3.5},
  8: {}
};

// Integrate the camera clothoid in its own coordinates for the measured length.
// The style codes describe markings separately from curbs and other edges.
function sampleRecordedBoundary(line, distance=0) {
  const [, x, y, headingDegrees, curvature, curvatureChange, length, type] = line;
  const marking = markingStyles[type];
  const points = [{x, y, s: 0, angle: headingDegrees * Math.PI / 180}];
  const end = Math.min(110, length);
  for (let s = 0; s < end;) {
    let phase = marking?.period ? ((s+distance)%marking.period+marking.period)%marking.period : 0;
    if(marking?.period && phase>marking.period-1e-6)phase=0;
    const painted = !marking?.period || phase < marking.painted - 1e-6;
    const step = Math.min(0.75, end - s, marking?.period
      ? (painted ? marking.painted : marking.period) - phase
      : Infinity);
    if (step < 1e-9) break;
    const midpoint = s + step / 2, next = s + step;
    const direction = points[0].angle + curvature * midpoint + curvatureChange * midpoint ** 2 / 2;
    const previous = points.at(-1);
    points.push({
      x: previous.x + Math.cos(direction) * step,
      y: previous.y + Math.sin(direction) * step,
      s: next,
      angle: points[0].angle + curvature * next + curvatureChange * next ** 2 / 2,
      painted
    });
    s = next;
  }
  return {points, isEdge: !marking, offsets: marking?.double ? [-0.10, 0.10] : [0]};
}

function createLaneLookAhead(frames, trajectory) {
  const slots = new Map(), tracks = new Map(), sampled = new Map();
  let lastTime = -Infinity, sampleNumber=0;const sequences=new Map();
  for (const frame of frames) {
    const time = frame.laneT ?? (frame.laneT === undefined ? frame.t : null);
    if (!Number.isFinite(time) || time <= lastTime) continue;
    lastTime = time;sampleNumber++;
    for (const line of frame.b || []) {
      if (!Number.isInteger(line[8]) || line[8] === 255) continue;
      if (!slots.has(line[0])) slots.set(line[0],[]);
      const previous=slots.get(line[0]).at(-1);
      const contiguous=previous&&previous.sampleNumber===sampleNumber-1&&time-previous.time<=.14
        &&previous.line[8]===line[8]&&previous.line[7]===line[7]&&previous.line[9]===line[9]
        &&Math.abs(previous.line[2]-line[2])<.32&&Math.abs(previous.line[1]-line[1])<.35;
      const chain=contiguous?previous.chain:sampleNumber;
      const row = {time,line,sampleNumber,chain};sequences.set(line,chain);
      slots.get(line[0]).push(row);
      if (!tracks.has(line[8])) tracks.set(line[8], []);
      tracks.get(line[8]).push(row);
    }
  }

  function firstAfter(rows,time) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function samples(line) {
    if (!sampled.has(line)) {
      sampled.set(line,sampleRecordedBoundary(line).points);
      if (sampled.size > 24) sampled.delete(sampled.keys().next().value);
    }
    return sampled.get(line);
  }

  function project(row, target) {
    const source = trajectory.poseAt(row.time);
    if (!source?.forward || source.track !== target.track) return [];
    const [se,sn] = source.forward, [te,tn] = target.forward;
    const cos = se*te + sn*tn, sin = sn*te - se*tn;
    // Do not drag a lane across a junction or a large heading change.
    if (cos < .86) return [];
    const east = source.origin[0]-target.origin[0], north = source.origin[1]-target.origin[1];
    const dx = east*te+north*tn, dy = north*te-east*tn;
    const points = [];
    for (const p of samples(row.line)) {
      const x = dx+p.x*cos-p.y*sin, y = dy+p.x*sin+p.y*cos;
      if (points.length && x <= points.at(-1).x) break;
      points.push({x,y});
    }
    return points;
  }

  function yAt(points,x) {
    if (!points.length || x < points[0].x || x > points.at(-1).x) return null;
    const i = points.findIndex(p => p.x >= x);
    const b = points[i], a = points[i-1] ?? b;
    return a === b ? b.y : a.y+(b.y-a.y)*(x-a.x)/(b.x-a.x);
  }

  const same = (a,b) => a && b && a[8] === b[8] && a[7] === b[7];
  function pathBetween(start,end,y) {
    if (end-start < 2) return [];
    const points = [];
    for (let x = start; x < end; x += 1) points.push({x,y:y(x)});
    points.push({x:end,y:y(end)});
    return points;
  }

  function at(time, measured) {
    const pose = trajectory.poseAt(time);
    if (!pose?.forward) return [];
    const inferred = [];
    for (const [slot,rows] of slots) {
      const line = measured.find(boundary => boundary[0] === slot);
      let points = [];
      if (line) {
        // Grow the observed line through overlapping measurements in the current
        // vehicle's coordinates. At road speed the last observation may be far
        // beyond the original line, so validate each intermediate join.
        const rowsForTrack = tracks.get(line[8]);
        if (!rowsForTrack) continue;
        let tail = samples(line);
        let i = firstAfter(rowsForTrack, time);
        while (i < rowsForTrack.length) {
          const future = rowsForTrack[i];
          if (future.time > time + 5 || tail.at(-1).x >= 145) break;
          i = firstAfter(rowsForTrack, future.time + .25);
          if (sequences.get(line)!==future.chain||!same(line,future.line)||line[0]!==future.line[0]||line[9]!==future.line[9])break;
          const projected = project(future,pose);
          const end = tail.at(-1), checkX = end.x - 3;
          const join = yAt(projected,end.x), overlap = yAt(projected,checkX);
          const prior = yAt(tail,checkX);
          if (join === null || overlap === null || prior === null ||
              Math.abs(join-end.y) > 1 || Math.abs((join-overlap)-(end.y-prior)) > .5) continue;
          const shift = end.y-join;
          const extension = pathBetween(end.x, Math.min(145,projected.at(-1).x),
            x => yAt(projected,x)+shift*Math.max(0,1-(x-end.x)/10));
          if (!extension.length) continue;
          if (points.length) points.pop();
          points.push(...extension);
          tail = points.length >= 5 ? points : [...tail.slice(0,-1), ...extension];
        }
      }
      if (points.length) {
        const observation = line ?? rows[firstAfter(rows,time)].line;
        inferred.push({points, type: observation[7], color: observation[9]});
      }
    }
    return inferred;
  }
  return {at};
}

function perceptionFrameIndex(frames,t) {
  let lo=0,hi=frames.length-1,best=-1;
  while(lo<=hi){const m=(lo+hi)>>1;if(frames[m].t<=t){best=m;lo=m+1;}else hi=m-1;}
  return best;
}
function frameAt(frames,t) {
  // Binary search on relative seconds, independent of a recording's monotonic epoch.
  const f=frames[perceptionFrameIndex(frames,t)];if(!f || t-f.t>.35)return null;
  const objectsStale=t-(f.objectT??f.t)>.35,lanesStale=t-(f.laneT??f.t)>.35,leadStale=t-(f.leadT??f.t)>.35;
  return objectsStale||lanesStale||leadStale?{...f,o:objectsStale?[]:f.o,b:lanesStale?[]:f.b,w:lanesStale?null:f.w,lead:leadStale?null:f.lead}:f;
}

// Retrospective turn reconstruction needs sustained steering, a signal, low
// speed AND a matching change in GPS course. A blinker alone is not a turn.
function fitLaneRuns(samples){
 const tracks=new Map(),runs=[];
 const finite=l=>l.length>=10&&l.slice(0,10).every(Number.isFinite)&&l[6]>0&&l[8]!==255;
 const continuous=(a,b,dt)=>dt>0&&dt<=.14&&a[8]===b[8]&&a[7]===b[7]&&a[9]===b[9]&&
   Math.abs(a[1]-b[1])<.35&&Math.abs(a[2]-b[2])<.32&&a[2]*b[2]>0&&
   Math.abs(a[3]-b[3])<2.7&&Math.abs(a[4]-b[4])<.006&&Math.abs(a[5]-b[5])<.001;
 const rows=samples.map(([t,lines],i)=>lines.map((l,j)=>{
  const row={l:l.slice(),id:-1};
  if(!finite(l))return row;
  let run=tracks.get(l[0]),last=run?.at(-1);
  if(!last||last.i!==i-1||!continuous(last.l,l,t-last.t)){
   run=[];tracks.set(l[0],run);runs.push(run);
  }
  row.id=run.length?run[0].out.id:runs.length;
  run.push({i,t,l,out:row});
  return row;
 }));
 let changed=0,maxShift=0;
 for(const run of runs){
  for(let i=1;i<run.length-1;i++){
   const {t,l,out}=run[i];
   // Weighted local line fit, centered on t. This keeps constant lateral
   // motion and avoids the delay a one-sided moving average would introduce.
   let sw=0,sx=0,sxx=0;const sy=[0,0,0,0],sxy=[0,0,0,0];
   for(let j=Math.max(0,i-8);j<=Math.min(run.length-1,i+8);j++){
    const dt=run[j].t-t;
    if(Math.abs(dt)>.24)continue;
    const w=Math.exp(-.5*(dt/.104)**2)*(run[j].l[10]??1);
    sw+=w;sx+=dt*w;sxx+=dt*dt*w;
    for(let k=0;k<4;k++){const y=run[j].l[k+2]-l[k+2];sy[k]+=w*y;sxy[k]+=w*dt*y}
   }
   const det=sw*sxx-sx*sx;
   if(det<1e-8)continue;
   const d=sy.map((v,k)=>(v*sxx-sxy[k]*sx)/det);
   // Upper bound on movement of the rendered clothoid in the first 12 m,
   // then over the full visible span. Angles in the source are degrees.
   const bound=x=>Math.abs(d[0])+x*Math.abs(d[1])*Math.PI/180+x*x*Math.abs(d[2])/2+x*x*x*Math.abs(d[3])/6;
   const strength=Math.min(1,.085/(bound(12)||1e-9),.55/(bound(Math.min(l[6],110))||1e-9),Math.abs(l[2])*.4/(Math.abs(d[0])||1e-9));
   for(let k=0;k<4;k++)out.l[k+2]+=d[k]*strength;
   if(Math.abs(d[0])+Math.abs(d[1])+Math.abs(d[2])+Math.abs(d[3])>1e-9)changed++;
   maxShift=Math.max(maxShift,Math.abs(d[0])*strength);
  }
 }
 return {rows,changed,maxShift,runs:runs.length};
}
// Offline display estimates. Keep all inferred coordinates outside the frames,
// route, object tracks, lane history and alert logic. Times are in seconds.
function createBoundaryEstimates(frames,events=[]){
 const marked=new Set([1,2,3,5,6,7,8]),samples=[],index=new Int32Array(frames.length).fill(-1);
 const valid=l=>l?.length>=10&&l.slice(0,10).every(Number.isFinite)&&l[8]!==255&&l[6]>0;
 const lineOK=(l,side)=>valid(l)&&marked.has(l[7])&&Math.abs(l[1])<=6&&l[6]>=5&&
   Math.abs(l[3])<5&&Math.abs(l[4])<.008&&Math.abs(l[5])<.00032&&l[2]*(side?-1:1)>1&&Math.abs(l[2])<2.65;
 const blocked=(events||[]).filter(e=>['turn','change'].includes(e.kind));
 const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
 const allWidths=[];
 function local(l){
  const d=-l[1],theta=l[3]*Math.PI/180;
  const y=l[2]+Math.tan(theta)*d+l[4]*d*d/2+l[5]*d*d*d/6;
  return {y,h:theta+l[4]*d+l[5]*d*d/2,k:l[4]+l[5]*d,end:l[1]+l[6]};
 }
 const value=(p,x)=>p.y+x*Math.tan(p.h)+p.k*x*x/2;
 let chain=0;
 frames.forEach((f,i)=>{
  const t=f.laneT,prev=samples.at(-1);
  if(!Number.isFinite(t)||t>f.t+.001||f.t-t>.35)return;
  if(prev&&t===prev.t){index[i]=samples.length-1;return}
  const safe=Number.isFinite(f.v)&&f.v>=5&&f.v<110&&Number.isFinite(f.steering)&&Math.abs(f.steering)<12&&
    !blocked.some(e=>t>=e.start-.35&&t<=e.end+.25);
  if(!safe||!prev?.safe||t<=prev.t||t-prev.t>.19)chain++;
  const lines=[0,1].map(side=>f.b.find(l=>l[0]===side));
  const fits=lines.map((l,j)=>lineOK(l,j)?local(l):null);
  const r={t,lines,fits,safe,chain,travel:0,extras:[],width:null,frame:f};
  if(prev&&chain===prev.chain)r.travel=prev.travel+.44704*(prev.frame.v+f.v)*.5*(t-prev.t);
  if(safe&&fits.every(Boolean)){
    const [a,b]=fits,w=a.y-b.y;
    if(w>=2.85&&w<=4.22&&Math.abs(a.h-b.h)<.023&&Math.abs(a.k-b.k)<.004&&
      (!Number.isFinite(f.w)||Math.abs(f.w-w)<.38)){
      r.width=w;allWidths.push(w);
    }
  }
  index[i]=samples.length;samples.push(r);
 });
 const nominal=allWidths.length>=24?median(allWidths):null;
 const pairSpread=nominal?median(allWidths.map(v=>Math.abs(v-nominal))):null;
 function add(r,side,fit,end,source){
  if(!fit||!Number.isFinite(end)||end<2.25)return;
  const stop=Math.min(26,end),sign=side?-1:1;
  // Reject traces that cross the car, turn sharply or escape an observed edge.
  for(const x of [0,stop*.5,stop]){
    const y=sign*value(fit,x);
    if(!Number.isFinite(y)||y<.86||y>3.25||Math.abs(fit.h+x*fit.k)>.13)return;
    for(const line of r.frame.b){
     if(!valid(line)||line[0]!==side+2||x<line[1]||x>line[1]+line[6])continue;
     if(sign*value(local(line),x)<y+.14)return;
    }
  }
  r.extras.push({side,source,end:stop,y:fit.y,h:fit.h,k:fit.k});
 }
 // A short loss can be bracketed by compatible readings on the same side.
 // Fit in distance coordinates so deceleration doesn't stretch the gap.
 for(const side of [0,1]){
  let last=-1;
  for(let j=0;j<samples.length;j++){
    const b=samples[j];
    if(!b.safe||b.lines[side]&&!b.fits[side]){last=-1;continue}
    if(!b.fits[side])continue;
    const i=last;last=j;
    if(i<0||j<=i+1)continue;
    const a=samples[i],A=a.fits[side],B=b.fits[side],ds=b.travel-a.travel;
    if(a.chain!==b.chain||b.t-a.t>1.16||ds<=0||ds>18||a.lines[side][7]!==b.lines[side][7]||
      (a.lines[side][9]&&b.lines[side][9]&&a.lines[side][9]!==b.lines[side][9])||
      Math.abs(A.h-B.h)>.028||Math.abs(A.k-B.k)>.004||Math.abs(A.y-B.y)>.40||
      Math.abs(value(A,10)-value(B,10))>.56)continue;
    for(let n=i+1;n<j;n++){
      const r=samples[n],u=(r.travel-a.travel)/ds;
      const mix=k=>A[k]+(B[k]-A[k])*u;
      const fit={y:mix('y'),h:mix('h'),k:mix('k')},other=r.fits[1-side];
      if(other&&[0,10].some(x=>Math.abs(Math.abs(value(other,x)-value(fit,x))-3.54)>.73))continue;
      add(r,side,fit,Math.min(18,B.end,A.end+ds*(1-u)),'gap');
    }
  }
 }
 for(let i=0;i<samples.length;i++){
   const r=samples[i];
   if(!r.safe||r.extras.length)continue;
   for(const side of [0,1]){
    const other=r.fits[1-side],line=r.lines[side],sign=side?-1:1;
    // A road edge, unknown class, or contradictory segment is not a missing lane.
    if(!other||line&&(!r.fits[side]||line[1]<2.25))continue;
    const widths=[];
    for(let j=i-1;j>=0&&r.t-samples[j].t<=2.5&&samples[j].chain===r.chain;j--)if(samples[j].width)widths.push(samples[j].width);
    for(let j=i+1;j<samples.length&&samples[j].t-r.t<=2.5&&samples[j].chain===r.chain;j++)if(samples[j].width)widths.push(samples[j].width);
    let width,source='width';
    if(widths.length>=6){
      width=median(widths);
      if(median(widths.map(v=>Math.abs(v-width)))>.14)continue;
    }else{
      // A drive-wide width is a weak prior. Use it only with a parallel outer
      // boundary about two widths away. Never assume a default road width.
      const edge=r.frame.b.find(l=>l[0]===side+2);
      if(!nominal||pairSpread>.15||!valid(edge)||edge[1]>3||edge[6]<10||Math.abs(edge[3])>5)continue;
      const rim=local(edge),span=sign*(rim.y-other.y);
      if(Math.abs(span*.5-nominal)>.32||Math.abs(rim.h-other.h)>.036||
          Math.abs(sign*(value(rim,10)-value(other,10))-span)>.56)continue;
      width=span*.5;source='spacing';
    }
    const fit={y:other.y+sign*width,h:other.h,k:other.k};
    if(line){
      const s=line[1],error=line[2]-value(fit,s);
      if(Math.abs(error)>.23)continue;
      fit.y+=error;
    }
    add(r,side,fit,line?line[1]:Math.min(other.end,source==='spacing'?16:25),source);
   }
 }
 // Discard one-off flashes. Require at least four distinct camera times.
 for(const side of [0,1]){
  let run=[];
  const finish=()=>{
   if(run.length<4||run.at(-1).t-run[0].t<.16)for(const r of run)r.extras=r.extras.filter(e=>e.side!==side);
   run=[];
  };
  for(const r of samples){
   if(run.length&&run.at(-1).chain!==r.chain)finish();
   if(r.extras.some(e=>e.side===side))run.push(r);
   else if(run.length)finish();
  }
  if(run.length)finish();
 }
 const count=samples.filter(r=>r.extras.length).length;
 return {count,at:(i,t)=>{
   const r=samples[index[i]];
   if(!r||t<r.t-.001||t-r.t>.15)return [];
   return r.extras;
 }};
}

// Find a bend bracketed by two stable width observations in the same recording
// run. The displayed corridor is a hypothesis about the path taken, never a
// new lane sample. Do not fit through an intersection from a single road.
function createTurnSections(frames,history){
 const sections=[],painted=l=>l[0]<2&&[1,2,3,5,6,7,8].includes(l[7])&&
     l[8]!==255&&l[6]>=4&&Math.abs(l[2])<=3.4&&Math.abs(l[3])<26;
 const median=a=>a.sort((x,y)=>x-y)[a.length>>1];
 const pose=i=>history.pose(i,frames[i].t);
 function anchor(i,step){
  const widths=[],ts=new Set(),ref=pose(i);
  for(let k=i;frames[k]&&Math.abs(frames[k].t-frames[i].t)<1.65;k+=step){
   const f=frames[k];
   if(pose(k).run!==ref.run)break;
   if(!Number.isFinite(f.laneT)||ts.has(f.laneT)||Math.abs(f.t-f.laneT)>.15||!f.b.some(painted))continue;
   if(!Number.isFinite(f.w)||f.w<2.85||f.w>4.25)continue;
   ts.add(f.laneT);widths.push(f.w);
  }
  if(widths.length<5)return null;
  const w=median(widths);
  return median(widths.map(x=>Math.abs(x-w)))<=.16?w:null;
 }
 let previous=-1;
 for(let j=0;j<frames.length;j++){
   const f=frames[j];
   if(!f.b.some(painted)||!Number.isFinite(f.laneT)||Math.abs(f.t-f.laneT)>.15)continue;
   const i=previous;previous=j;
   if(i<0)continue;
   const start=frames[i].t,end=f.t,duration=end-start;
   if(duration<.56||duration>14)continue;
   const a=pose(i),b=pose(j),distance=b.s-a.s,rotation=b.angle-a.angle;
   if(a.run!==b.run||distance<4||distance>100||Math.abs(rotation)<.17||Math.abs(rotation)>2.45)continue;
   const approach=anchor(i,-1),exit=anchor(j,1);
   if(!approach||!exit||Math.abs(approach-exit)>.48)continue;
   const rows=frames.slice(i,j+1);
   if(rows.some(r=>!Number.isFinite(r.steering)||!Number.isFinite(r.v)||r.v<0||r.v>65))continue;
   let contrary=0;
   for(let k=i+1;k<=j;k++)contrary+=Math.max(0,-Math.sign(rotation)*(pose(k).angle-pose(k-1).angle));
   if(contrary>.18)continue;
   // Stop estimating at the earliest re-acquired inner boundary.
   const startOffset=Math.min(...f.b.filter(painted).map(l=>Math.max(0,l[1])));
   sections.push({start,end,approach,exit,run:a.run,from:a.s,to:b.s,stop:b.s+startOffset,turn:rotation<0?'right':'left'});
 }
 function at(i,t){
   const sec=sections.find(row=>t>=row.start-.44&&t<row.end+.88);
   if(!sec)return null;
   const now=history.pose(i,t);
   if(!now||sec.run!==now.run||t-frames[i].t>.16)return null;
   const u=Math.max(0,Math.min(1,(now.s-sec.from)/(sec.to-sec.from)));
   const width=sec.approach+(sec.exit-sec.approach)*u*u*(3-2*u);
   const phase=t=>{const k=Math.max(0,Math.min(t,1));return k*k*(3-2*k)};
   const blend=phase((t-sec.start+.44)/.84)*phase((sec.end+.88-t)/.88);
   const fade=phase((t-sec.start)/.25)*phase((sec.end-t)/.24);
   // Use the same coordinates as the retained paint. Sampling the recorded
   // poses prevents a delayed GPS heading from sending the path through the
   // outside lane of a sharp turn.
   const path=[{x:0,y:0,s:0,angle:0}],c=Math.cos(now.angle),s=Math.sin(now.angle);
   for(let k=i+1;k<frames.length;k++){
    const f=frames[k],last=f.t>=t+4;
    if(!Number.isFinite(f.steering)||!Number.isFinite(f.v)||f.v<0||pose(k).run!==now.run)break;
    const p=last?history.pose(k-1,t+4):pose(k),ds=p.s-now.s;
    if(ds>58||last&&ds-path.at(-1).s<.025)break;
    if(!last&&ds-path.at(-1).s<.33)continue;
    const dx=p.x-now.x,dy=p.y-now.y;
    path.push({x:dx*c+dy*s,y:dy*c-dx*s,s:ds,angle:p.angle-now.angle});
    if(last)break;
   }
   if(path.length<3||path.at(-1).s<3)return null;
   return {width,turn:sec.turn,blend,fade,path,stop:Math.min(32,path.at(-1).s,sec.stop-now.s),start:sec.start,end:sec.end};
 }
 return {at,sections};
}

// Apply the display offset once per observation before interpolation. Some
// tracks change the reference enum without moving the reported x,y point.
// A physically consistent change of reference is always respected.
function createTrackAnchors(frames,history){
 const refs=new WeakMap(),prior=new Map(),groups=[];
 function offset(o,r,heading){
   const dx=[0,1,2].includes(r)?-o[8]/2:[4,5,6].includes(r)?o[8]/2:0;
   const dy=[0,6,7].includes(r)?-o[9]/2:[2,3,4].includes(r)?o[9]/2:0;
   const c=Math.cos(heading),s=Math.sin(heading);
   return {x:o[1]+dx*c-dy*s,y:o[2]+dx*s+dy*c};
 }
 for(let i=0;i<frames.length;i++){
  const f=frames[i],t=f.objectT??f.t;
  for(const o of f.o){
   if(![3,4,5].includes(o[3])||!(o[8]>2&&o[8]<24&&o[9]>.6&&o[9]<4)||!(o[7]>=0&&o[7]<=7))continue;
   const key=o[0]+':'+o[3],prev=prior.get(key);
   if(prev&&t===prev.t){prev.group.samples.push(o);continue}
   const pose=history.pose(i,t),angle=o[13];
   const ref=o[7],continuous=prev&&t>prev.t&&t-prev.t<.2&&pose.run===prev.pose.run&&
      Math.hypot(o[1]-prev.o[1],o[2]-prev.o[2])<Math.max(6,68*(t-prev.t));
   let join=continuous&&ref===prev.ref;
   if(continuous&&ref!==prev.ref&&
     [angle,prev.angle,prev.o[11],prev.o[12],f.steering,f.v].every(Number.isFinite)&&Math.cos(angle-prev.angle)>.94){
    const dt=t-prev.t,da=pose.angle-prev.pose.angle;
    const dx=pose.x-prev.pose.x,dy=pose.y-prev.pose.y,c=Math.cos(prev.pose.angle),s=Math.sin(prev.pose.angle);
    const x=prev.point.x+prev.o[11]*dt-dx*c-dy*s,y=prev.point.y+prev.o[12]*dt+dx*s-dy*c;
    const px=x*Math.cos(da)+y*Math.sin(da),py=y*Math.cos(da)-x*Math.sin(da);
    const error=r=>{const p=offset(o,r,angle);return Math.hypot(p.x-px,p.y-py)};
    const changed=error(ref),same=error(prev.ref);
    if(changed>Math.max(2.1,.65*o[8])&&same<1.2&&changed-same>.5*o[8])join=true;
   }
   let group=join?prev.group:null;
   if(!group){group={samples:[],votes:new Map()};groups.push(group)}
   group.samples.push(o);group.votes.set(ref,(group.votes.get(ref)||0)+1);
   prior.set(key,{ref,t,o,group,pose,point:offset(o,ref,angle||0),angle});
  }
 }
 // Use the most frequently measured anchor within an otherwise continuous
 // group. Repeated telemetry frames only contribute one vote per object time.
 for(const group of groups){
   if(group.votes.size<2)continue;
   const ranked=[...group.votes].sort((a,b)=>b[1]-a[1]);
   const chosen=ranked[0][0];
   for(const o of group.samples)refs.set(o,chosen);
 }
 return o=>refs.get(o)??o[7];
}

// A local road patch, built from the endpoints of each gap. All lines are
// observed segments, transformed into the current car coordinates. Nothing
// connects the old road to the new one across an intersection.
function prepareLanes(frames){
 const start=performance.now(),samples=[],indices=[];
 let last=null;
 for(const frame of frames){
  const t=frame.laneT;
  if(!Number.isFinite(t)||frame.t-t>.35){indices.push(-1);last=null;continue}
  if(t!==last){samples.push([t,frame.b]);last=t}
  indices.push(samples.length-1);
 }
 const thread='worker',result=fitLaneRuns(samples);
 const {rows,changed,maxShift,runs}=result;
 const fitted=rows.map(row=>row.map(item=>item.l));
 const smooth=frames.map((f,i)=>({...f,b:indices[i]<0?f.b:fitted[indices[i]]}));
 const links=rows.map((row,i)=>row.map(p=>p.id<0?null:rows[i+1]?.find(q=>q.id===p.id)?.l));
 // Only interpolate within the same observed run, and only when both
 // observations are present. No carry-forward across absent or stale slots.
 function at(index,t,recorded){
  if(!recorded?.b.length)return recorded?.b||[];
  const i=indices[index];
  if(i<0||recorded.laneT!==samples[i][0])return recorded.b;
  const a=fitted[i],next=samples[i+1];
  if(!next||t<=recorded.laneT||t>=next[0])return a;
  const u=(t-recorded.laneT)/(next[0]-recorded.laneT);
  return a.map((l,j)=>{
   const peer=links[i][j];if(!peer)return l;
   const d=l.slice();
   for(let k=2;k<=5;k++)d[k]=l[k]+(peer[k]-l[k])*u;
   return d;
  })
 }
 return {smooth,at,stats:{thread,observations:samples.length,changed,maxShift,runs,ms:Math.round(performance.now()-start)}};
}

const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),lerp=(a,b,u)=>a+(b-a)*u;
function turnAmount(t){
 const rows=data.frames;
 let sum=0,weight=0;
 for(let j=-10;j<=10;j++){
  const at=t+j*.1,i=perceptionFrameIndex(rows,at),f=rows[i];
  if(!f||!Number.isFinite(f.steering)||!Number.isFinite(f.v)||Math.abs(at-f.t)>.25)continue;
  const intensity=clamp((Math.abs(f.steering)-13)/44,0,1)*clamp(f.v/7,0,1);
  const w=11-Math.abs(j);weight+=w;sum+=w*intensity;
 }
 const u=weight?sum/weight:0;
 return u*u*(3-2*u);
}

 const {frames}=data, lanes=prepareLanes(frames);
 const estimates=createBoundaryEstimates(frames,data.events);
 const histories=[createDrivingHistory(frames),createDrivingHistory(lanes.smooth)];
 const trajectory=createReplayTrajectory(data), previews=[createLaneLookAhead(frames,trajectory)];
 const turns=createTurnSections(lanes.smooth,histories[1]);
 const reference=createTrackAnchors(frames,histories[0]);
 const layers=Array.from({length:18},()=>({count:0}));
 const [white,yellow,edges,pastWhite,pastYellow,route,lanePreview,yellowPreview,missing]=layers;
 const retained=layers.slice(9,17),turnInk=layers[17];
 const fadeDist={value:0};
 let trailLines,historyIndex=-1,travel=0,pastSegments,smoothed,previewFrame,previewLines;
 let bend,turnEstimate,turnAlpha,held,shownEstimates,estimatesEnabled=true;
function drawPastLanes(index,t,lines) {
    if (smoothed || index !== historyIndex) {
      const past=histories[Number(smoothed)].at(index,smoothed?t:null,lines);travel=smoothed?past.distance||0:0;pastSegments=past.segments;trailLines=past.traces;
      historyIndex = index;
    }
    if(smoothed)return;
    for (const {a, b, yellow, double} of pastSegments) {
      const layer = yellow ? pastYellow : pastWhite;
      if (double) {
        for (const offset of [-.10, .10]) {
          quad(layer, {x:a.x, y:a.y+offset}, {x:b.x, y:b.y+offset}, .10);
        }
      } else quad(layer, a, b, .145);
    }
  }
  function drawLookAhead(time, frame) {
    const path = trajectory.pathAt(time, 4);fadeDist.value=path?.at(-1)?.x||0;

    for (let i = 1; i < (path?.length ?? 0); i++) {

      const side=(k,d)=>{
        const p=path[k],p0=path[Math.max(0,k-1)],p1=path[Math.min(k+1,path.length-1)];
        const ang=Math.atan2(p1.y-p0.y,p1.x-p0.x);
        return {x:p.x-d*Math.sin(ang),y:p.y+d*Math.cos(ang)};
      };
      const section=(target,lo,hi)=>stripSegment(target,side(i-1,lo),side(i-1,hi),side(i,lo),side(i,hi),.005);
      section(route,-.97,.97);
    }
    if (frame !== previewFrame) {
      previewLines = previews[Number(smoothed)].at(frame.t, frame.b);
      previewFrame = frame;
    }
    for (const {points, type, color} of previewLines) {
      for (let i = 1; i < points.length; i++) {
        const atMark=points[i-1].x+travel;
        if ([1,5,7].includes(type) && atMark%9>=3.5 || type===3&&atMark%2>=.5)continue;
        const layer = color === 2 ? yellowPreview : lanePreview;
        if (type === 5 || type === 6) {
          for (const offset of [-.10,.10]) {
            const a = points[i-1], b = points[i];
            quad(layer, {x:a.x,y:a.y+offset}, {x:b.x,y:b.y+offset}, .10);
          }
        } else quad(layer, points[i-1], points[i], .10);
      }
    }
  }

  let boundaryRows, boundarySamples;
  function drawRecordedBoundaries(lines) {
    if (smoothed || lines !== boundaryRows) {
      boundaryRows = lines;
      boundarySamples = lines.map(line => ({line, ...sampleRecordedBoundary(line,smoothed?travel+line[1]:0)}));
    }
    for (const {line, points, isEdge, offsets} of boundarySamples) {
      const layer = isEdge ? edges : line[9] === 2 ? yellow : white;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        if (!b.painted) continue;
        for (const shift of offsets) {
          const offset = p => ({x: p.x - Math.sin(p.angle) * shift, y: p.y + Math.cos(p.angle) * shift});
          quad(layer, shift ? offset(a) : a, shift ? offset(b) : b, isEdge ? .095 : .145);
        }
      }
    }
  }
  function quad(target,a,b,width,y=.02) {
    const dx=b.x-a.x,dy=b.y-a.y,n=Math.hypot(dx,dy)||1,nx=-dy/n*width/2,ny=dx/n*width/2;
    stripSegment(target,
      {x:a.x+nx,y:a.y+ny},{x:a.x-nx,y:a.y-ny},
      {x:b.x+nx,y:b.y+ny},{x:b.x-nx,y:b.y-ny},y);
  }

 // Four (x,y) corners per strip in 5 mm increments. The third coordinate
 // is constant per render layer. Transfer pages directly to the player.
 const pages=[],pageSize=1<<19;
 let page=null,used=0;
 function stripSegment(layer,a,b,c,d){
   let start=layer.count*8;
   if(!layer.buffer||start===layer.buffer.length){
     const bigger=new Int16Array(start?start*2:1024);
     if(layer.buffer)bigger.set(layer.buffer);
     layer.buffer=bigger;
   }
   for(const point of [a,b,c,d]){
     layer.buffer[start++]=Math.round(clamp(point.x,-163.83,163.83)*200);
     layer.buffer[start++]=Math.round(clamp(point.y,-163.83,163.83)*200);
   }
   layer.count++;
 }
 const offset=()=>page?(pages.length-1)*pageSize+used:0;
 function warningRail(side){
  const sampled=boundarySamples.find(s=>s.line[0]===side&&!s.isEdge);
  if(!sampled||sampled.line[8]===255)return null;
  const sign=side===0?1:-1,{points,offsets}=sampled,head=points[0];
  if(Math.abs(head.x)>.25||sign*head.y<1||sign*head.y>3.1||Math.abs(head.angle)>.36)return null;
  const rail=points.filter(pt=>pt.x<=4.8);
  if(rail.length<2)return null;
  for(const segment of trailLines[side]){
   if(Math.hypot(segment.b.x-rail[0].x,segment.b.y-rail[0].y)>.055||segment.a.x>=rail[0].x||segment.a.x< -7.5)break;
   rail.unshift(segment.a);
  }
  if(rail.length>128||rail.some(q=>sign*q.y<.98||sign*q.y>3.6||!Number.isFinite(q.x+q.y)))return null;
  return {mark:sampled.line[8],margin:.12+Math.max(...offsets.map(Math.abs)),points:rail.flatMap(p=>[p.x,p.y])};
 }
 const rows=[],tables=[],lift=[],refs=[];
 const peaks=layers.map(()=>0);
 let geometryCount=0;
 function bake(i,t){
   const f=frameAt(frames,t);
   if(!f)return -1;
   const offsets=Array(18).fill(0),counts=Array(18).fill(0);
   for(const layer of layers)layer.count=0;
   const begin=id=>offsets[id]=offset();
   // Strips for each material must be contiguous even when a double line
   // alternates with a different material. Stage one row in reusable buffers.
   const row={t,offsets,counts};
   held=[];shownEstimates=[];turnEstimate=null;turnAlpha=0;
   bend=null;
   const observed=smoothed?lanes.at(i,t,f):f.b;
   const displayed=bend&&t<bend.end?observed.filter(l=>l[7]!==0&&l[7]!==255):observed;
   drawPastLanes(i,t,displayed);
   if(smoothed){
     // A warning can only use the contemporaneous measured rails.
     // The road itself stays fixed for the entire run.
     boundarySamples=displayed.map(line=>({line,...sampleRecordedBoundary(line,travel+line[1])}));
     rows.push({t,rails:[warningRail(0),warningRail(1)]});geometryCount++;return;
   }
   drawLookAhead(t,f);
   drawRecordedBoundaries(displayed);
   for(let j=0;j<layers.length;j++){
    const layer=layers[j],n=layer.count;if(!n)continue;
    begin(j);counts[j]=n;peaks[j]=Math.max(peaks[j],n);
    for(let k=0;k<n*8;){
      if(!page||used===pageSize){page=new Int16Array(pageSize);pages.push(page);used=0}
      const size=Math.min(pageSize-used,n*8-k);
      page.set(layer.buffer.subarray(k,k+size),used);used+=size;k+=size;
    }
   }
   row.fade=fadeDist.value;row.held=held;row.estimate=shownEstimates;row.turn=turnEstimate;row.alpha=turnAlpha;
   row.rails=[warningRail(0),warningRail(1)];
   geometryCount++;
   return rows.push(row)-1;
 }
// Place the whole trip in one local, metre-based coordinate system. Use GPS
// fixes where available. A stationary gap must not join unrelated GPS runs.
// Continuous spatial reconstruction. All positions are in metres. A station
// is distance along the driven path, not elapsed time or a sensor slot.
function makeWorld(){
 const duration=data.duration||frames.at(-1)?.t||0,history=histories[1],step=.5;
 const paint=new Set([1,2,3,5,6,7,8]),limits=new Set([4,9,10,11]);
 const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
 const mix=(a,b,u)=>a+(b-a)*u;
 const runs=[],indices=[],nodes=[],paths=[],sections=turns.sections;
 const features=[],streets=[];
 const counts={crossroads:0,junctions:0,openings:0,seams:0,links:0,bridged:0,measured:0,estimates:0,observations:0};
 const rows=frames.map((f,i)=>{
   const p=history.pose(i,f.t),gps=trajectory.poseAt(f.t);
   return {i,t:f.t,s:p.s,angle:p.angle,run:p.run,ok:Number.isFinite(f.v)&&f.v>=0&&Number.isFinite(f.steering),gps:gps?.origin,track:gps?.track};
 });
 for(const r of rows){
   const last=runs.at(-1);
   if(!last||last.id!==r.run||last.ok!==r.ok)runs.push({id:r.run,ok:r.ok,rows:[],grid:[],base:r.s});
   const run=runs.at(-1);
   run.rows.push(r);r.s-=run.base;
   indices.push([runs.length-1,r.s]);
 }
 let span=0;
 for(const [id,run] of runs.entries()){
   const a=run.rows,g=run.grid;
   let length=a.at(-1).s;
   const after=a.findIndex(p=>p.t>duration);
   if(after===0)length=0;
   else if(after>0){
    const l=a[after-1],r=a[after];
    length=mix(l.s,r.s,(duration-l.t)/(r.t-l.t));
   }
   run.length=length;run.baseS=span;
   if(!run.ok||length<.25)continue;
   // Integrate speed and steering. Correct slow heading drift using GPS
   // baselines on straights. Never rotate the vehicle while it is stopped.
   const anchors=[];
   let left=0,right=0;
   for(const p of a){
     if(!p.gps||p.s<5||length-p.s<5||p.s<(anchors.at(-1)?.s??-2)+2)continue;
     while(left+1<a.length&&a[left+1].s<=p.s-5)left++;
     while(right+1<a.length&&a[right].s<p.s+5)right++;
     const u=a[left],v=a[right];if(!u.gps||!v.gps||u.track!==v.track||Math.abs(v.angle-u.angle)>.145)continue;
     const dx=v.gps[0]-u.gps[0],dy=v.gps[1]-u.gps[1],len=Math.hypot(dx,dy);
     if(len<6||len>16)continue;
     const prev=anchors.at(-1)?.k||0;
     const delta=wrap(Math.atan2(dy,dx)-p.angle-prev);
     if(anchors.length&&Math.abs(delta)>.55)continue;
     anchors.push({s:p.s,k:prev+delta});
   }
   const first=a.find(p=>p.gps);
   if(!anchors.length){
    const last=a.slice().reverse().find(p=>p.gps);
    let k=0;
    if(first&&last&&last.s-first.s>3){
      const b=a.find(p=>p.s>first.s+6&&p.gps&&p.track===first.track)||last;
      k=Math.atan2(b.gps[1]-first.gps[1],b.gps[0]-first.gps[0])-(first.angle+b.angle)/2;
    }
    anchors.push({s:0,k});
   }
   for(let j=0;j<anchors.length;j++){
    let w=0,sum=0;
    for(let m=Math.max(0,j-18);m<=Math.min(j+18,anchors.length-1);m++){
     const z=Math.exp(-.5*((anchors[m].s-anchors[j].s)/13)**2);
     sum+=anchors[m].k*z;w+=z;
    }
    anchors[j].fit=sum/w;
   }
   let ai=0,fi=0;
   const n=Math.ceil(length/step);
   for(let j=0;j<=n;j++){
     const s=Math.min(length,j*step);
     while(fi+1<a.length-1&&a[fi+1].s<=s)fi++;
     while(ai+1<anchors.length-1&&anchors[ai+1].s<s)ai++;
     const A=anchors[ai],B=anchors[ai+1]||A,U=a[fi],V=a[fi+1]||U;
     const u=clamp((s-U.s)/Math.max(.0001,V.s-U.s),0,1);
     const angle=mix(U.angle,V.angle,u)+mix(A.fit,B.fit,clamp((s-A.s)/Math.max(.0001,B.s-A.s),0,1));
     g.push({s,angle,t:mix(U.t,V.t,u)});
   }
   let x=0,y=0;
   for(let j=0;j<g.length;j++){
    const p=g[j];let w=0,ang=0;
    for(let k=Math.max(0,j-4);k<=Math.min(g.length-1,j+4);k++){
      const f=5-Math.abs(j-k);w+=f;ang+=g[k].angle*f;
    }
    p.a=ang/w;p.c=Math.cos(p.a);p.d=Math.sin(p.a);
    if(j){const q=g[j-1],theta=(p.a+q.a)/2;x+=Math.cos(theta)*(p.s-q.s);y+=Math.sin(theta)*(p.s-q.s)}
    p.x=x;p.y=y;
   }
   const origin=g[Math.min(n,Math.round((first?.s||0)/step))],dx=(first?.gps[0]||0)-origin.x,dy=(first?.gps[1]||0)-origin.y;
   for(const q of g){q.x+=dx;q.y+=dy}
   span+=length;
 }
 function pose(run,s){
   const g=run.grid,j=clamp(Math.floor(s/step),0,g.length-2),a=g[j],b=g[j+1];
   const u=clamp((s-a.s)/Math.max(.00001,b.s-a.s),0,1);
   return {x:mix(a.x,b.x,u),y:mix(a.y,b.y,u),a:mix(a.a,b.a,u)};
 }
 const nearest=(list,pivot,code)=>{
  const matching=list.filter(c=>!code||c.type===code);
  let sum=0;for(const v of matching)sum+=v.w;
  let half=sum/2;
  for(const v of matching)if((half-=v.w)<=0)return v;
  return pivot;
 };
 function resolve(candidates){
  if(!candidates?.length)return null;
  candidates.sort((a,b)=>a.y-b.y);
  const peak=nearest(candidates);
  const cluster=candidates.filter(p=>Math.abs(p.y-peak.y)<.55);
  const score=new Map();
  let y=0,sum=0,h=0;
  for(const c of cluster){
    const z=c.w/(1+((c.y-peak.y)/.22)**2);sum+=z;y+=z*c.y;h+=z*c.h;
    score.set(c.type,(score.get(c.type)||0)+z);
  }
  const type=[...score].sort((a,b)=>b[1]-a[1])[0][0];
  const ref=nearest(cluster,peak,type);
  return {y:y/sum,h:h/sum,type,color:ref.color,source:'recorded',rawId:ref.rawId,quality:ref.quality,dash:ref.dash,range:Math.min(...cluster.map(c=>c.range))};
 }
 const offset=(p,y)=>[p.x-p.d*y,p.y+p.c*y];
 function write(run,id,key,path,kind){
   if(path.length<2)return;
   const type=kind.source==='recorded'?(key<4?'paint':'edge'):kind.source;
   const pts=[],dist=[];
   for(const o of path){
     const p=run.grid[o.j];pts.push(...offset(p,o.fit));dist.push(p.s);
   }
   const start=run.grid[path[0].j].t,end=run.grid[path.at(-1).j].t;
   const lengths=path.map(row=>row.dash).filter(Number.isFinite).sort((a,b)=>a-b);
   const dash=lengths.length>=5?lengths[lengths.length>>1]:null;
   paths.push({type,pts,dist,dash,weights:path.map(o=>o.quality??1),fadeStart:!!kind.fadeStart,fadeEnd:!!path.at(-1).fadeEnd,run:id,slot:key,style:kind.style,color:kind.hue,start,end});
 }
 for(const section of sections){
   const measured=frames.filter(f=>Number.isFinite(f.laneT)&&Number.isFinite(f.w)&&f.w>=2.85&&f.w<=4.25&&Math.abs(f.t-f.laneT)<.15);
   section.before=measured.filter(f=>f.t<=section.start).at(-1)?.laneT;
   section.after=measured.find(f=>f.t>=section.end)?.laneT;
 }
 for(const [id,run] of runs.entries()){
   const g=run.grid,n=g.length;if(!n)continue;
   const votes=Array.from({length:6},()=>Array(n)),prior=[[],[]];
   const section=sections.filter(z=>z.run===run.id&&z.start>=run.rows[0].t&&z.end<=run.rows.at(-1).t);
   const realStart=history.pose(run.rows[0].i,run.rows[0].t).s;
   let last=-Infinity;
   for(const row of run.rows){
    if(row.t>duration)break;
    const f=lanes.smooth[row.i],t=f.laneT;
    if(!Number.isFinite(t)||t<=last||Math.abs(row.t-t)>.12)continue;
    last=t;
    const origin=pose(run,row.s),ca=Math.cos(origin.a),sa=Math.sin(origin.a);
    for(const l of f.b){
      if(l[8]===255||l[6]<1.2||!l.slice(0,10).every(Number.isFinite)||Math.abs(l[2])>15||Math.abs(l[3])>42)continue;
      const isPaint=paint.has(l[7]);
      if(!isPaint&&!limits.has(l[7]))continue;
      const key=isPaint?l[0]:4+(l[0]&1);
      if(key<0||key>5)continue;
      const range=isPaint?48:36;
      counts.observations++;
      // Project the entire reported curve, not just its near endpoint, into
      // the common road coordinates. Reject folded or cross-street sections.
      const points=sampleRecordedBoundary(l,0).points;
      let prev=null,search=row.s;
      for(const p of points){
       if(p.s>range)break;
       const x=origin.x+ca*p.x-sa*p.y,y=origin.y+sa*p.x+ca*p.y;
       let s=prev?search+(p.s-prev.z):row.s+p.x;
       for(let k=0;k<3;k++){
         const q=pose(run,s);s+=(x-q.x)*Math.cos(q.a)+(y-q.y)*Math.sin(q.a);
       }
       if(s>run.length+.2||s<row.s-3||s<-.2||s-row.s>56)break;
       const q=pose(run,s),dy=(y-q.y)*Math.cos(q.a)-(x-q.x)*Math.sin(q.a);
       const heading=wrap(origin.a+p.angle-q.a);
       if(Math.abs(heading)>1.17||Math.abs(dy)>19||prev&&s<prev.s-.05)break;
       if(prev&&s>prev.s+.001){
        for(let j=Math.max(0,Math.ceil(prev.s/step));j<n&&g[j].s<s;j++){
          const u=(g[j].s-prev.s)/(s-prev.s),lat=mix(prev.y,dy,u);
          const w=(l[10]??1)/(1+(p.s/6)**2);
          (votes[key][j]??=[]).push({y:lat,h:mix(prev.h,heading,u),type:l[7],color:l[9],rawId:l[8],quality:l[10],dash:l[11],w,range:p.s});
        }
       }
       prev={s,y:dy,z:p.s,h:heading};search=s;
      }
    }
    for(const e of estimates.at(row.i,t)){
      const j=Math.round(row.s/step);
      for(let k=Math.max(0,j-1);k<=Math.min(n-1,j+1);k++)prior[e.side][k]={y:e.y,source:e.source};
    }
   }
   const lines=votes.map(a=>Array.from(a,resolve));
   // Work in driven metres. Pair controls with a stop only in this pass
   // through the road. A lead vehicle, a queue or a parked start is not
   // evidence for a crossing. A sign says nothing about the other approaches.
   const places=[],stopEvents=[],signs=[],turning=[];
   const atS=s=>clamp(Math.round(s/step),0,n-1);
   function place(kind,s,from,to,label,reason,extra={}){
     const p=pose(run,s);
     const item={kind,run:id,x:p.x,y:p.y,s,from:Math.max(0,from),to:Math.min(run.length,to),
       label,reason,...extra};
     places.push(item);features.push(item);return item;
   }
   let pointer=0;
   const signRows=(data.signs||[]).flatMap(row=>(row.signs||[]).map(sign=>({t:sign.observedT??row.t,signs:[sign]}))).sort((a,b)=>a.t-b.t);
   for(const row of signRows){
     if(!Number.isFinite(row.t)||row.t<run.rows[0].t||row.t>run.rows.at(-1).t||row.t>duration)continue;
     while(pointer+1<run.rows.length&&run.rows[pointer+1].t<=row.t)pointer++;
     const a=run.rows[pointer],b=run.rows[pointer+1]||a;
     const s=mix(a.s,b.s,clamp((row.t-a.t)/Math.max(.001,b.t-a.t),0,1));
     for(const sign of row.signs||[]){
       if(!['stop','yield','crossroads','roundabout'].includes(sign.kind))continue;
       const pos=sign.position;
       if(pos&&(!Number.isFinite(pos.x)||pos.x< -2||pos.x>55||Math.abs(pos.y)>13))continue;
       signs.push({kind:sign.kind,t:row.t,s:s+(pos?.x||0),located:!!pos});
     }
   }
   for(let i=0;i<run.rows.length;){
     const a=run.rows[i];
     if(frames[a.i].v>1.1){i++;continue}
     let j=i+1;
     while(j<run.rows.length&&frames[run.rows[j].i].v<=1.1)j++;
     const b=run.rows[j-1],s=(a.s+b.s)/2;
     if(b.t-a.t>.65&&s>4&&s<run.length-5&&b.t<=duration){
       const sign=signs.filter(v=>v.t>=a.t-7&&v.t<=b.t+3.2&&v.s>=s-6&&v.s<=s+22&&
         (v.located||v.t>=a.t-2.5&&v.t<=b.t+.8)).sort((x,y)=>Math.abs(x.s-s)-Math.abs(y.s-s))[0];
       const queued=run.rows.slice(i,j).some(row=>{
         const f=frames[row.i];
         return f.o.some(o=>o[1]>0&&o[1]<13&&Math.abs(o[2])<1.55&&o[0]===f.lead);
       });
       if(sign&&!queued)stopEvents.push({s,sign,t:a.t,end:b.t});
     }
     i=j;
   }
   // A bend is a sustained change in tangent. Opposite sweeps (such as
   // changing lanes) are kept separate. Only infer a branch with positive
   // evidence of a continuing line outside a signalled turn.
   for(let j=1;j<n;){
     const change=g[j].a-g[j-1].a;
     if(Math.abs(change)<.0035){j++;continue}
     const sense=Math.sign(change),start=j-1;
     let last=j,k=j+1;
     while(k<n&&k-last<=10){
       const da=sense*(g[k].a-g[k-1].a);
       if(da<-.004)break;
       if(da>.0027)last=k;
       k++;
     }
     j=last+1;
     const angle=sense*(g[last].a-g[start].a),from=g[start].s,to=g[last].s;
     if(angle<.47||to-from<4||from<3||angle>2.85)continue;
     const side=sense<0?'right':'left',out=sense<0?0:1;
     const matching=run.rows.filter(a=>a.s>=from-18&&a.s<to&&frames[a.i].indicator===side);
     const signal=matching.length>2&&matching.at(-1).t-matching[0].t>.4;
     let branch=false;
     for(const slot of [out,out+2]){
       const line=lines[slot];let streak=0,origin=null;
       for(let m=Math.max(0,start-8);m<=last;m++){
         const b=line[m];if(!b||b.y*sense>=0){streak=0;origin=null;continue}
         if(!origin)origin=b;
         const staysStraight=Math.abs(wrap(b.h+g[m].a-g[start].a))<.25;
         if(Math.abs(b.y)-Math.abs(origin.y)>.95&&staysStraight&&-sense*b.h>.10)streak++;else streak=0;
         if(streak>=6){branch=true;break}
       }
     }
     const stop=stopEvents.find(q=>q.s>=from-16&&q.s<=Math.min(to,from+12));
     const kind=stop?'junction':branch&&signal?'split':'bend';
     const feature={from,to,side,sense,angle,kind};
     turning.push(feature);
     if(stop){stop.bend=feature;continue}
     if(kind==='split'){
       place('split',from+Math.min(14,(to-from)*.35),from-24,to,'Possible split',
         'The indicator and driven path turn away from a continuing lane marking.',{side});
     }else if(to-from>7&&from>10){
       place('bend',(from+to)/2,from-16,to,'Road bend',
         'The recorded path changes direction. A separate road is unconfirmed.',{side});
     }
   }
   for(const z of stopEvents){
     const control=z.sign.kind;
     const reason=control==='stop'?'A recorded stop and nearby stop-sign report suggest a junction. The number of approaches is unknown.':
       'A recorded stop and nearby traffic sign suggest a junction. The layout is uncertain.';
     const s=z.bend?Math.min(z.bend.to,z.s+6):clamp(z.sign.s,z.s,z.s+17);
     z.feature=place('junction',s,z.s-24,z.bend?z.bend.to:s+19,'Possible junction',reason,
       {control,signTime:z.sign.t,stopped:z.t,resumed:z.end,side:z.bend?.side||'through'});
     counts.junctions++;
   }
   const FIVE_FEET=5*.3048;
   const signArea=(a,b)=>stopEvents.some(z=>a<=z.feature.s+21&&b>=z.s-3);
   const intersectsTurn=(a,b)=>turning.some(z=>z.from<b&&z.to>a&&z.kind!=='bend');
   // Keep an uninterrupted arc clean even when the sensor identity changes.
   // Estimate a missing portion separately so Raw and estimates-off can
   // still reveal exactly which part was unsupported.
   const compatible=(a,b,edge)=>edge||a.type===b.type&&(!a.color||!b.color||a.color===b.color);
   function disconnect(line,i,j,edge){
     const a=line[i],b=line[j],ds=g[j].s-g[i].s;
     const A=offset(g[i],a.y),B=offset(g[j],b.y);
     const span=Math.hypot(B[0]-A[0],B[1]-A[1]);
     const delta=Math.abs(a.y-b.y),angle=Math.abs(wrap(g[j].a+b.h-g[i].a-a.h));
     const sameSide=a.y*b.y>0;
     const solid=edge||[2,6].includes(a.type)&&a.type===b.type;
     const seam=solid&&sameSide&&compatible(a,b,edge)&&span<=FIVE_FEET+.001&&ds<=FIVE_FEET+.001&&
       delta<=(edge?1.16:.65)&&angle<.31&&Math.abs(a.h-b.h)<.29;
     return {span,delta,angle,seam,sameSide};
   }
   function opening(key,i,j,reason){
     const a=g[i].s,b=g[j].s,s=(a+b)/2;
     counts.openings++;
     if(!places.some(p=>p.from<=s&&s<=p.to)){
       const side=key===4?'Left':'Right';
       place('opening',s,a-14,b,'Possible '+side.toLowerCase()+' opening',reason,{side:side.toLowerCase(),slot:key});
     }
   }
   const fills=[Array(n).fill(null),Array(n).fill(null)];
   for(let key=0;key<6;key++){
     const line=lines[key],isEdge=key>=4;
     // Reject isolated reports before looking for compatible endpoints.
     for(let j=0;j<n;){
       if(!line[j]){j++;continue}
       let end=j+1;
       while(end<n&&line[end]&&Math.abs(line[end].y-line[end-1].y)<.62)end++;
       if(end-j<4)line.fill(null,j,end);j=end;
     }
     let old=-1;
     for(let j=0;j<n;j++){
       if(!line[j])continue;
       if(old<0){old=j;continue}
       const i=old;old=j;
       const a=line[i],b=line[j],from=g[i].s,to=g[j].s,gap=to-from;
       if(j===i+1&&Math.abs(b.y-a.y)<.54)continue;
       const {span,delta,angle,seam,sameSide}=disconnect(line,i,j,isEdge);
       const rotation=g[j].a-g[i].a,style=compatible(a,b,isEdge);
       const inside=isEdge&&sameSide&&a.type===b.type&&gap<=38&&delta<.65&&
          a.y*rotation>0&&Math.abs(rotation)>.24&&Math.abs(rotation)<1.88&&
          Math.max(Math.abs(a.h),Math.abs(b.h))<.27&&g.slice(i+1,j+1).every((p,k)=>{
             const da=(p.a-g[i+k].a)*Math.sign(rotation);
             return da>-.008&&da*Math.max(Math.abs(a.y),Math.abs(b.y))<step*.72;
          });
       const controlled=signArea(from,to),fork=intersectsTurn(from,to);
       const sign=key%2?-1:1;
       // A flare or return may be a driveway, a side street, or a ramp.
       // Avoid drawing a curb across it. Test in road coordinates so a
       // continuous bend does not count as an edge flaring out.
       const outward=sign*a.h,back=-sign*b.h;
       const flare=outward>.065||back>.065||outward>.025&&back>.025||
                    outward>.035&&sign*(a.y-b.y)>.28||back>.035&&sign*(b.y-a.y)>.28;
       const potentialMouth=isEdge&&!inside&&!seam&&
         (controlled||fork||flare||delta>1.15||gap>2&&gap<=12&&angle>.048);
       const straight=angle<.23&&Math.abs(a.h-b.h)<.22;
       const followsBend=!fork&&Math.abs(rotation)<1.35&&Math.abs(a.h-b.h)<.115&&
         Math.max(Math.abs(a.h),Math.abs(b.h))<.14&&Math.abs(rotation)>.16;
       const clear=seam||inside||!potentialMouth&&!controlled&&!fork&&sameSide&&style&&
         (straight||followsBend)&&gap<=(isEdge?26:30)&&delta<Math.min(isEdge?.75:1.05,.27+.04*gap)&&
         (!isEdge||gap<12||delta<.42&&Math.max(Math.abs(a.h),Math.abs(b.h))<.055)&&
         !section.some(z=>from+realStart<z.to&&to+realStart>z.from);
       if(!clear){
         b.cut=true;
         if(isEdge&&potentialMouth&&span>=2&&gap<42){
           // Stop trusting a distal projection if it shoots outwards and
           // immediately snaps back to a much closer, near-field report.
           let end=i;
           if(gap<4&&delta>1.5&&sign*a.h>.07&&a.range>13&&b.range<6){
             while(end>1&&i-end<13&&line[end-1]&&!line[end].cut&&line[end].range>12&&sign*line[end].h>.07)end--;
             line.fill(null,end+1,i+1);
           }
           if(flare||controlled||fork)opening(key,end,j,'Curbs diverge here or meet a possible junction. An entry or side road could explain the gap.');
         }
         continue;
       }
       if(seam)counts.seams++;
       if(j===i+1)continue;
       counts.links++;counts.bridged+=gap-step;
       // Cubic Hermite in the road frame with a bounded endpoint slope.
       // Overshoot would produce a hook at a missing curb or a corner.
       const limit=Math.min(.2,.025+2*delta/gap),slope=h=>clamp(Math.tan(h),-limit,limit);
       for(let m=i+1;m<j;m++){
         const u=(m-i)/(j-i),v=1-u;
         const y=mix(a.y,b.y,u*u*(3-2*u))+gap*u*v*(v*slope(a.h)-u*slope(b.h));
         line[m]={y,type:a.type,color:a.color,source:seam?'seam':'bridge',h:mix(a.h,b.h,u),range:0};
       }
     }
   }
   // Predict a missing inner marking only beside supporting observations.
   // The outside road remains independent when the driver turns away.
   for(let j=0;j<n;j++){
    const q=g[j],s=q.s+realStart;
    const turn=section.find(z=>s>=z.from&&s<=z.stop);
    if(turn){
      const u=clamp((s-turn.from)/(turn.to-turn.from),0,1),width=mix(turn.approach,turn.exit,u*u*(3-2*u));
      for(let k=0;k<2;k++){
        const y=width*(k?-1:1)/2;
        if(lines[k][j]&&Math.abs(lines[k][j].y-y)<.45)continue;
        fills[k][j]={y,type:1,color:1,source:'turn',h:0};
      }
      continue;
    }
    for(let side=0;side<2;side++){
      const e=prior[side][j];if(!e||lines[side][j])continue;
      if(!lines[1-side][j]&&!lines[4+side][j]||signArea(q.s,q.s))continue;
      fills[side][j]={y:e.y,type:1,color:1,source:'estimate',method:e.source,h:0};
    }
   }
   // Close short gaps between supported sections of the same guide or
   // its matching painted endpoint. Never join across a measured fork.
   for(let side=0;side<2;side++){
     const f=fills[side],measured=lines[side];
     let prev=-1;
     for(let j=0;j<n;j++){
       const b=f[j]||measured[j];if(!b)continue;
       const gap=prev<0?Infinity:g[j].s-g[prev].s;
       if(gap>step&&gap<=13&&(f[j]||f[prev])&&!signArea(g[prev].s,g[j].s)){
         const a=f[prev]||measured[prev],turn=b.source==='turn'||a.source==='turn';
         const smooth=Math.abs(b.y-a.y)<(turn?Math.min(1.1,.12*gap):.4);
         const safe=side?-1:1;
         if(smooth&&Math.min(a.y*safe,b.y*safe)>(turn?.75:.85)&&Math.abs(a.h-b.h)<.23&&
            Math.abs(g[prev].a-g[j].a)<.28&&
            (turn||g.slice(prev+1,j).every((_,k)=>lines[1-side][prev+1+k]||lines[4+side][prev+1+k]))){
           for(let m=prev+1;m<j;m++){
             const u=(m-prev)/(j-prev);
             f[m]={y:mix(safe*Math.max(turn?1:.85,safe*a.y),safe*Math.max(turn?1:.85,safe*b.y),u*u*(3-2*u)),source:'estimate',method:'gap',h:0,type:1,color:1};
           }
           counts.links++;counts.bridged+=gap-step;
         }
       }
       prev=j;
     }
   }
   for(const z of section){
     const start=Math.ceil((z.from-realStart)/step);
     const outer=z.turn==='right'?0:1,inside=1-outer;
     if(!fills[outer][start]||!lines[outer][start])continue;
     for(let j=start-1;j>=0&&start-j<=12;j--){
       const old=lines[outer][j],v=z.approach*(outer?-1:1)/2;
       if(!old||!fills[inside][j]||fills[outer][j]||Math.abs(old.y-v)<.4||old.y*v<=0)break;
       fills[outer][j]={y:v,type:1,color:1,source:'estimate',method:'gap',h:0};
     }
   }
   const status=Array.from({length:n},()=>[]);
   for(const [key,line] of [...lines,...fills].entries()){
    // Use one symmetric distance window per continuous stroke. A cut at
    // a mouth, a different lane, or a sensor interruption stops the fit.
    // Distant projections receive less weight than near observations.
    const edge=key===4||key===5;
    let first=0;
    while(first<n){
      if(!line[first]){first++;continue}
      let end=first+1;
      while(end<n&&line[end]&&!line[end].cut&&
        (key<6||Math.abs(line[end].y-line[end-1].y)<.54))end++;
      for(let j=first;j<end;j++){
        const b=line[j],colors=new Map(),types=new Map();
        let acc=0,w=0;
        const rotation=Math.abs(g[Math.max(first,j-10)].a-g[Math.min(end-1,j+10)].a);
        // Blend the length of the fitting window continuously. Switching
        // filters at a hard threshold can itself kink a curb.
        const u=clamp((rotation-.04)/.16,0,1);
        const sigma=key>=6?1.1:edge?mix(3.65,2.18,u*u*(3-2*u)):1.82;
        const radius=edge?24:12;
        for(let m=Math.max(first,j-radius);m<Math.min(end,j+radius+1);m++){
          const z=line[m],d=(m-j)*step;
          const reliability=1/(1+((z.range||0)/16)**2);
          const vote=Math.exp(-.5*(d/3.2)**2)*Math.max(.38,reliability);
          types.set(z.type,(types.get(z.type)||0)+vote);
          if(z.color)colors.set(z.color,(colors.get(z.color)||0)+vote);
          const weight=Math.exp(-.5*(d/sigma)**2)*Math.max(.25,reliability);
          acc+=z.y*weight;w+=weight;
        }
        b.fit=acc/w;b.j=j;
        b.style=edge?b.type:[...types].sort((a,b)=>b[1]-a[1])[0][0];
        b.hue=edge?0:([...colors].sort((a,b)=>b[1]-a[1])[0]?.[0]||0);
      }
      // Suppress isolated changes in colour or style. Never change a
      // sustained transition between dashed and solid paint.
      if(key<4)for(const prop of ['hue','style']){
        for(let i=first;i<end;){
          let k=i+1;while(k<end&&line[k][prop]===line[i][prop])k++;
          if(k-i<(prop==='hue'?10:6)){
            const a=i>first?line[i-1][prop]:null,b=k<end?line[k][prop]:null;
            if((a===b||a===null||b===null)&&(a??b)!=null){
              for(let m=i;m<k;m++)line[m][prop]=a??b;
            }
          }
          i=k;
        }
      }
      line[first].fadeStart=true;
      line[end-1].fadeEnd=true;
      let path=[],owner=null;
      for(let j=first;j<end;j++){
        const b=line[j];
        if(b.source==='recorded')counts.measured+=step;
        else{counts.estimates+=step;status[j].push({side:key&1,source:b.method||b.source,y:b.fit,slot:key})}
        if(j===first)continue;
        const a=line[j-1];
        // Both ends of every synthesized span belong to the inferred
        // layer. Suppressing estimates must not leave an extra half metre.
        const kind=b.source!=='recorded'?b:a;
        if(!owner||owner.source!==kind.source||!edge&&(owner.style!==kind.style||owner.hue!==kind.hue)){
          if(owner)write(run,id,key,path,owner);
          path=[a];owner=kind;
        }
        path.push(b);
      }
      if(owner)write(run,id,key,path,owner);
      first=end;
    }
   }
   // Fit a two-way, unmarked through road only when the approach and
   // departure agree. Do not infer intersecting arms from a stop alone.
   const typical=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
   const runStreets=[];
   for(const z of stopEvents){
     if(z.bend||z.sign.kind!=='stop'||!z.sign.located)continue;
     const anchor=z.sign.s;
     if(anchor<30||anchor+42>run.length)continue;
     const i0=atS(anchor-41),i1=atS(anchor-18),i2=atS(anchor+31),i3=atS(anchor+56);
     const axis=pose(run,anchor+6);
     if(g.slice(i0,i3+1).some(p=>Math.abs(p.a-axis.a)>.16))continue;
     // Both verges must have a real interruption or a large lateral reset
     // in the same neighbourhood. Long projections are poor evidence of
     // continuous curbs when nearby observations disagree with them.
     function mouth(key){
       const line=lines[key],cuts=[];
       for(let j=atS(anchor-4);j<=atS(anchor+23);j++){
         if(!line[j-1])continue;
         if(!line[j]||line[j].cut||Math.abs(line[j].y-line[j-1].y)>1.25)cuts.push(g[j].s);
       }
       return cuts;
     }
     const leftBreaks=mouth(4),rightBreaks=mouth(5);
     if(!leftBreaks.some(l=>rightBreaks.some(r=>Math.abs(l-r)<11)))continue;
     function margins(first,last){
       const values=[[],[]];
       for(let j=first;j<=last;j++){
         for(let k=0;k<2;k++){
           const line=lines[k+4][j];
           if(line?.source==='recorded'&&Math.abs(line.h)<.15)values[k].push((k?-1:1)*line.fit);
         }
       }
       if(values.some(list=>list.length<12))return null;
       const widths=values.map(typical),w=widths[0]+widths[1];
       if(w<5.3||w>10.6||Math.min(...widths)<1.3||Math.max(...widths)>8.2)return null;
       if(values.some((list,k)=>typical(list.map(x=>Math.abs(x-widths[k])))>.52))return null;
       return widths;
     }
     const entry=margins(i0,i1),exit=margins(i2,i3);
     if(!entry||!exit||entry.some((v,k)=>Math.abs(exit[k]-v)>1.6))continue;
     const laneSamples=new Set(),paired=new Set();
     for(const row of run.rows){
       if(row.s<g[i0].s||row.s>g[i3].s)continue;
       const f=frames[row.i];if(!Number.isFinite(f.laneT))continue;
       laneSamples.add(f.laneT);
       if(f.w>=2.6&&f.w<=4.7)paired.add(f.laneT);
     }
     if(laneSamples.size<8||paired.size>=Math.max(3,laneSamples.size*.08))continue;
     // Require the one-sided stripe to track a verge, with no consistent
     // centre marking. Retain genuine marked approaches in the original fit.
     const stripeSamples=[],styles=new Set();
     let centre=0,pairedPaint=0;
     for(let j=i0;j<=i3;j++){
       if(lines[0][j]&&lines[1][j])pairedPaint++;
       for(let k=0;k<4;k++){
         const l=lines[k][j];if(!l)continue;
         const side=k&1,e=lines[4+side][j],gap=e?Math.abs(e.fit-l.fit):Infinity;
         if(l.hue===2||gap>1.3&&e)centre++;
         if(gap<1.3){styles.add(l.type);stripeSamples.push(gap)}
       }
     }
     if(centre>6||pairedPaint>4||stripeSamples.length&&
        (typical(stripeSamples)>.98||styles.size<2&&stripeSamples.length>14))continue;
     const width=clamp((entry[0]+entry[1]+exit[0]+exit[1])/2,6.3,9.2);
     const near=anchor+clamp(width*.27,1.8,2.5),far=near+width;
     const radius=clamp(.46*width,2.8,4.2);
     const centreS=(near+far)/2,root=pose(run,centreS);
     const c=Math.cos(root.a),d=Math.sin(root.a);
     const point=(s,y)=>[root.x+(s-centreS)*c-y*d,root.y+(s-centreS)*d+y*c];
     const smooth=u=>{u=clamp(u,0,1);return u*u*(3-2*u)};
     // Trace back through a contiguous one-sided curb signature. Stop
     // before a bend, a known centre line, or loss of the measured road.
     let low=i0;
     for(let j=i0-1;j>0&&g[j].s>anchor-108;j--){
       const l=lines[4][j],r=lines[5][j],a=lines[0][j],b=lines[1][j];
       if(!l||!r||Math.abs(g[j].a-root.a)>.135||Math.abs(l.fit-entry[0])>1.2||
          Math.abs(-r.fit-entry[1])>1.2||a&&b||a&&(a.hue===2||Math.abs(a.fit-l.fit)>1.3)||
          b&&(b.hue===2||Math.abs(b.fit-r.fit)>1.3))break;
       low=j;
     }
     const high=i3,lo=g[low].s,hi=g[high].s;
     if(runStreets.some(r=>r.hi>lo)||hi-lo<50)continue;
     const arms=[];
     // Each continuous curve runs from the main road around a tangent
     // quarter circle, then along one edge of the transverse street.
     for(const side of [1,-1])for(const direction of [1,-1]){
       const k=side===1?0:1,approach=direction===1;
       const start=approach?lo:hi,lip=approach?near:far,join=lip-radius*direction;
       const w=side*(approach?entry:exit)[k],path=[];
       // Join a reliable section to the mouth with matched tangents.
       // Re-sampling the missing curb per point would leave a step when
       // the next near-field report becomes available.
       const runUp=Math.abs(start-join);
       const splice=g[atS(join-direction*Math.min(runUp,approach?37:35))].s;
       const anchorIndex=atS(splice);
       const sample=j=>{
         const q=g[j],y=lines[4+k][j]?.fit??w;
         return [q.x-y*q.d,q.y+y*q.c,q.s];
       };
       for(let j=atS(start);j!==anchorIndex;j+=direction)path.push(sample(j));
       const A=sample(anchorIndex),B=point(join,w),D=join-splice;
       const tangent=sample(clamp(anchorIndex-4*direction,0,n-1));
       const yaw=Math.atan2(A[1]-tangent[1],A[0]-tangent[0]);
       const nt=Math.max(2,Math.ceil(Math.abs(D)/step));
       for(let j=0;j<=nt;j++){
         const t=j/nt,v=1-t;
         const cubic=(a,b,m,n)=>mix(a,b,smooth(t))+t*v*(v*m-t*n);
         path.push([cubic(A[0],B[0],Math.abs(D)*Math.cos(yaw),D*c),
                    cubic(A[1],B[1],Math.abs(D)*Math.sin(yaw),D*d),mix(splice,join,t)]);
       }
       for(let i=1;i<=32;i++){
         const t=Math.PI*.5*i/32,s=join+direction*radius*Math.sin(t);
         path.push([...point(s,w+side*radius*(1-Math.cos(t))),s]);
       }
       const corner=path.length-1;
       for(let j=1;j<=24;j++)path.push([...point(lip,w+side*(radius+j)),lip]);
       arms.push({side,direction,corner,path});
     }
     for(const group of [features,places])for(let index=group.length-1;index>=0;index--){
       const p=group[index];
       if(p.kind==='opening'&&p.run===id&&p.s>=lo&&p.s<=hi)group.splice(index,1);
     }
     const road={id,lo,hi,near,far,radius,width,entry,exit,arms};
     runStreets.push(road);streets.push(road);
     Object.assign(z.feature,{x:root.x,y:root.y,s:centreS,from:Math.max(lo,z.s-35),to:far+14,
       layout:'crossroad',label:'Estimated crossroad',
       reason:'Both road edges break near the stop sign. The crossing angle and curb shapes are estimates.'});
     for(let j=low;j<=high;j++)status[j]=[];
     counts.crossroads++;
   }

   run.context=Array(n).fill(null);
   for(const p of places.slice().sort((a,b)=>Number(a.kind==='junction')-Number(b.kind==='junction'))){
     for(let j=atS(p.from);j<=atS(p.to);j++)run.context[j]=p;
   }
   run.streets=runStreets;
   run.status=status;
   let upcoming=Infinity;
   run.nextTurn=status.map(()=>null);
   for(let j=n-1;j>=0;j--){
    if(status[j].some(v=>v.source==='turn'))upcoming=g[j].s;
    if(upcoming-g[j].s<=50)run.nextTurn[j]=upcoming;
   }
 }
 const routes=runs.map(run=>({s:run.grid.map(p=>p.s),x:run.grid.map(p=>p.x),y:run.grid.map(p=>p.y),a:run.grid.map(p=>p.a)}));
 let lastRun=-1;
 for(const [i,f] of frames.entries()){
    const [id,s]=indices[i],run=runs[id],t=f.t;
    if(t<0||t>duration||!run.grid.length)continue;
    const q=pose(run,s),j=clamp(Math.round(s/step),0,run.grid.length-1),extras=run.status[j];
    const mark=f.b.some(b=>b[8]!==255&&paint.has(b[7])),edge=f.b.some(b=>b[8]!==255&&limits.has(b[7]));
    const turn=extras.some(e=>e.source==='turn');
    const street=run.streets?.find(r=>s>=r.lo&&s<=r.hi);
    const state=street?(s>street.near-street.radius&&s<street.far+street.radius?2:4):turn?3:extras.length?2:mark?1:edge?4:0;
    const node={t,x:q.x,y:q.y,angle:q.a,s:run.baseS+s,localS:s,run:id,frame:i,state,split:id!==lastRun,
     count:f.o.filter(o=>o[1]<=150&&(o[6]==null||o[6]>=30)).length};
    if(f.w>=2.85&&f.w<=4.25&&Math.abs(f.t-f.laneT)<.35)node.laneWidth=f.w;
    if(turn)node.width=2*Math.abs(extras.find(e=>e.source==='turn').y);
    nodes.push(node);lastRun=id;
 }
 // Keep the observation-only version available with estimates disabled.
 for(const street of streets){
   const replacement=[];
   for(const p of paths){
     if(p.run!==street.id||p.dist.at(-1)<=street.lo||p.dist[0]>=street.hi){replacement.push(p);continue}
     const a=p.dist.findIndex(s=>s>=street.lo),b=p.dist.findLastIndex(s=>s<=street.hi);
     const section=(i,j,originalOnly)=>{
       if(j<=i)return;
       replacement.push({...p,originalOnly,dist:p.dist.slice(i,j+1),weights:p.weights?.slice(i,j+1),pts:p.pts.slice(2*i,2*j+2),
         fadeStart:!i&&p.fadeStart,fadeEnd:j===p.dist.length-1&&p.fadeEnd});
     };
     section(0,a,false);section(a,b,true);section(b,p.dist.length-1,false);
   }
   paths.length=0;for(const p of replacement)paths.push(p);
 }
 const status=runs.map(r=>r.status||[]);
 return {indices,routes,status,context:runs.map(r=>r.context||[]),nextTurn:runs.map(r=>r.nextTurn||[]),step,counts,overview:{nodes,paths,streets,features,sections,duration,span}};
}

 let lastYield=performance.now();
 report(.03);
 const world=makeWorld(),overview=world.overview;
 report(.49);
 for(let mode=0;mode<2;mode++){
   smoothed=!!mode;historyIndex=-1;previewFrame=null;boundaryRows=null;
   const table=[];tables.push(table);
   for(let i=0;i<frames.length;i++){
     const f=frames[i],next=frames[i+1];
     if(mode===0){lift.push(turnAmount(f.t));refs.push(f.o.map(reference))}
     const dt=next?next.t-f.t:0;
     const count=1;
     const first=rows.length;
     for(let k=0;k<count;k++)bake(i,f.t+dt*k/count);
     table.push([first,count]);
     if(i%128===0)report(.49+.5*(mode+i/frames.length)/2);
     if(cooperate&&i%10===0&&performance.now()-lastYield>14){await new Promise(r=>setTimeout(r,0));lastYield=performance.now()}
   }
 }
 if(page)pages[pages.length-1]=page.slice(0,used);
 return {pages,rows,tables,peaks,pageSize,lift,refs,overview,world,stats:{...lanes.stats,estimated:estimates.count,
   roadFrames:frames.length,geometryCount,world:world.counts,bytes:offset()*2,sections:turns.sections.length}};
}

// Cache by recording identity. The interactive player and export renderer
// can share the same immutable data without retaining a closed recording.

// Projection uses the measurement time. Recognition badges and Raw keep
// their own event clock. Cache one world point for each physical sign on
// each approach. Sign visibility never depends on playback or seek order.
function prepareStopAnchors(data,world){
  const frames=data.frames,observations=[],reports=new Set(),byRun=world.routes.map(()=>[]);
  const mix=(a,b,u)=>a+(b-a)*u;
  function origin(t){
    let lo=0,hi=frames.length;
    while(lo<hi){const m=(lo+hi)>>1;if(frames[m].t<=t)lo=m+1;else hi=m}
    const i=lo-1,p=world.indices[i],next=world.indices[i+1];
    if(!p||t-frames[i].t>.35)return;
    const [id,s0]=p,r=world.routes[id];
    if(!r||r.s.length<2)return;
    const dt=next?frames[i+1].t-frames[i].t:0;
    if(t>frames[i].t+.00001&&next&&(next[0]!==id||dt<=0||dt>.35))return;
    const s=next&&dt>0&&next[0]===id?mix(s0,next[1],(t-frames[i].t)/dt):s0;
    if(s<0||s>r.s.at(-1)+.001)return;
    const j=Math.min(Math.floor(s/world.step),r.s.length-2);
    const u=(s-r.s[j])/(r.s[j+1]-r.s[j]),at=a=>mix(a[j],a[j+1],u);
    return {id,s,x:at(r.x),y:at(r.y),heading:at(r.a)};
  }
  for(const row of data.signs||[]){
    for(const [index,sign] of (row.signs||[]).entries()){
      const p=sign.position;
      if(sign.kind!=='stop'||!p||!Number.isFinite(row.t)||!Number.isFinite(p.x)||!Number.isFinite(p.y)||
        p.x< -5||p.x>150||Math.abs(p.y)>13)continue;
      const observedAt=sign.observedT??row.observedT??row.t;
      if(!Number.isFinite(observedAt))continue;
      const q=origin(observedAt);if(!q)continue;
      const c=Math.cos(q.heading),d=Math.sin(q.heading);
      reports.add(Math.round(row.t*1e6)+':'+index);
      observations.push({plates:sign.plates,observedAt,reportedAt:row.t,id:q.id,s:q.s,heading:q.heading,forward:p.x,left:p.y,
        worldX:q.x+c*p.x-d*p.y,worldY:q.y+d*p.x+c*p.y,height:Number.isFinite(p.z)?p.z:2.5});
    }
  }
  observations.sort((a,b)=>a.observedAt-b.observedAt);
  const tracks=[];
  for(const a of observations){
    let match;
    for(let i=tracks.length-1;i>=0;i--){
      const b=tracks[i];
      if(b.id!==a.id||a.s-b.lastS>60)break;
      if(Math.abs(b.heading-a.heading)<.55&&a.left*b.left>=0&&
         Math.hypot(b.worldX-a.worldX,b.worldY-a.worldY)<2.5){match=b;break}
    }
    if(!match){tracks.push({...a,lastS:a.s,weight:1/(4+Math.abs(a.forward))});continue}
    // Prefer closer observations when the same pole is reported repeatedly.
    const w=1/(4+Math.abs(a.forward));
    for(const k of ['worldX','worldY','height'])match[k]=mix(match[k],a[k],w/(match.weight+w));
    match.weight+=w;match.lastS=a.s;
  }
  for(const [index,a] of tracks.entries()){
    const r=world.routes[a.id],horizon=Math.max(45,a.forward+7);
    const start=Math.max(0,a.s+Math.min(0,a.forward)-horizon);
    // Measure the actual crossing of the car's lateral axis. Looking
    // only at elapsed time would remove the pole during a long stop.
    let crossed=Infinity,cut=Infinity,lastS=a.s,lastX=a.forward;
    if(lastX<=0)crossed=lastS+lastX;
    for(let j=Math.floor(a.s/world.step)+1;j<r.s.length&&r.s[j]-a.s<=Math.max(24,a.forward+14);j++){
      const dx=a.worldX-r.x[j],dy=a.worldY-r.y[j],c=Math.cos(r.a[j]),d=Math.sin(r.a[j]);
      const x=c*dx+d*dy,y=-d*dx+c*dy;
      if(x<=0&&lastX>0&&crossed===Infinity)crossed=mix(lastS,r.s[j],lastX/(lastX-x));
      // A very tight bend can put an uncertain position in the driven
      // lane. End that projection instead of moving it to the other side.
      if(Math.abs(r.a[j]-a.heading)>.14&&x<14&&x>0&&Math.abs(a.left)>1.6&&
        Math.sign(a.left)*y<1.55){cut=r.s[j];break}
      if(r.s[j]>=crossed+5)break;
      lastS=r.s[j];lastX=x;
    }
    const end=Math.min(crossed+5,cut,a.s+Math.max(24,a.forward+14));
    byRun[a.id].push({...a,horizon,start,end,key:'fixed-stop-'+index});
  }
  return {byRun,reports};
}
function projectedStops(stops,car,t){
  if(!car)return [];
  const list=[],c=Math.cos(car.heading),d=Math.sin(car.heading);
  for(const a of stops.byRun[car.id]||[]){
    if(car.s<a.start||car.s>=a.end)continue;
    const dx=a.worldX-car.x,dy=a.worldY-car.y;
    const forward=c*dx+d*dy,left=-d*dx+c*dy;
    if(forward<=-5||forward>=a.horizon)continue;
    const opacity=Math.min(1,(a.horizon-forward)/7,a.end-car.s,5+forward);
    if(!(opacity>0))continue;
    const phase=forward<0?'passed':t<a.observedAt?'preview':'approach';
    const anchor={station:a.s+Math.max(0,a.forward),observedAt:a.observedAt,reportedAt:a.reportedAt,worldX:a.worldX,worldY:a.worldY,forward,left,opacity,phase};
    list.push({kind:'stop',label:'Stop',plates:a.plates,key:a.key,anchor,position:{x:forward,y:left,z:a.height},opacity});
  }
  return list;
}

const roadCache=new WeakMap();
function prepareDrive(data,progress=()=>{}){
 if(roadCache.has(data))return roadCache.get(data);
 const task=(async()=>{
 const start=performance.now(),input={frames:data.frames,gps:data.gps,events:data.events,signs:data.signs,duration:data.duration};
 let worker,url,result,thread='worker';
 try{
  const source='const build='+compileRoad.toString()+';self.onmessage=async e=>{try{const road=await build(e.data,p=>postMessage({p}),false);postMessage({road},road.pages.map(a=>a.buffer))}catch(error){postMessage({failure:String(error)})}}';
  url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  worker=new Worker(url);
  result=await new Promise((resolve,reject)=>{
    worker.onmessage=e=>{
     if(e.data.failure)reject(new Error(e.data.failure));
     else if(e.data.road)resolve(e.data.road);
     else progress(e.data.p);
    };
    worker.onerror=e=>{e.preventDefault();reject(new Error('Worker unavailable'))};
    worker.onmessageerror=()=>reject(new Error('Road preparation interrupted'));
    worker.postMessage(input);
  });
 }catch(error){
   thread='main';result=await compileRoad(input,progress,true);
 }finally{worker?.terminate();if(url)URL.revokeObjectURL(url)}
 result.stopMap=prepareStopAnchors(input,result.world);
 result.vehicles=prepareVehicleTracks(input.frames,result.overview.nodes,globalThis.classifyVehicleMotion);
 result.stats.thread=thread;result.stats.ms=Math.round(performance.now()-start);progress(1);
 return result;
 })();
 roadCache.set(data,task);task.catch(()=>roadCache.delete(data));return task;
}

// Project the same station-based road model as Drive into the Map tab.
// Bridge short gaps in GPS alignment without shifting an entire road per frame.
function mapProjection(overview,nav){
 if(!nav)return null;
 const anchors=new Map();
 for(const {run,localS:s} of overview.nodes){
   if(!anchors.has(run))anchors.set(run,[]);
   const q=nav.at(run,s);
   if(q)anchors.get(run).push({s,...q});
 }
 if(![...anchors.values()].some(rows=>rows.length))return null;
 return (run,s)=>{
   const q=nav.at(run,s);
   if(q)return q;
   const rows=anchors.get(run);
   if(!rows?.length)return {east:0,north:0};
   let lo=0,hi=rows.length;
   while(lo<hi){const mid=(lo+hi)>>1;if(rows[mid].s<s)lo=mid+1;else hi=mid}
   const a=rows[lo-1],b=rows[lo];
   if(!a||!b)return a||b;
   const u=(s-a.s)/(b.s-a.s);
   return {east:lerp(a.east,b.east,u),north:lerp(a.north,b.north,u)};
 };
}
function makeMap(stage,overview,onSeek,geo,data,streetMap){
 const {paths,span,sections,duration}=overview;
 const gps=gpsPoints(data.gps||[]);
 const navOffset=geo?.navigation||localOffsets(overview.nodes,geo?.trace||recordedTrace(overview.nodes,data.gps||[]));
 const offset=mapProjection(overview,navOffset);
 const nav=offset&&geo?.navigation;
 const project=p=>{
   if(!offset)return p;
   const q=trackOffset(p,offset);
   return {...p,x:p.x+q.east,y:p.y+q.north};
 };
 const nodes=overview.nodes.map(project);
 const mappedFeatures=geo?overview.features.map(geo.feature).map(project):[];
 const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
 const tools=document.createElement('nav');
 canvas.className='bv-map';canvas.tabIndex=0;canvas.setAttribute('aria-label','Map layers. Select a route to seek. Drag to pan or use plus and minus to zoom.');
 canvas.style.cssText='position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:crosshair;display:none';
 tools.className='bv-map-tools';tools.setAttribute('aria-label','Map controls');
 tools.innerHTML='<button type="button" data-map="fit">Fit</button><button type="button" data-map="follow">Follow</button><button type="button" data-map="out" aria-label="Zoom out">−</button><button type="button" data-map="in" aria-label="Zoom in">+</button>';
 tools.hidden=true;stage.prepend(canvas);stage.append(tools);
 let visible=false,mode='follow',zoom=1,centerX=0,centerY=0,transform=null,press=null,lastArgs,readout={};
 // Keep all layers north-up and in the same local metre coordinates.
 const xy=(x,y)=>[x,-y],X=p=>p.x,Y=p=>-p.y;
 const trace=new Path2D();
 for(const p of gps)trace[p.split?'moveTo':'lineTo'](X(p),Y(p));
 let loX=Infinity,loY=Infinity,hiX=-Infinity,hiY=-Infinity;
 for(const list of [nodes,gps])for(const p of list){
   loX=Math.min(loX,p.x);hiX=Math.max(hiX,p.x);loY=Math.min(loY,p.y);hiY=Math.max(hiY,p.y);
 }
 const width=hiX-loX,height=hiY-loY,mid=xy((loX+hiX)/2,(loY+hiY)/2);
 const full=new Path2D(),forecast=new Path2D(),detail={mapped:new Path2D(),street:new Path2D(),samples:new Path2D(),sampleEdge:new Path2D(),seam:new Path2D(),edge:new Path2D(),paint:new Path2D(),turn:new Path2D(),estimate:new Path2D()};
 const roadXY=(x,y,run,s)=>{
   if(!offset)return xy(x,y);
   const q=offset(run,s);
   return xy(x+q.east,y+q.north);
 };
 const streets=geo?.area?streetPaths(geo.area,nav?.widths,xy):[];
 const corridors=(nav?.lanes||geo?.lanes||[]).map(({ink,path,run})=>{
   const line=new Path2D();
   const filled=ink==='asphalt'&&path[0].length>=8;
   if(filled){
     for(const [i,p] of path.entries())line[i?'lineTo':'moveTo'](...roadXY(p[4],p[5],run,p[2]));
     for(let i=path.length-1;i>=0;i--)line.lineTo(...roadXY(path[i][6],path[i][7],run,path[i][2]));
     line.closePath();
   }else for(const [i,[x,y,s]] of path.entries())line[i?'lineTo':'moveTo'](...roadXY(x,y,run,s));
   return {ink,line,filled,width:path[0][3]};
 });
 const aligned=nav||geo?.fusion?{edge:new Path2D(),paint:new Path2D(),repair:new Path2D(),estimate:new Path2D(),turn:new Path2D(),seam:new Path2D()}:null;
 if(aligned)for(const row of nav?.paths||geo.fusion.paths){
   const dst=row.repair?aligned.repair:aligned[row.type]||aligned.estimate;
   for(let i=0;i<row.pts.length;i+=2)dst[i?'lineTo':'moveTo'](...roadXY(row.pts[i],row.pts[i+1],row.run,row.dist[i/2]));
 }

 for(let i=0;i<nodes.length;i++){
   const p=nodes[i];if(p.split)full.moveTo(X(p),Y(p));else full.lineTo(X(p),Y(p));
   if(p.state===3){if(!i||nodes[i-1].state!==3||p.split)forecast.moveTo(X(p),Y(p));else forecast.lineTo(X(p),Y(p))}
 }
 for(const row of paths){
   if(row.originalOnly&&!['paint','edge'].includes(row.type))continue;
   const dst=row.originalOnly?(row.type==='paint'?detail.samples:detail.sampleEdge):detail[row.type]||detail.estimate;
   for(let i=0;i<row.pts.length;i+=2){
    const [a,b]=roadXY(row.pts[i],row.pts[i+1],row.run,row.dist[i/2]);if(i)dst.lineTo(a,b);else dst.moveTo(a,b);
   }
 }
 for(const [lines,ink] of [[overview.streets,detail.street],[geo?.adjusted||[],detail.mapped]])for(const street of lines)for(const {path} of street.arms){
    for(let j=0;j<path.length;j++){
      const [a,b]=roadXY(path[j][0],path[j][1],street.id,path[j][2]);
      if(j)ink.lineTo(a,b);else ink.moveTo(a,b);
    }
 }
 function locate(t){
  let low=0,hi=nodes.length;
  while(low<hi){const m=(hi+low)>>1;if(nodes[m].t<=t)low=m+1;else hi=m}
  return nodes[Math.max(0,low-1)];
 }
 function toggle(on){
  visible=on;tools.hidden=!on;canvas.style.display=on?'block':'none';
  stage.classList.toggle('bv-mapping',on);
 }
 function draw(t,dark,est,actors,pw,ph,layers){
  if(!visible||!pw||!ph)return;
  lastArgs=[t,dark,est,actors,pw,ph,layers];
  const drive=layers.drive&&span>=.25,showGPS=layers.gps&&gps.length>1;
  const fix=showGPS?gpsAt(gps,t):null,cur=drive?locate(t):null;
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph}
  const W=stage.classList.contains('driving-export-stage')?Math.max(300,Math.min(800,Math.round(pw/1.5))):Math.max(1,stage.clientWidth);
  const H=W*ph/pw,ratio=pw/W;
  const compact=W<640||H<400;
  const top=46,end=H-25;
  ctx.setTransform(ratio,0,0,ratio,0,0);ctx.textBaseline='middle';
  const ink=dark?'#edf4ff':'#152c4a',muted=dark?'#9bafc9':'#456182',bg=dark?'#0b1629':'#eff4fa';
  const card=dark?'#101e33f5':'#fffffff4',next=dark?'#b0c8e9':'#7189aa',blue=dark?'#4dacf9':'#076de3';
  const violet=dark?'#c6a3ff':'#773bba',edge=dark?'#667e9e':'#7288a4';
  const label=(s,x,y,size,color,weight=500,align='left')=>{
   ctx.textAlign=align;ctx.fillStyle=color;
   ctx.font=weight+' '+size+'px -apple-system,BlinkMacSystemFont,system-ui,sans-serif';ctx.fillText(s,x,y);
  };
  function dot(x,y,r,color){ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill()}
  const gradient=ctx.createLinearGradient(0,0,0,H);gradient.addColorStop(0,dark?'#0d1b31':'#f5f9fe');gradient.addColorStop(1,bg);ctx.fillStyle=gradient;ctx.fillRect(0,0,W,H);
  const features=geo?mappedFeatures:overview.features;
  if(!cur&&!showGPS){label('No recorded travel to map',W/2,H*.54,14,muted,500,'center');return}
  const pad=compact?27:50,fit=Math.max(.001,Math.min((W-2*pad)/Math.max(width,15),Math.max(end-top-(compact?46:78),36)/Math.max(height,15)));
  if(mode==='fit'){zoom=1;[centerX,centerY]=mid}
  if(mode==='follow'){
    // Hold the viewport at the last fix during a GPS gap, without drawing a false position.
    const target=cur||fix||gps[Math.max(0,byTime(gps,t))];
    centerX=X(target);centerY=Y(target);
    // In short preview panes, show a shorter stretch of the route so the
    // lane layer remains readable. Manual zoom and Fit stay independent.
    const extent=layers.layer==='satellite'?650:clamp((end-top)*.27,28,54);
    zoom=Math.max(1,Math.min(W/75,(end-top)/extent)/fit);
  }
  const scale=fit*zoom,cx=W/2-centerX*scale,cy=(top+end)/2-centerY*scale;
  const sx=p=>cx+X(p)*scale,sy=p=>cy+Y(p)*scale;
  transform={W,H,cx,cy,fit,scale,top,end};
  readout={time:t,mode,scale,span,drive,gps:showGPS,background:layers.layer,
   x:cur?sx(cur):fix?sx(fix):null,y:cur?sy(cur):fix?sy(fix):null};
  let imagery=false;
  for(const {img,bounds:[l,b,r,u]} of layers.images){
    const x=cx+l*scale,y=cy-u*scale;
    if(x>W||y>H||cx+r*scale<0||cy-b*scale<0)continue;
    ctx.drawImage(img,x-.4,y-.4,(r-l)*scale+.8,(u-b)*scale+.8);imagery=true;
  }
  if(imagery){ctx.fillStyle=dark?'#06142c55':'#ffffff20';ctx.fillRect(0,0,W,H)}
  else if(!geo?.area?.vector&&gps.length>1&&data.mapOrigin){
    streetMap?.drawBase?.(ctx,W,H,scale,cx,cy,data.mapOrigin,dark);
  }
  ctx.save();ctx.translate(cx,cy);ctx.scale(scale,scale);
  const stroke=(path,color,w,dash=[])=>{
    ctx.lineWidth=w/scale;ctx.strokeStyle=color;ctx.setLineDash(dash.map(v=>v/scale));ctx.stroke(path);ctx.setLineDash([]);
  };
  ctx.lineJoin=ctx.lineCap='round';
  const wide=scale>2.5;
  ctx.globalAlpha=imagery ? .31 : 1;
  for(const {path,colors} of streets){
    ctx.fillStyle=colors[dark?0:1];ctx.fill(path);
  }
  ctx.globalAlpha=1;
  if(drive){
    if(est&&geo&&wide)for(const {ink,line,width,filled} of corridors){
      if(filled){ctx.fillStyle=dark?'#28465f':'#c8dbdf';ctx.fill(line)}
      else if(ink==='asphalt')stroke(line,dark?'#28465f':'#c8dbdf',width*scale);
      else stroke(line,dark?'#67c8d7':'#357982',1.35,ink==='guide'?[3*scale,5*scale]:[]);
    }
    stroke(full,dark?'#284060':'#ccd9eb',wide?3.5*scale:10);
    if(!wide){
      stroke(full,dark?'#101e33':'#eaf2fc',7);
      if(est)stroke(forecast,dark?'#b38cff70':'#9258c983',12);
    }
    stroke(full,next,wide?2.7:3.4,[5,7]);
    if(cur.s>.1)stroke(full,blue,wide?3:4.2,[cur.s*scale,1e7]);
    if(wide){
     const fitted=est&&geo&&aligned?aligned:detail;
     if(fitted.repair)stroke(fitted.repair,dark?'#72c2d3':'#357781',1.6);
     stroke(fitted.edge,edge,1.6);stroke(fitted.paint,dark?'#e2ebfa':'#3b5572',2.1);
     if(est)stroke(geo?detail.mapped:detail.street,dark?'#b0c5df':'#52657d',1.85);
     else{stroke(detail.samples,dark?'#e2ebfa':'#3b5572',2.1);stroke(detail.sampleEdge,edge,1.6)}
     if(est){stroke(fitted.seam,violet,1.9);stroke(fitted.turn,violet,2.4,[6,5]);stroke(fitted.estimate,violet,2,[4,4])}
    }
  }
  if(showGPS){
    // A thin dashed trace leaves the reconstructed route visible even
    // where the raw GPS positions and lane model agree precisely.
    const dash=drive?[5,6]:[];
    stroke(trace,dark?'#071527bd':'#ffffffe3',drive?3.8:5.2,dash);
    stroke(trace,dark?'#ffba51':'#b75a00',drive?2:3,dash);
  }
  ctx.restore();
  if(drive&&est)for(const feature of features){
    if(!['junction','split'].includes(feature.kind))continue;
    const x=sx(feature),y=sy(feature);
    if(x<14||x>W-14||y<top+3||y>end-4||Math.hypot(x-sx(cur),y-sy(cur))<24)continue;
    ctx.save();ctx.translate(x,y);ctx.rotate(Math.PI/4);
    ctx.beginPath();ctx.roundRect(-5,-5,10,10,2.3);ctx.fillStyle=card;ctx.fill();
    ctx.strokeStyle=violet;ctx.lineWidth=2;ctx.stroke();ctx.restore();
  }
  if(drive&&wide)for(const actor of actors.values()){
    const forward=-actor.position.z,left=-actor.position.x,theta=cur.angle;
    const fixed=actor.userData.world;
    const pt=fixed?project(fixed):{x:cur.x+forward*Math.cos(theta)-left*Math.sin(theta),y:cur.y+forward*Math.sin(theta)+left*Math.cos(theta)};
    ctx.save();ctx.globalAlpha=actor.userData.opacity??1;ctx.translate(sx(pt),sy(pt));ctx.rotate(-(fixed?.angle??(theta+actor.rotation.y)));
    const size=actor.userData.size,l=Math.max(size.l*scale,4),w=Math.max(size.w*scale,3);
    ctx.fillStyle=dark?'#b6c6dc':'#647d9b';ctx.beginPath();ctx.roundRect(-l/2,-w/2,l,w,Math.min(l,w)*.32);ctx.fill();ctx.restore();
  }
  if(fix){
    const x=sx(fix),y=sy(fix);
    dot(x,y,drive?5:10,'#fff');dot(x,y,drive?3.3:7,'#ec9517');
  }
  if(cur&&Math.abs(t-cur.t)<.36){
   const x=sx(cur),y=sy(cur);
   dot(x,y,21,'#3699ff34');dot(x,y,14,'#f5faff');dot(x,y,12,'#197df0');
   ctx.save();ctx.translate(x,y);ctx.rotate(-cur.angle);ctx.fillStyle='white';ctx.beginPath();ctx.moveTo(8.1,0);ctx.lineTo(-6,-6.2);ctx.lineTo(-3.7,0);ctx.lineTo(-6,6.2);ctx.fill();ctx.restore();
  }
  const status=layers.loading?'Loading imagery…':layers.layer!=='roads'&&!imagery?'Imagery unavailable':!cur&&!fix?'No current GPS fix':'';
  if(status)label(status,W/2,60,12,ink,600,'center');
  for(const button of tools.children)button.setAttribute('aria-pressed',String(button.dataset.map===mode));
 }
 function repaint(){if(lastArgs)draw(...lastArgs)}
 function change(which,x,y){
   if(!transform)return;
   if(which==='fit'||which==='follow')mode=which;
   else{
    const {scale,cx,cy,fit,W,top,end}=transform;
    x=x??W/2;y=y??(top+end)/2;
    zoom=clamp(zoom*(which==='in'?1.65:1/1.65),1,Math.max(2,24/fit));
    mode=zoom<=1?'fit':'pan';
    centerX=(x-cx)/scale-(x-W/2)/(zoom*fit);centerY=(y-cy)/scale-(y-(top+end)/2)/(zoom*fit);
   }
   repaint();
 }
 tools.onclick=e=>{const b=e.target.closest('button');if(b)change(b.dataset.map)};
 const local=e=>{const r=canvas.getBoundingClientRect();return [(e.clientX-r.left)*transform.W/r.width,(e.clientY-r.top)*transform.H/r.height]};
 function seek(x,y){
   const {cx,cy,scale}=transform;
   let best=24,target=null;
   for(const list of [readout.drive?nodes:[],readout.gps?gps:[]])for(const p of list){
    const d=Math.hypot(cx+X(p)*scale-x,cy+Y(p)*scale-y);
    if(d<best){best=d;target=p}
   }
   if(target)onSeek?.(target.t);
 }
 canvas.onpointerdown=e=>{
   if(!transform)return;
   const [x,y]=local(e);press={x,y,a:centerX,b:centerY,moved:false};
   canvas.setPointerCapture(e.pointerId);
 };
 canvas.onpointermove=e=>{
   if(!press)return;const [x,y]=local(e),dx=x-press.x,dy=y-press.y;
   if(Math.hypot(dx,dy)<4&&!press.moved)return;
   press.moved=true;
   mode='pan';centerX=press.a-dx/transform.scale;centerY=press.b-dy/transform.scale;repaint();
 };
 canvas.onpointerup=e=>{if(press&&!press.moved)seek(...local(e));press=null};
 canvas.onlostpointercapture=()=>{press=null};
 canvas.onwheel=e=>{if(!transform)return;e.preventDefault();change(e.deltaY<0?'in':'out',...local(e))};
 canvas.onkeydown=e=>{
  if(!lastArgs)return;
  if(e.key==='ArrowLeft'||e.key==='ArrowRight')onSeek?.(clamp(lastArgs[0]+(e.key==='ArrowLeft'?-1:1),0,duration));
  else if(['+','=','-','0'].includes(e.key))change(e.key==='0'?'fit':e.key==='-'?'out':'in');
  else return;
  e.preventDefault();e.stopPropagation();
 };
 if(streetMap)streetMap.onBaseChange=repaint;
 return {canvas,toggle,draw,inspect:()=>({...readout,visible,span,nodes:nodes.length,turns:sections.length}),dispose(){if(streetMap?.onBaseChange===repaint)streetMap.onBaseChange=null;stage.classList.remove('bv-mapping');canvas.remove();tools.remove()}};
}

const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),lerp=(a,b,u)=>a+(b-a)*u;
function release(group) {
  const materials=new Set();
  group.traverse(node=>{if(node.geometry&&!node.userData.sharedGeometry)node.geometry.dispose();for(const m of Array.isArray(node.material)?node.material:[node.material])if(m)materials.add(m);});
  for(const m of materials)m.dispose();
}

export async function createDrivingScene(stage,data,onFailure,options={}) {
  // Fetch first: an abandoned load does not keep a WebGL context alive.
  const eventsBMW=data.replaySignals||{speed:[],mirror:[],obj:[]},pulseDuration=1500;
const channels=['Driver','Passenger'],reports=channels.map(k=>eventsBMW.obj.filter(o=>o[1]===k));
const reportTimes=[...new Set(eventsBMW.obj.map(o=>o[0]))];
function latest(arr,t,expiry){
 let l=0,h=arr.length;while(l<h){const m=(l+h)>>1;if(arr[m][0]<=t)l=m+1;else h=m}
 return l&&t-arr[l-1][0]<expiry?arr[l-1]:null
}
function signalState(t){
 const m=latest(eventsBMW.mirror,t,1000);
 return {echoes:reports.map(list=>latest(list,t,pulseDuration)),mirrors:[1,2].map(i=>!!m?.[i]?.startsWith('ON')),sample:m};
}
  const prepared=await prepareDrive(data,options.progress);
  const fleet=await loadStandardFleet(THREE);
  let renderer;
  try {renderer=new THREE.WebGLRenderer({antialias:true,alpha:false,powerPreference:'high-performance'});}catch(e){fleet.dispose();throw e;}
  let cleanupScene,cleanupEnvironment,cleanupObserver,cleanupVisibility;const signTextures=new Set();
  try {
  renderer.setPixelRatio(Math.max(1.5,Math.min(globalThis.devicePixelRatio||1,2.5)));
  renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
  const canvas=renderer.domElement;canvas.style.visibility='hidden';canvas.setAttribute('role','img');canvas.setAttribute('aria-label','Recorded traffic, driver vehicle on a precomputed route with recorded markings and optional estimated boundaries');stage.prepend(canvas);
  const scene=new THREE.Scene();cleanupScene=scene;scene.background=new THREE.Color('#f8f9fa');scene.fog=new THREE.Fog('#f8f9fa',19,95);
  const camera=new THREE.PerspectiveCamera(39,1,.1,220);camera.position.set(0,15,25);camera.lookAt(0,0,-14);
  scene.add(new THREE.HemisphereLight(0xffffff,0xadbbce,1.10));
  const sun=new THREE.DirectionalLight(0xffffff,2.15);sun.position.set(-18,30,-5);scene.add(sun); const rim=new THREE.DirectionalLight(0xc7e0ff,1.35);rim.position.set(14,6,6);scene.add(rim);
  const environment=new RoomEnvironment(),pmrem=new THREE.PMREMGenerator(renderer),envTarget=pmrem.fromScene(environment,.04);cleanupEnvironment=envTarget;scene.environment=envTarget.texture;environment.dispose();pmrem.dispose();
  const colors={sceneLight:new THREE.Color('#f6f7fa'),sceneDark:new THREE.Color('#101216'),blue:new THREE.Color('#278cff'),red:new THREE.Color('#df3349'),orange:new THREE.Color('#ffb23e')};
  const rig=new THREE.Group(),follow=new THREE.Group();scene.add(rig);rig.add(follow);follow.add(camera);
  const look=(x,y,z)=>camera.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(camera.position,new THREE.Vector3(x,y,z),camera.up));
  const ego=fleet.make(colors,{own:true});rig.add(ego);
  const band=document.createElement('canvas');band.width=1024;band.height=4;
  const bg=band.getContext('2d'),fade=bg.createLinearGradient(0,0,1024,0);
  for(const [u,c] of [[0,'#f8f9fa'],[.18,'#f7f8fa'],[.31,'#ebedf0'],[.42,'#d4d8de'],[.5,'#d0d5dc'],[.58,'#d4d8de'],[.69,'#ebedf0'],[.82,'#f7f8fa'],[1,'#f8f9fa']])fade.addColorStop(u,c);
  bg.fillStyle=fade;bg.fillRect(0,0,1024,4);
  const surface=new THREE.CanvasTexture(band);surface.colorSpace=THREE.SRGBColorSpace;signTextures.add(surface);
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(58,440),new THREE.MeshBasicMaterial({map:surface,toneMapped:false}));ground.rotation.x=-Math.PI/2;ground.position.y=-.025;rig.add(ground);
// Turn direction and braking are measured. The flash phase is a display cue
// derived from the start of a continuous turn command, so seeking repeats it.
const commandSince=new Map();
for(let j=0;j<eventsBMW.speed.length;j++){
 const e=eventsBMW.speed[j],before=eventsBMW.speed[j-1];
 commandSince.set(e,before&&e[0]-before[0]<520&&e[4]===before[4]?commandSince.get(before):e[0]);
}
const glowMap=document.createElement('canvas');glowMap.width=glowMap.height=128;
const brush=glowMap.getContext('2d'),bloom=brush.createRadialGradient(64,64,0,64,64,64);
for(const [stop,a] of [[0,.96],[.1,.84],[.25,.52],[.5,.19],[.77,.045],[1,0]])bloom.addColorStop(stop,'rgba(255,255,255,'+a+')');
brush.fillStyle=bloom;brush.fillRect(0,0,128,128);
const luminous=new THREE.CanvasTexture(glowMap);signTextures.add(luminous);
function halo(parent,x,y,z,w,h,color,power){
 const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:luminous,color,opacity:power,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,depthTest:false,toneMapped:false}));
 sprite.userData.sharedGeometry=true;sprite.position.set(x,y,z);sprite.scale.set(w,h,1);sprite.renderOrder=8;sprite.userData.lampGlow=true;parent.add(sprite);
}
const controls=ego.userData.lamps,stopLamps=new THREE.Group();ego.add(stopLamps);
for(const side of [-1,1]){
 halo(stopLamps,side*.615,.845,2.24,1.08,.46,0xff0b25,.145);
 const spill=new THREE.Mesh(new THREE.PlaneGeometry(2.0,1.9),new THREE.MeshBasicMaterial({map:luminous,color:0xff0728,transparent:true,opacity:.092,depthWrite:false,blending:THREE.AdditiveBlending,toneMapped:false}));
 spill.rotation.x=-Math.PI/2;spill.position.set(side*.595,.04,2.29);spill.renderOrder=4;stopLamps.add(spill);
}
function mirrorIndicator(group){halo(group,0.97,1.045,-.556,.46,.425,0xff9d01,.48)}
let lampState={};
function refreshLamps(t){
 const ms=Math.round(t*1000),tel=latest(eventsBMW.speed,ms,520),braking=tel?.[3]??null;
 const turn=tel?.[4]??null,active=['left','right','hazard','both'].includes(turn);
 const phase=active&&(ms-commandSince.get(tel))%760<390;
 stopLamps.visible=braking===true;
 controls.stop.value=Number(stopLamps.visible);
 const turnLights=[-1,1].map(side=>phase&&(turn==='both'||turn==='hazard'||(turn==='left'?-1:1)===side));
 controls.blinkL.value=Number(turnLights[0]);controls.blinkR.value=Number(turnLights[1]);
 lampState={braking,turn,flash:phase,brakeLight:stopLamps.visible,turnLights};
}
// Replay-only indicators. Separate from position-bearing actors, in vehicle space.
const cues=[];
// Lane ribbons use only the inside pair of measured lane markings. No width fallback.
function makeWarning(){
 const shade=document.createElement('canvas');shade.width=256;shade.height=128;
 const ctx=shade.getContext('2d'),fill=ctx.createLinearGradient(0,0,256,0);
 for(const [r,a] of [[0,1],[.032,1],[.036,.65],[.12,.54],[.38,.32],[.7,.11],[1,0]])fill.addColorStop(r,'rgba(255,255,255,'+a+')');
 ctx.fillStyle=fill;ctx.fillRect(0,0,256,128);
 const end=ctx.createLinearGradient(0,0,0,128);
 for(const [r,a] of [[0,0],[.22,.75],[.41,1],[.7,1],[1,0]])end.addColorStop(r,'rgba(255,255,255,'+a+')');
 ctx.globalCompositeOperation='destination-in';ctx.fillStyle=end;ctx.fillRect(0,0,256,128);
 const tex=new THREE.CanvasTexture(shade);signTextures.add(tex);
 const g=new THREE.BufferGeometry(),p=new THREE.BufferAttribute(new Float32Array(256*3),3),uv=new THREE.BufferAttribute(new Float32Array(256*2),2),idx=[];
 for(let i=0;i<254;i+=2)idx.push(i,i+1,i+2,i+1,i+3,i+2);
 g.setIndex(idx);g.setAttribute('position',p);g.setAttribute('uv',uv);g.setDrawRange(0,0);
 const w=new THREE.Mesh(g,new THREE.MeshBasicMaterial({map:tex,color:0xffa02b,side:THREE.DoubleSide,transparent:true,depthWrite:false,toneMapped:false}));
 w.frustumCulled=false;w.visible=false;w.renderOrder=1;rig.add(w);
 return w;
}
function anchorWarning(w,side,on){
 w.visible=false;w.userData.frame=null;
 if(!on||!lastFrame||!Number.isFinite(lastFrame.laneT)||Math.abs(time-lastFrame.laneT)>.35)return;
 const raw=lastFrame.b.find(line=>line[0]===side);
 if(!raw||Math.abs(raw[1])>.25||Math.abs(raw[2])<1||Math.abs(raw[2])>3.1||Math.abs(raw[3])>20.5)return;
 const sample=activeRoad?.rails?.[side];if(!sample)return;
 const rail=[],sign=side===0?1:-1;
 for(let i=0;i<sample.points.length;i+=2)rail.push({x:sample.points[i],y:sample.points[i+1]});
 const g=w.geometry,p=g.attributes.position,uv=g.attributes.uv;
 const margin=sample.margin;
 if(rail.length>128||rail.some(q=>sign*q.y<.98||sign*q.y>3.6||!Number.isFinite(q.x+q.y)))return;
 const front=rail.at(-1).x,rear=rail[0].x;
 for(let j=0;j<rail.length;j++){
  const a=rail[j],v=(a.x-rear)/(front-rear);
  for(let k=0;k<2;k++){
   const i=j*2+k;
   p.setXYZ(i,-a.y-sign*(margin+1.88*k),.022,-a.x);
   uv.setXY(i,k,v);
  }
 }
 p.needsUpdate=uv.needsUpdate=true;g.setDrawRange(0,(rail.length-1)*6);
 w.userData.frame={slot:side,mark:sample.mark,start:rear,end:front,offset:margin,vertices:rail.length};
 w.visible=true;
}
function arc(parent,r,width,halfAngle,opacity,y){
 const mesh=new THREE.Mesh(new THREE.RingGeometry(r-width/2,r+width/2,64,1,-halfAngle,2*halfAngle),new THREE.MeshBasicMaterial({color:0x009b98,transparent:true,toneMapped:false,opacity,side:THREE.DoubleSide,depthWrite:false}));
 const geometry=mesh.geometry,pt=geometry.attributes.position,weights=[];
 for(let j=0;j<pt.count;j++){
  const v=Math.abs(Math.atan2(pt.getY(j),pt.getX(j))/halfAngle);
  weights.push(1,1,1,Math.min(1,Math.max(0,(1-v)*3.2)));
 }
 geometry.setAttribute('color',new THREE.Float32BufferAttribute(weights,4));mesh.material.vertexColors=true;
 mesh.renderOrder=3;mesh.rotation.x=-Math.PI/2;mesh.position.set(.94,y,-.15);parent.add(mesh);return mesh;
}
for(const side of [-1,1]){
 const mirror=new THREE.Group(),sonar=new THREE.Group();
 rig.add(mirror,sonar);
 mirror.scale.x=sonar.scale.x=side;
 const golden=0xff9300;
 const warning=makeWarning();
 mirrorIndicator(mirror);
 // Fixed-size wave icon. Only brightness varies with the age of a message.
 const waves=[];
 for(let i=0;i<4;i++){
  const r=.55+i*.52;
  waves.push([arc(sonar,r,.065,.95,.9,.115),arc(sonar,r,.165,.95,.11,.10),arc(sonar,r,.36,.95,.04,.085)]);
 }
 const source=new THREE.Mesh(new THREE.SphereGeometry(.038,12,8),new THREE.MeshBasicMaterial({color:0x23cbbb,toneMapped:false}));
 source.position.set(1.07,.27,-.15);sonar.add(source);
 mirror.visible=sonar.visible=false;
 cues.push({mirror,warning,sonar,waves});
}
function refreshSensors(t){
 const ms=Math.round(t*1000);
 const {mirrors,echoes}=signalState(ms);
 cues.forEach(({mirror,sonar,waves},i)=>{
  mirror.visible=mirrors[i];(i?controls.mirrorR:controls.mirrorL).value=Number(mirrors[i]);anchorWarning(cues[i].warning,i,mirrors[i]);
  const report=echoes[i];
  sonar.visible=!!report;
  if(!report)return;
  const age=ms-report[0],envelope=Math.min(1,(pulseDuration-age)/360);
  waves.forEach(([line,glow,base],j)=>{
   const flash=(1+Math.cos(2*Math.PI*(age/670-j*.215)))*.5;
   line.material.opacity=(.6+.4*flash)*envelope;
   glow.material.opacity=(.08+.21*flash)*envelope;
   base.material.opacity=(.035+.07*flash)*envelope;
  });
 });
}
// A slightly higher view during a turn keeps the approach visible past the
// rear wheels. Filter by recording time, never the direction of the scrub.
let turnView=0,crossZoom=0,crossOffset=0,streetCamera=false,wideOverhead=false;
function positionCamera(){
 const overhead=view==='overhead',fit=Math.max(1,1.1/camera.aspect);
 camera.fov=39;
 if(view==='front'||view==='quarter'){
  const front=view==='front';
  const scale=Math.max(1,1.46/camera.aspect);
  camera.fov=30;
  camera.position.set((front?-4.24:4.56)*scale,2.04*scale,(front?-6.73:6.55)*scale);
  look(0,.70,0);
 }else if(overhead&&wideOverhead&&streetCamera){
   // Show both sides of a divided highway without zooming through a turn.
   camera.fov=Math.max(39,Math.min(80,2*Math.atan(.39/camera.aspect)*180/Math.PI));
   camera.position.set(0,82,.01);look(0,0,0);
 }else if(overhead){const depth=.8+crossOffset;
   camera.position.set(0,((streetCamera?32:14.6)+turnView*5.6+crossZoom*(streetCamera?16:24.4))*fit,-depth+.01);look(0,0,-depth)}
 else if(streetCamera){
  const wide=clamp((camera.aspect-.9)/.86,0,1);
  // A tilted navigation view shows the cross streets beyond the next turn.
  camera.fov=Math.max(lerp(51,41,wide),Math.min(66,2*Math.atan(.51/camera.aspect)*180/Math.PI));
  camera.position.set(0,lerp(14,16,wide),lerp(15.5,19.5,wide));
  look(0,0,-13.4);
 }
 else {const wide=clamp((camera.aspect-.83)/.79,0,1);
  const back=lerp(11.35,12.95,wide);
  // Preserve side traffic in narrower portrait replay panes.
  camera.fov=Math.max(lerp(41,38.0,wide),Math.min(66,2*Math.atan(.405/camera.aspect)*180/Math.PI));
  camera.position.set(0,lerp(5.65,6.52,wide),back);
  look(0,0,-9.4)}
 camera.updateProjectionMatrix();
}

  const motion=globalThis.createVehicleMotion(data),actors=new Map(),signActors=new Map();
  let disposed=false,time=0,view='perspective',lastFrame=null,lastSigns={camera:[],display:[]};
  let roadLayer=0;
  function mesh(max,color,opacity) {
    max=Math.max(max,prepared.peaks[roadLayer++]||0);
    const positions=new Float32Array(max*18),geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.BufferAttribute(positions,3).setUsage(THREE.DynamicDrawUsage));geometry.setDrawRange(0,0);
    const material=new THREE.MeshBasicMaterial({color,transparent:true,opacity,side:THREE.DoubleSide,depthWrite:false,toneMapped:false});
    const m=new THREE.Mesh(geometry,material);m.frustumCulled=false;rig.add(m);return {m,positions,count:0};
  }
  const white=mesh(1500,'#ffffff',1),yellow=mesh(1500,'#e1ad35',.85);
  const edges=mesh(750,'#78838e',.56),roadMeshes=[white,yellow,edges];
  // Side markings can stop alongside the car where the sensor coverage ends.
  // Give their measured starting points a short transparent lead-in.
  for(const layer of [white,yellow,edges]){
   layer.m.material.onBeforeCompile=p=>{
    p.vertexShader='varying vec3 worldRoad;\n'+p.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nworldRoad=position;');
    p.fragmentShader='varying vec3 worldRoad;\n'+p.fragmentShader.replace('#include <fog_fragment>', 'gl_FragColor.a*=mix(1.,smoothstep(.0,4.5,-worldRoad.z),smoothstep(2.82,3.57,abs(worldRoad.x)));\n#include <fog_fragment>');
   };
  }
  const pastWhite = mesh(256, '#ffffff', .86);
  const pastYellow = mesh(256, '#e1ad35', .70);
  roadMeshes.push(pastWhite, pastYellow);
  const route=mesh(180,'#147aff',.94);
  // Fade only the end of the measured replay path, never extend it.
  const fadeDist={value:0};
  route.m.material.onBeforeCompile=p=>{
   p.uniforms.replayEnd=fadeDist;
   p.vertexShader='varying float alongRoad;\n'+p.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nalongRoad=-position.z;');
   p.fragmentShader='varying float alongRoad;uniform float replayEnd;\n'+p.fragmentShader.replace('#include <fog_fragment>', 'gl_FragColor.a*=smoothstep(.15,2.4,alongRoad)*(1.-smoothstep(.76,1.,alongRoad/max(.05,replayEnd)));\n#include <fog_fragment>');
  };
  const lanePreview = mesh(1600, '#ffffff', .80);
  const yellowPreview = mesh(600, '#e1ad35', .60);
  let previewFrame, previewLines;
  roadMeshes.push(route,lanePreview,yellowPreview);
  const missing=mesh(260,'#c6a6ff',.95);
  roadMeshes.push(missing);
  const retained=Array.from({length:8},()=>{
   const layer=mesh(320,'#a2bad7',.5);
   roadMeshes.push(layer);return layer;
  });
  const turnInk=mesh(480,'#ceb8ff',.92);
  roadMeshes.push(turnInk);
  let smoothed=true,estimatesEnabled=true,shownEstimates=[],turnEstimate=null,held=[],activeRoad=null;
  const roadHeights=[.02,.02,.02,.02,.02,.005,.02,.02,.033,...Array(8).fill(.017),.034];
  const cornerOrder=[0,1,2,1,3,2];
  const viewPoint=new THREE.Vector3();
  function lookupRoad(i,t){
   const mode=Number(smoothed),entry=prepared.tables[mode][i];
   if(!entry)return null;
   const [first,count]=entry,f=data.frames[i],next=data.frames[i+1];
   const part=count===1?0:Math.floor((t-f.t)*count/(next.t-f.t));
   return prepared.rows[first+clamp(part,0,count-1)];
  }
  // Playback copies already tessellated strips into the reusable GPU buffers.
  // No fitting, path tracing, boundary sampling or estimation runs here.
  function restoreRoad(row){
   if(!row)return;
   fadeDist.value=row.fade;turnInk.m.material.color.set(night?'#c7a8ff':'#7750b9');turnInk.m.material.opacity=row.alpha;
   shownEstimates=estimatesEnabled?row.estimate:[];
   turnEstimate=estimatesEnabled?row.turn:null;
   for(let j=0;j<roadMeshes.length;j++){
    const layer=roadMeshes[j],total=row.counts[j];
    if(!total||!estimatesEnabled&&(j===8||j===17))continue;
    let history;
    if(j>=9&&j<17){
      history=row.held.find(m=>m.side*2+Number(m.future)===j-9);
      if(!history||shownEstimates.some(e=>e.side===history.side))continue;
      layer.m.material.color.set(history.color===2?(night?'#e9be6f':'#a37018'):night?'#acc8ea':'#657893');
      layer.m.material.opacity=history.opacity;
    }
    const dst=layer.positions,offset=row.offsets[j],height=roadHeights[j];
    let d=0,visible=false;
    for(let k=0;k<total;k++){
     const a=offset+8*k,src=prepared.pages[Math.floor(a/prepared.pageSize)],start=a%prepared.pageSize;
     for(let c=0;c<6;c++){
       const q=start+2*cornerOrder[c];
       dst[d++]=-src[q+1]*.005;dst[d++]=height;dst[d++]=-src[q]*.005;
     }
     if(history&&!visible){
      viewPoint.set(dst[d-3],height,dst[d-1]).project(camera);
      visible=Math.max(Math.abs(viewPoint.x),Math.abs(viewPoint.y),Math.abs(viewPoint.z))<=1;
     }
    }
    if(visible)held.push(history);
    layer.count=total;
   }
  }

  const at=t=>globalThis.frameAt(data.frames,t);
let night=true,carColor='graphite';
function finish(value){
 carColor=['red','blue'].includes(value)?value:'graphite';
 for(const mat of ego.userData.paint)mat.color.set(Number.isInteger(value)&&value>=0&&value<=0xffffff?value:carColor==='red'?0xe61625:carColor==='blue'?0x0064df:0x424c5b);
}
function appearance(value){
 night=value==='dark';roadColors();
 const stops=night?['#081632','#091329','#101f39','#172945','#192e4b']:['#e9edef','#e9edef','#e3e7ea','#d2d7dc','#cbd0d6'];
 const grad=bg.createLinearGradient(0,0,1024,0);
 [0,.18,.31,.42,.5,.58,.69,.82,1].forEach((u,i)=>grad.addColorStop(u,stops[Math.min(i,8-i)]));
 bg.fillStyle=grad;bg.fillRect(0,0,1024,4);surface.needsUpdate=true;
 scene.background.set(stops[0]);scene.fog.color.set(stops[0]);
 scene.fog.near=streetCamera?52:night?22:18;scene.fog.far=streetCamera?184:night?97:83;
 route.m.material.color.set(night?'#1776fa':'#1672f3');
 missing.m.material.color.set(night?'#c7a6ff':'#7542bb');
 for(const layer of [white,pastWhite,lanePreview])layer.m.material.color.set(night?'#c9ddfb':'#ffffff');
 edges.m.material.color.set(night?'#8a9fb7':'#78838e');

 sun.intensity=night?1.65:2.15;rim.intensity=night?1.65:1.35;
 renderer.toneMappingExposure=night?.81:1.05;
 for(const c of cues)for(const a of c.waves)for(const m of a)m.material.color.set(night?0x3cf6da:0x009b98);
}

// Keep the BMW ObjectType2 category separate from the illustrative body style.
// Geometry faces -Z. Position, reference-point offset and yaw come from the track.
function roadUser(o){
 const code=o[3],length=o[8],width=o[9],height=o[10];
 const kind=['Pedestrian','Cyclist','Motorbike / moped','Car','Truck / bus / van','Other vehicle'][code]||'Unknown';
 let shape=['pedestrian','cyclist','motorbike','car','truck','other'][code]||'unknown';
 if(code===4){
   if(length>=3&&length<6.3)shape='van';
   else if(length>=9.3&&height>=2.5&&height<3.65)shape='bus';
 }
 const dims={car:[4.57,1.85,1.43],other:[4.36,1.86,1.65],van:[5.48,2.03,2.23],
  truck:[8,2.48,3.46],bus:[11.9,2.54,3.2],cyclist:[1.81,.59,1.74],
  pedestrian:[.56,.5,1.76],motorbike:[2.13,.79,1.53],unknown:[1.25,1.1,.75]};
 const [L,W,H]=dims[shape];
 const fit=(x,d,lo=.86,hi=1.14)=>Number.isFinite(x)&&x>=lo*d&&x<=hi*d?x:d;
 const l=fit(length,L,code===4?.74:.84,code===4?1.59:1.18);
 const w=fit(width,W),h=fit(height,H,.86,1.12);
 const group=new THREE.Group();group.userData={kind,shape,size:{l,w,h}};
 const shadow=fleet.shade();shadow.scale.set(w/1.85,l/4.77,1);group.add(shadow);
 const parts=new Map();
 const pearl=0x8794a5,roof=0x96a3b3,glass=0x253447,rubber=0x1a2331,steel=0x657486,trim=0x455469,light=0xb3c2cf;
 function part(mat,g,x=0,y=0,z=0){
   if(!parts.has(mat))parts.set(mat,[]);
   if(x||y||z)g.translate(x,y,z);
   parts.get(mat).push(g);
 }
 function ball(mat,x,y,z,a,b,c){
   part(mat,new THREE.SphereGeometry(1,18,12).scale(a,b,c),x,y,z);
 }
 const vec=xyz=>new THREE.Vector3(...xyz);
 function link(mat,A,B,r,t=r,n=12){
   const a=vec(A),b=vec(B),dir=b.clone().sub(a);
   const g=new THREE.CylinderGeometry(t,r,dir.length(),n);
   g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),dir.normalize()));
   part(mat,g,...a.add(b).multiplyScalar(.5).toArray());
 }
 function limb(mat,a,b,r,t){link(mat,a,b,r,t);ball(mat,...a,r,r,r);ball(mat,...b,t,t,t)}
 // Horizontal sections [height, half-width, nose, tail, roundness].
 // Continuous normals roll the fenders into the hood and the glass into the roof.
 function skin(mat,rows,arches=[]){
  const pos=[],idx=[],N=56;
  for(const [y,r,front,back,n=3.5] of rows){
    const start=pos.length/3;
    for(let i=0;i<N;i++){
      const angle=i*2*Math.PI/N,a=Math.sin(angle),b=Math.cos(angle);
      const k=Math.pow(Math.abs(a)**n+Math.abs(b)**n,-1/n);
      let x=a*k*r,z=(front+back+(back-front)*b*k)/2;
      for(const [az,ar] of arches){
        const d=Math.hypot(z-az,y-ar)/(ar*1.1);
        if(d<1.1)x*=1-.115*Math.min(1,(1.1-d)*7);
      }
      pos.push(x,y,z);
      if(start){const j=start+i,m=start+(i+1)%N;idx.push(j-N,m-N,j,m-N,m,j)}
    }
  }
  const top=pos.length/3-N;
  for(let j=1;j<N-1;j++)idx.push(0,j+1,j,top,top+j,top+j+1);
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setIndex(idx);g.computeVertexNormals();part(mat,g);
 }
 function axle(z,r,x,thickness){
  for(const side of [-1,1]){
    const u=(x-thickness)*side,v=x*side;
    link(rubber,[u,r,z],[v,r,z],r,r,32);
    link(steel,[v,r,z],[v+side*.008,r,z],r*.66,r*.62,32);
  }
 }
 function sedanish(tall){
  const axles=[[-1.42,.332],[1.39,.332]];
  const belt=tall?.963:.865;
  skin(pearl,[
    [.145,.72,-1.99,2.02,4],[.19,.827,-2.13,2.12,4.6],[.275,.886,-2.235,2.18,4.8],
    [.43,.903,-2.285,2.26,4.5],[.57,.917,-2.276,2.283,4.35],
    [.68,.925,-2.226,2.269,4.6],[.752,.917,-2.077,2.244,4.5],
    [belt-.038,.897,-1.58,2.178,4],[belt,.874,-1.135,2.055,3.6],
    [belt+.026,.804,-1.005,1.91,3.1],[belt+.035,.71,-.91,1.72,3]
  ],axles);
  const end=tall?1.935:1.764;
  skin(glass,[
    [belt-.024,.866,-1.17,end,3.45],[belt+.05,.851,-1.04,end-.026,3.35],
    [belt+.17,.82,-.895,end-.144,3.24],
    [H-.177,.768,-.555,tall?1.63:1.305,3.25],
    [H-.11,.746,-.440,tall?1.55:1.179,3.32],
    [H-.074,.722,-.322,tall?1.478:1.089,3.32]
  ]);
  skin(roof,[[H-.096,.743,-.403,tall?1.543:1.132,3.3],
    [H-.056,.718,-.31,tall?1.45:1.042,3.4],[H-.026,.658,-.205,tall?1.37:.93,3.2],
    [H-.007,.51,.02,tall?1.245:.803,2.85],[H,.3,.154,tall?1.08:.663,2.5]]);
  for(const [z,r] of axles)axle(z,r,.927,.185);
  for(const s of [-1,1]){
   // Muted, unlit accents. A track does not report other vehicles' brake lights.
   limb(trim,[s*.412,.69,2.25],[s*.68,.713,2.119],.023,.033);
   limb(trim,[s*.68,.713,2.119],[s*.819,.742,1.925],.033,.018);
   limb(light,[s*.45,.637,-2.228],[s*.697,.655,-2.111],.018,.026);
  }
 }
 function large(){
  const r=shape==='van'?.36:.46,front=-L/2,rear=L/2,half=W/2;
  const axles=shape==='bus'?[front+2.33,rear-3.04]:shape==='truck'?[front+1.32,rear-2.05,rear-.98]:[front+.94,rear-1.02];
  const arches=axles.map(z=>[z,r]);
  // Slightly crowned, radiused extrusions for the upright coach and freight bodies.
  function block(color,a,b,low,high,x,bevel,n=9){
    const d=Math.min(bevel,.45*(high-low));
    skin(color,[[low,x-d,a+d,b-d,n],[low+.27*d,x-.27*d,a+.27*d,b-.27*d,n],
     [low+d,x,a,b,n],[high-d,x,a,b,n],[high-.27*d,x-.27*d,a+.27*d,b-.27*d,n],
     [high,x-d,a+d,b-d,n],[high+.012,x*.77,a+.19,b-.19,n]],low<.6?arches:[]);
  }
  if(shape==='truck'){
    block(trim,front+.21,rear-.12,.38,.94,half-.16,.12);
    block(pearl,front+2.52,rear,1,H,half,.125,13);
    block(steel,rear-.19,rear+.007,.65,.798,half-.1,.046);
    block(pearl,front,front+2.43,.31,1.49,half-.04,.18,5.8);
    skin(glass,[[1.41,half-.088,front+.052,front+2.36,5.3],[2.36,half-.138,front+.25,front+2.33,5.3],[2.53,half-.16,front+.34,front+2.3,5.3]]);
    skin(roof,[[2.46,half-.14,front+.29,front+2.34,5.4],[2.63,half-.15,front+.39,front+2.34,5.2],
      [2.9,half-.23,front+.84,front+2.33,4.9],[3.12,half-.32,front+1.51,front+2.3,4.3]]);
  }else if(shape==='bus'){
    block(pearl,front,rear,.22,1.51,half,.14,14);
    block(glass,front+.029,rear-.046,1.425,H-.233,half-.026,.064,14);
    block(roof,front+.074,rear-.087,H-.28,H,half-.054,.118,13);
    for(const s of [-1,1])for(let z=front+1.95;z<rear-1;z+=1.57)
     link(trim,[s*(half-.031),1.47,z],[s*(half-.031),H-.25,z],.032);
    block(pearl,-2,1.7,H-.015,H+.07,.73,.06);
  }else{
    skin(pearl,[[.19,.84,front+.27,rear-.18,5],[.31,.96,front+.04,rear-.053,5.4],
     [.73,1.008,front,rear,5.7],[.98,1.015,front+.22,rear,6],[1.13,1.003,front+.62,rear,6],
     [1.95,.948,front+1.292,rear-.034,6],[2.144,.928,front+1.475,rear-.067,6],
     [2.21,.855,front+1.61,rear-.16,6],[H,.65,front+1.84,rear-.33,5]],arches);
    skin(glass,[[1.109,1.012,front+.537,front+2.48,5],[1.23,1.009,front+.638,front+2.49,5],
      [1.94,.956,front+1.23,front+2.45,5],[2.026,.947,front+1.336,front+2.415,5]]);
    skin(glass,[[1.18,.742,rear-.41,rear+.012,4.2],[1.224,.802,rear-.41,rear+.012,4.2],[1.937,.762,rear-.43,rear-.015,4.2],[2.002,.723,rear-.43,rear-.029,4.2]]);
  }
  axles.forEach(z=>axle(z,r,half+.004,.227));
 }
 function walk(){
   ball(roof,0,1.626,-.049,.112,.134,.117);
   link(pearl,[0,1.39,.006],[0,1.565,-.04],.081,.068);
   skin(pearl,[[.897,.142,-.086,.131,2.1],[1.067,.137,-.087,.104,2.2],
     [1.265,.182,-.147,.109,2.3],[1.373,.205,-.154,.084,2.4],[1.435,.183,-.133,.061,2.2],
     [1.484,.076,-.097,.041,2.15]]);
   ball(pearl,0,.927,.025,.167,.137,.127);
   for(const s of [-1,1]){
     const arm=[s*.181,1.39,-.034],elbow=[s*.214,1.106,.133*s],wrist=[s*.195,.852,-.112+.213*s];
     limb(roof,arm,elbow,.072,.052);limb(roof,elbow,wrist,.054,.04);ball(roof,...wrist,.045,.067,.045);
     const hip=[s*.086,.913,.025],knee=[s*.093,.506,-.056-.132*s],foot=[s*.103,s===1?.096:.143,.02-.247*s];
     limb(steel,hip,knee,.086,.068);limb(steel,knee,foot,.068,.044);
     ball(trim,foot[0],foot[1]-.041,foot[2]-.052,.065,.055,.133);
   }
 }
 function rider(moto){
   const wheel=moto?.317:.335,fork=moto?-.725:-.559,rear=moto?.7:.56;
   for(const z of [fork,rear]){
     const tread=moto?.095:.031;
     part(rubber,new THREE.TorusGeometry(wheel-tread,tread,10,40).rotateY(Math.PI/2),0,wheel,z);
     if(moto)link(steel,[-.064,wheel,z],[.064,wheel,z],.166,.166,24);
     else for(let i=0;i<4;i++){
       const y=.306*Math.cos(i*Math.PI/4),d=.306*Math.sin(i*Math.PI/4);
       link(steel,[0,wheel-y,z-d],[0,wheel+y,z+d],.007);
     }
   }
   const front=[0,.754,moto?-.43:-.355],pedal=[0,.311,.054],seat=[0,moto?.777:.89,.207],ax=[0,wheel,rear];
   const tube=moto?.067:.027;
   for(const [a,b] of [[front,[0,wheel,fork]],[front,pedal],[front,seat],[pedal,seat],[seat,ax],[pedal,ax]])
      link(steel,a,b,tube);
   if(moto){
     link(trim,[0,.734,-.485],[0,.98,-.435],.066,.038);
     link(steel,[0,.395,.0],[0,.319,.507],.092,.061);
   }
   ball(trim,...seat,moto?.18:.098,.06,moto?.369:.149);
   if(moto){
     ball(pearl,0,.747,-.213,.203,.18,.324);ball(steel,0,.483,-.043,.187,.201,.274);
     ball(pearl,0,.782,-.573,.205,.176,.185);ball(glass,0,.896,-.565,.163,.116,.148);
     ball(pearl,0,.719,.56,.146,.085,.276);
   }
   const hip=[0,seat[1]+.09,.189],chest=[0,moto?1.17:1.355,moto?-.078:-.14];
   link(roof,hip,chest,.129,.157);
   ball(roof,...chest,.199,.181,.185);ball(steel,...hip,.149,.127,.155);
   link(pearl,chest,[0,H-.163,chest[2]-.125],.102,.089);
   ball(moto?glass:pearl,0,H-.151,chest[2]-.166,moto?.151:.11,.144,moto?.158:.118);
   ball(roof,0,H-.087,chest[2]-.152,moto?.164:.138,.088,.177);
   const handle=moto?.34:.257;
   link(steel,[-handle,1,front[2]],[handle,1,front[2]],.024);link(steel,front,[0,1,front[2]],.029);
   for(const s of [-1,1]){
     const elbow=[s*.229,chest[1]-.21,chest[2]-.072],knee=[s*(moto?.219:.148),moto?.604:.726+.116*s,-.172];
     const shoe=[s*(moto?.22:.141),moto?.333:.347+.121*s,.057-.082*s];
     limb(roof,[s*.153,chest[1],chest[2]],elbow,.076,.059);limb(roof,elbow,[s*handle,1,front[2]],.056,.045);
     limb(steel,[s*.084,hip[1],hip[2]],knee,.094,.076);limb(steel,knee,shoe,.073,.044);
     ball(trim,...shoe,.058,.05,.116);
   }
 }
 if(shape==='car'||shape==='other')sedanish(shape==='other');
 else if(code===4)large();
 else if(code===0)walk();
 else if(code===1||code===2)rider(code===2);
 else part(steel,new THREE.TorusGeometry(.417,.057,12,40).rotateX(Math.PI/2).scale(W,1,L),0,.092,0);
 // Batch all parts of a given finish into one draw call, including the spokes.
 for(const [color,pieces] of parts){
   const count=pieces.reduce((n,g)=>n+g.attributes.position.count,0);
   const position=new Float32Array(count*3),normal=new Float32Array(count*3),indices=[];
   let offset=0;
   for(const g of pieces){
     position.set(g.attributes.position.array,offset*3);normal.set(g.attributes.normal.array,offset*3);
     for(const index of g.index.array)indices.push(index+offset);
     offset+=g.attributes.position.count;g.dispose();
   }
   const geom=new THREE.BufferGeometry();
   geom.setAttribute('position',new THREE.BufferAttribute(position,3));geom.setAttribute('normal',new THREE.BufferAttribute(normal,3));geom.setIndex(indices);
   const mat=new THREE.MeshStandardMaterial({color,roughness:color===glass?.41:.72,metalness:.086,envMapIntensity:color===glass?.21:.27});
   const mesh=new THREE.Mesh(geom,mat);mesh.scale.set(w/W,h/H,l/L);group.add(mesh);
 }
 return group;
}

  function updateSigns(t){
    const state=globalThis.BVTrafficSigns.at(data,t,options.speedUnit?.());lastSigns=state;const active=new Set();
    // A late report must not resurrect a sign already passed on this run.
    const seen=smoothed?state.camera.filter(s=>s.kind!=='stop'||
      !prepared.stopMap.reports.has(Math.round((t-s.age)*1e6)+':'+s.key.split(':')[0])):state.camera;
    const visuals=smoothed&&positioned?seen.concat(projectedStops(prepared.stopMap,positioned,t)):seen;
    for(const s of visuals){
      if(!s.position||s.position.x< -6||s.position.x>150||s.opacity<=0)continue;
      active.add(s.key);let actor=signActors.get(s.key);
      if(!actor){
        const image=stage.ownerDocument.createElement('canvas');image.width=128;image.height=128;
        globalThis.BVTrafficSigns.draw(image.getContext('2d'),s,0,0,128);
        const texture=new THREE.CanvasTexture(image);texture.colorSpace=THREE.SRGBColorSpace;signTextures.add(texture);
        actor=new THREE.Group();actor.userData.texture=texture;actor.userData.kind=s.kind;
        const board=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,toneMapped:false,depthWrite:false}));
        board.userData.sharedGeometry=true;board.scale.set(1.5,1.5,1);board.position.y=s.position.z;
        const height=Math.max(.3,s.position.z-.6),pole=new THREE.Mesh(new THREE.CylinderGeometry(.035,.035,1,6),new THREE.MeshBasicMaterial({color:'#7f8995',transparent:true,toneMapped:false}));pole.scale.y=height;pole.position.y=height/2;actor.userData.pole=pole;actor.userData.board=board;
        actor.add(pole,board);(s.anchor?scene:rig).add(actor);signActors.set(s.key,actor);
      }
      actor.userData.anchor=s.anchor;
      if(s.anchor){
        const q=positioned?.navigation&&geo.navigation.at(positioned.id,s.anchor.station);
        actor.position.set(-s.anchor.worldY-(q?.north||0),0,-s.anchor.worldX-(q?.east||0));
      }
      else actor.position.set(-s.position.y,0,-s.position.x);
      const height=Math.max(.3,s.position.z-.6);actor.userData.pole.scale.y=height;actor.userData.pole.position.y=height/2;actor.userData.board.position.y=s.position.z;
      actor.traverse(node=>{if(node.material)node.material.opacity=s.opacity;});
    }
    for(const [key,actor] of signActors)if(!active.has(key)){actor.removeFromParent();actor.userData.texture.dispose();signTextures.delete(actor.userData.texture);release(actor);signActors.delete(key);}
  }
  // Build all lane and route strips once. Only the camera rig and the
  // progress uniform move. Distance along the drive fixes the dash phase.
  const world=prepared.world,progress={value:0};
  let geo=options.geo||{matches:[],adjusted:prepared.overview.streets,feature:p=>p};
  let mapped=!!options.geo;
  let neighbourhood=makeNeighbourhood(THREE,geo.area,geo.navigation?.widths);
  scene.add(neighbourhood);
  function positionNeighbourhood(t){
    const p=mapped&&positioned&&estimatesEnabled&&geo.area&&geo.at(t);
    const n=p&&prepared.overview.nodes[p.nodeIndex];
    neighbourhood.visible=!!n&&n.run===positioned.id;
    // All Advanced geometry, including the route, is in map metres.
    // The neighbourhood has a fixed origin independent of playback time.
    if(geo.navigation&&!positioned?.navigation)neighbourhood.visible=false;
  }
  const useMap=()=>mapped&&smoothed&&estimatesEnabled&&(!!geo.navigation||geo.matches.length>0||geo.lanes?.length>0);
  const palette={
    // Hide the generic basemap fill under the fitted roadway. Otherwise
    // its narrower width appears as a second road following the vehicle.
    asphalt:['#2a4965','#b5cbd8',1,.0004],
    verge:['#72c2d3','#357781',.78,.012],
    divide:['#68bac9','#357781',.59,.013],
    guide:['#8fe1e3','#247384',.83,.014],
    route:['#1776fa','#1672f3',.96,.005],
    pavement:['#354f71','#aebdce',.37,.001],
    curb:['#b0c5df','#52657d',.77,.016],
    shoulder:['#000b22','#8494a5',.49,.010],
    edge:['#8a9fb7','#687888',.67,.016],
    white:['#c9ddfb','#ffffff',.96,.022],
    yellow:['#efbc59','#d69924',.96,.022],
    inferred:['#c5a5ff','#7442b7',.92,.033]
  };
  const buildRoads=()=>world.routes.map((r,id)=>{
    const group=new THREE.Group(),batches={},totals={route:0,edge:0,white:0,yellow:0,inferred:0};
    scene.add(group);group.visible=false;
    let layer='base';
    function ribbon(kind,x,y,s,width,offset=0,period=0,ink=0,fadeStart=0,fadeEnd=0,channel=null,sections=null){
      if(s.length<2)return;
      const batch=batches[layer+'_'+kind]??={xyz:[],station:[],alpha:[]};
      const z=palette[kind][3];
      function cross(i){
        if(sections){
          const q=sections[i];
          return [-q[7],-q[6],-q[5],-q[4]];
        }
        const a=Math.max(0,i-1),b=Math.min(s.length-1,i+1);
        const dx=x[b]-x[a],dy=y[b]-y[a],d=Math.hypot(dx,dy)||1;
        const half=(Array.isArray(width)?width[i]:width)/2;
        const right=(v)=>[-y[i]-dx*v/d,-x[i]+dy*v/d];
        return [...right(offset-half),...right(offset+half)];
      }
      let prev=cross(0);
      for(let i=1;i<s.length;i++){
        const curr=cross(i),lo=s[i-1],hi=s[i];
        function put(t,k){
          const u=clamp((t-lo)/(hi-lo),0,1);
          batch.xyz.push(lerp(prev[k],curr[k],u),z,lerp(prev[k+1],curr[k+1],u));
          batch.station.push(channel?lerp(channel[i-1][2],channel[i][2],clamp((t-lo)/(hi-lo),0,1)):t);
          const fade=fadeStart?clamp((t-s[0])/fadeStart,0,1):1;
          const opacity=fadeEnd?Math.min(fade,clamp((s.at(-1)-t)/fadeEnd,0,1)):fade;
          const outer=kind==='shoulder'&&(offset>0?k===2:k===0);
          batch.alpha.push(outer?0:opacity);
        }
        function strip(a,b){
          if(b-a<.00001)return;
          put(a,0);put(a,2);put(b,0);put(a,2);put(b,2);put(b,0);
          if(layer!=='sample'&&layer!=='aligned'&&layer!=='travel')totals[kind]=(totals[kind]||0)+1;
        }
        if(period){
          for(let a=period*Math.floor(lo/period);a<hi;a+=period)strip(Math.max(a,lo),Math.min(a+ink,hi));
        }else strip(lo,hi);
        prev=curr;
      }
    }
    ribbon('route',r.x,r.y,r.s,1.94);
    if(geo.navigation){
      layer='travel';
      ribbon('route',r.x,r.y,r.s,1.55);
    }
    // Use the same world transform and distance fade as the recorded lines.
    // This is a separate layer, never baked into the recorded road.
    layer='network';
    for(const {run,ink,path,joinedStart,joinedEnd,period,painted} of geo.navigation?.lanes||geo.lanes||[]){
      if(id!==run)continue;
      const width=ink==='asphalt'?path.map(p=>p[3]):ink==='divide'?.19:ink==='verge'?.115:.145;
      const fade=Math.min(5,(path.at(-1)[2]-path[0][2])*.23);
      ribbon(ink,path.map(p=>p[0]),path.map(p=>p[1]),path.map(p=>p[2]),width,0,ink==='guide'?(period??8):0,painted??3,joinedStart?0:fade,joinedEnd?0:fade,
        null,ink==='asphalt'&&path[0].length>=8?path:null);
    }
    for(const [mode,rows] of [['base',world.overview.paths],['aligned',geo.navigation?.paths||geo.fusion?.paths||[]]])for(const path of rows){
      if(path.run!==id)continue;
      layer=path.originalOnly?'sample':mode;
      const x=[],y=[];for(let j=0;j<path.pts.length;j+=2){x.push(path.pts[j]);y.push(path.pts[j+1])}
      const {dist,style,type,color}=path;
      if(path.repair){
        const double=[5,6,7,8].includes(style);
        for(const off of double?[-.107,.107]:[0]){
          const dashed=style===1||style===5||style===7&&off<0||style===8&&off>0;
          ribbon('verge',x,y,dist,double?.105:.13,off,dashed?9:style===3?2:0,dashed?(path.dash??3.75):.57);
        }
      }
      else if(type==='edge'){
        const side=path.slot===4?1:-1;
        // A fixed feathered verge stops where the recorded curb ends.
        ribbon('shoulder',x,y,dist,1.5,side*.80,0,0,1.9,1.9);
        ribbon('edge',x,y,dist,.109,0,0,0,path.fadeStart?.85:0,path.fadeEnd?.85:0);
      }
      else if(type==='seam'){
        if(path.slot<4&&style===6)for(const off of [-.107,.107])ribbon('inferred',x,y,dist,.105,off);
        else ribbon('inferred',x,y,dist,path.slot<4?.143:.109);
      }
      else if(type!=='paint')ribbon('inferred',x,y,dist,.138,0,1.9,1.13);
      else{
        const kind=color===2?'yellow':'white',double=[5,6,7,8].includes(style);
        for(const offset of double?[-.107,.107]:[0]){
          const dashed=style===1||style===5||style===7&&offset<0||style===8&&offset>0;
          ribbon(kind,x,y,dist,double?.105:.143,offset,dashed?9:style===3?2:0,dashed?(path.dash??3.75):.57);
        }
      }
    }
    for(const [name,list] of [['street',world.overview.streets],['mapped',geo.matches.length||geo.navigation?geo.adjusted:[]]])for(const road of list){
      layer=name;
      if(road.id!==id)continue;
      const outline=[];
      for(const i of [0,1,3,2]){
        const {side,direction,path}=road.arms[i];
        const x=[],y=[],length=[];let u=road.near-50;
        for(const [a,b,s] of path){
          if(x.length)u+=Math.hypot(a-x.at(-1),b-y.at(-1));
          length.push(u);x.push(a);y.push(b);
        }
        // Corner returns connect continuously to the two transverse edges.
        // Give the outer side of each curb a soft shadow, fading at range.
        ribbon('shoulder',x,y,length,1.50,.81*side*direction,0,0,1.2,14,path);
        ribbon('curb',x,y,length,.123,0,0,0,0,14,path);
        const vertices=path.map(([x,y,s],j)=>[x,y,s,
           Math.min(1,(s-road.lo)/12,(road.hi-s)/12,(length.at(-1)-length[j])/14)]);
        outline.push(...(i===1||i===2?vertices.reverse():vertices));
      }
      const v=outline.map(p=>new THREE.Vector2(p[0],p[1]));
      const pavement=batches[layer+'_pavement']??={xyz:[],station:[],alpha:[]};
      for(const face of THREE.ShapeUtils.triangulateShape(v,[]))for(const index of face){
        const [x,y,s,alpha]=outline[index];
        pavement.xyz.push(-y,.001,-x);pavement.station.push(s);pavement.alpha.push(alpha);
      }
    }

    for(const [key,batch] of Object.entries(batches)){
      const [mode,kind]=key.split('_');
      if(!batch.xyz.length)continue;
      if(geo.navigation&&['travel','network','aligned','mapped'].includes(mode)){
        // Bake each vertex at its own station. Moving the entire network
        // by the offset at the car would make the next intersection slide.
        let previous,shift;
        for(let j=0;j<batch.station.length;j++){
          const s=batch.station[j];
          if(s!==previous){shift=geo.navigation.at(id,s);previous=s}
          if(!shift){
            const triangle=j-j%3;
            batch.alpha.fill(0,triangle,triangle+3);
            continue;
          }
          batch.xyz[j*3]-=shift.north;
          batch.xyz[j*3+2]-=shift.east;
        }
      }
      const geometry=new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(batch.xyz,3));
      geometry.setAttribute('edgeAlpha',new THREE.Float32BufferAttribute(batch.alpha,1));
      geometry.setAttribute('chainage',new THREE.Float32BufferAttribute(batch.station,1));
      const material=new THREE.MeshBasicMaterial({color:palette[kind][0],transparent:true,opacity:palette[kind][2],side:THREE.DoubleSide,depthWrite:false,toneMapped:false});
      // Suppress a repeat visit to the same intersection on loops. Keep
      // the whole visible stretch at full opacity ahead of the car.
      const blue=kind==='route';
      material.customProgramCacheKey=()=>blue?'route-progress':'fixed-marking';
      material.onBeforeCompile=p=>{
        p.uniforms.roadProgress=progress;
        p.vertexShader='attribute float edgeAlpha; varying float edgeFade; attribute float chainage; varying float along;\n'+p.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nalong=chainage;edgeFade=edgeAlpha;');
        const alpha=blue?'smoothstep(.15,2.4,distanceAhead)':'smoothstep(-78.,-48.,distanceAhead)';
        p.fragmentShader='uniform float roadProgress; varying float along;varying float edgeFade;\n'+p.fragmentShader.replace('#include <fog_fragment>',
          'float distanceAhead=along-roadProgress;gl_FragColor.a*=edgeFade*'+alpha+'*(1.-smoothstep(125.,170.,distanceAhead));\n#include <fog_fragment>');
      };
      const m=new THREE.Mesh(geometry,material);m.name=mode==='base'?kind:key;m.userData.roadLayer=mode;m.userData.ink=kind;
      m.renderOrder=kind==='asphalt'?-9:mode==='network'?-6:kind==='pavement'?-7:blue?-5:kind==='shoulder'?-4:kind==='edge'?-3:kind==='inferred'?-1:-2;
      m.matrixAutoUpdate=false;group.add(m);
    }
    return {group,totals};
  });
  let staticRoads=buildRoads();
  function roadColors(){
    tintNeighbourhood(neighbourhood,night);
    for(const {group} of staticRoads)for(const m of group.children)m.material.color.set(palette[m.userData.ink][night?0:1]);
  }
  let positioned=null;
  function placeCar(i,t,on){
    const pair=on&&world.indices[i],id=pair?pair[0]:-1,r=world.routes[id];
    if(positioned&&positioned.id!==id)staticRoads[positioned.id].group.visible=false;
    positioned=null;
    follow.rotation.y=0;follow.position.set(0,0,0);
    if(!r||r.s.length<2){rig.position.set(0,0,0);rig.rotation.y=0;return}
    const {group,totals}=staticRoads[id];group.visible=true;
    const next=world.indices[i+1],dt=next?data.frames[i+1].t-data.frames[i].t:0;
    const phase=next?.[0]===id&&dt>0&&dt<=.35?clamp((t-data.frames[i].t)/dt,0,1):0;
    const s=clamp(lerp(pair[1],next?.[1]??pair[1],phase),0,r.s.at(-1));
    const j=clamp(Math.floor(s/world.step),0,r.s.length-2);
    const f=clamp((s-r.s[j])/(r.s[j+1]-r.s[j]),0,1);
    const at=a=>lerp(a[j],a[j+1],f),x=at(r.x),y=at(r.y),heading=at(r.a);
    const nav=useMap()&&geo.navigation&&geo.at(t)?.run===id?geo.navigation.at(id,s):null;
    const applied=useMap()&&(!geo.navigation||!!nav);
    for(const m of group.children){
      const {roadLayer,ink}=m.userData;
      m.visible=roadLayer==='travel'?!!nav:
        roadLayer==='aligned'?applied&&(!!geo.fusion||!!nav):
        roadLayer==='base'&&ink==='route'?!nav:
        roadLayer==='base'&&applied&&(geo.fusion||nav)?false:
        roadLayer==='sample'?!estimatesEnabled&&ink!=='inferred':
        roadLayer==='street'?estimatesEnabled&&!applied:
        (roadLayer==='mapped'||roadLayer==='network')?applied:ink==='inferred'?estimatesEnabled:true;
    }
    rig.position.set(-y-(nav?.north||0),0,-x-(nav?.east||0));
    rig.rotation.y=heading;progress.value=s;
    positioned={id,s,x,y,heading,length:r.s.at(-1),totals};
    if(nav){
      positioned.navigation={x:x+nav.east,y:y+nav.north};
      if(view!=='overhead'){
        // Follow recorded yaw on bends. While crossing a parallel lane
        // keep the view aligned with the through road. Only the camera
        // receives this correction. The vehicle and actors retain their yaw.
        const sample=k=>{
          const u=clamp(k,0,r.s.length-1),i=Math.floor(u),j=Math.min(i+1,r.s.length-1);
          return lerp(r.a[i],r.a[j],u-i);
        };
        let lateral=0,forward=0;
        for(let d=-20;d<=24;d+=2){
          const angle=sample((s+d)/world.step)-heading;
          const weight=Math.exp(-.5*((d-2)/10)**2);
          lateral+=weight*Math.sin(angle);forward+=weight*Math.cos(angle);
        }
        const yaw=clamp(Math.atan2(lateral,forward),-.4,.4)*.82;
        const approach=view==='perspective'&&geo.navigation.approach?.(id,s,x,y);
        const error=approach?approach.bearing-heading-yaw:0;
        follow.rotation.y=yaw+(approach?approach.weight*Math.atan2(Math.sin(error),Math.cos(error)):0);
        if(approach){
          const {east,north}=approach,c=Math.cos(heading),sn=Math.sin(heading);
          follow.position.set(east*sn-north*c,0,-east*c-north*sn);
        }
        positioned.navigation.yaw=heading+follow.rotation.y;
      }
    }
    // The chase camera can pan across several lanes at long range even
    // when every actor holds its lane. Fade into the same road bearing.
    const merge=view==='perspective'&&prepared.vehicles.mergeAt(i,t);
    if(merge){
      const error=merge.angle-heading-follow.rotation.y;
      follow.rotation.y+=merge.weight*Math.atan2(Math.sin(error),Math.cos(error));
      if(nav)positioned.navigation.yaw=heading+follow.rotation.y;
    }
    if(!estimatesEnabled)return;
    const states=world.status[id],k=Math.round(s/world.step);
    const site=useMap()?geo.feature(world.context[id][k]):world.context[id][k];
    if(site)positioned.context={kind:site.kind,label:site.label,reason:site.reason,side:site.side};
    const turnAt=world.nextTurn[id][k];
    if(Number.isFinite(turnAt)&&turnAt>s+.25)positioned.upcomingTurn=turnAt-s;
    const extra=states[Math.min(k,states.length-1)]||[];
    const changes=useMap()&&geo.fusion?.changes;
    shownEstimates=extra.filter(e=>e.source!=='turn'&&!(changes&&changes.some(c=>
      c.run===id&&c.kind==='opening'&&e.slot===c.slot&&s>=c.from&&s<=c.to)));
    const guide=extra.find(e=>e.source==='turn');
    if(guide){
      const turn=world.overview.sections.find(q=>t>=q.start-.2&&t<=q.end+2);
      turnEstimate={width:2*Math.abs(guide.y),turn:turn?.turn,source:'turn'};
    }
  }
  function roadState(){
    if(!positioned)return null;
    return {...positioned,mapOrigin:neighbourhood.position.toArray(),meshes:staticRoads[positioned.id].group.children.map(m=>[m.name,m.geometry.id,m.geometry.attributes.position.version,m.visible])};
  }

  // Keep the map out of the WebGL stage and offscreen exports. Its own
  // viewport can be resized, panned and hidden independently of Drive.
  const mapStage=options.mapStage;
  let map=null,mapSource,mapEnabled=false;
  let mapLayers={drive:true,gps:true,layer:'roads',images:[]};
  const mapTab=mapStage?.ownerDocument.querySelector('[aria-controls="mapPreview"]');
  let selected=mapTab?.getAttribute('aria-pressed')==='true';
  const visibility=mapTab&&new MutationObserver(()=>{
    const next=mapTab.getAttribute('aria-pressed')==='true';
    if(selected===next)return;
    selected=next;
    if(!disposed&&selected)drawMap();
  });
  cleanupVisibility=visibility;
  if(mapTab)visibility.observe(mapTab,{attributes:true,attributeFilter:['aria-pressed']});
  function drawMap(){
    if(!mapEnabled||mapTab&&!selected||!mapStage?.clientWidth||!mapStage.clientHeight)return;
    const source=mapped&&geo.trace?geo:null;
    if(!map||source!==mapSource){
      map?.dispose();
      map=makeMap(mapStage,prepared.overview,options.seek,source,data,options.streetMap);
      mapSource=source;
      map.toggle(true);
    }
    const dpr=Math.min(2,window.devicePixelRatio||1);
    map.draw(time,night,smoothed&&estimatesEnabled,actors,Math.round(mapStage.clientWidth*dpr),Math.round(mapStage.clientHeight*dpr),mapLayers);
  }
  function showRoadMap(on,layers){
    if(layers)mapLayers=layers;
    mapEnabled=on;
    map?.toggle(on);
    drawMap();
  }
  // Replace only the static road geometry. The clock, tracked objects, sign
  // anchors and recording frame indices remain unchanged on a mode switch.
  let mapHadGeometry=!!(geo.navigation||geo.matches.length||geo.lanes?.length);
  function setContext(next) {
    if(disposed)return;
    if(next!==geo){
      const replacement=makeNeighbourhood(THREE,next.area,next.navigation?.widths);
      scene.remove(neighbourhood);release(neighbourhood);
      neighbourhood=replacement;scene.add(neighbourhood);
      tintNeighbourhood(neighbourhood,night);
      geo=next;
      if(geo.navigation||geo.matches.length||geo.lanes?.length||mapHadGeometry){
        mapHadGeometry=!!(geo.navigation||geo.matches.length||geo.lanes?.length);
        const replaced=staticRoads;
        staticRoads=buildRoads();
        for(const {group} of replaced){scene.remove(group);release(group)}
        positioned=null;
        roadColors();
      }
    }
    mapped=true;
    setTime(time);
  }
  function renderScene(){
    renderer.render(scene,camera);
    drawMap();
  }
  function resize() {if(disposed)return;const w=stage.clientWidth,h=stage.clientHeight;if(!w||!h)return;renderer.setSize(w,h,false);camera.aspect=w/h;positionCamera();renderScene();}
  const observer=new ResizeObserver(resize);cleanupObserver=observer;observer.observe(stage);if(mapStage)observer.observe(mapStage);
  const lost=e=>{e.preventDefault();onFailure?.('The 3D view is unavailable on this device. Video playback is still available.');};canvas.addEventListener('webglcontextlost',lost);
  function setTime(t){
    if(disposed)return;
    time=t;
    const f=at(t);lastFrame=f;
    const frameIndex=f?globalThis.perceptionFrameIndex(data.frames,f.t):-1;
    const lift=f&&view==='overhead'?prepared.lift[frameIndex]:0;


    const studio=view==='front'||view==='quarter';
    for(const layer of roadMeshes)layer.m.visible=!studio&&!smoothed;
    for(const target of roadMeshes)target.count=0;
    shownEstimates=[];held=[];activeRoad=null;turnEstimate=null;
    placeCar(frameIndex,t,smoothed&&!studio);
    positionNeighbourhood(t);
    const cityView=!!(mapped&&smoothed&&estimatesEnabled&&geo.area?.lines.length);
    if(cityView!==streetCamera){
      streetCamera=cityView;positionCamera();
      scene.fog.near=cityView?52:night?22:18;scene.fog.far=cityView?184:night?97:83;
    }
    let zoom=0,offset=0;
    if(view==='overhead'&&positioned&&estimatesEnabled){
      for(const street of (useMap()?geo.adjusted:world.overview.streets)){
        if(street.id!==positioned.id)continue;
        const delta=(street.near+street.far)/2-positioned.s;
        const u=clamp(Math.min((40-delta)/20,(delta+31)/23),0,1);
        const weight=u*u*(3-2*u);
        if(weight>zoom){zoom=weight;offset=weight*clamp(.52*delta-.8,-3.8,8.4)}
      }
    }
    if(lift!==turnView||zoom!==crossZoom||offset!==crossOffset){
      turnView=lift;crossZoom=zoom;crossOffset=offset;positionCamera();
    }
    rig.updateMatrixWorld(true);
    const active=new Set();
    if(f) {
      const i=frameIndex;
      activeRoad=lookupRoad(i,t);
      if(!studio&&!smoothed)restoreRoad(activeRoad);
      const objectTime = f.objectT ?? f.t;
      let next,nextIndex;
      if (f.o.length) {
        for (let i = globalThis.perceptionFrameIndex(data.frames, f.t) + 1; i < data.frames.length; i++) {
          const candidate = data.frames[i];
          if (candidate.t - objectTime > .35) break;
          if ((candidate.objectT ?? candidate.t) > objectTime) { next = candidate;nextIndex=i; break; }
        }
      }
      const u = next ? clamp((t - objectTime) / ((next.objectT ?? next.t) - objectTime), 0, 1) : 0;
      for(const o of f.o) {
        if(o[1]>150 || (o[6]!==null&&o[6]<30))continue;
        const fitted=smoothed&&prepared.vehicles.at(o,objectTime,t,positioned,geo.navigation);
        if(fitted&&fitted.opacity<=.01)continue;
        const key=fitted?fitted.key:o[0]+':'+o[3];active.add(key);let actor=actors.get(key);
        if(!actor){actor=roadUser(fitted?fitted.model:o);actors.set(key,actor);rig.add(actor);}
        if(fitted){
          actor.position.set(-fitted.y,0,-fitted.x);actor.rotation.y=fitted.heading;
          Object.assign(actor.userData,{world:fitted.world,motion:motion.at(t,o,f.v).direction,track:o[0],ref:fitted.ref,reported:o[7]});
          if((actor.userData.opacity??1)!==fitted.opacity){
            actor.userData.opacity=fitted.opacity;
            for(const {material} of actor.children){
              material.userData.baseOpacity??=material.opacity;
              material.userData.baseTransparent??=material.transparent;
              material.opacity=material.userData.baseOpacity*fitted.opacity;
              const transparent=material.userData.baseTransparent||fitted.opacity<1;
              if(transparent!==material.transparent){material.transparent=transparent;material.needsUpdate=true;}
            }
          }
          continue;
        }
        const target=next?.o.find(p=>p[0]===o[0]&&p[3]===o[3]&&Math.hypot(p[1]-o[1],p[2]-o[2])<12);
        const direction=motion.at(t,o,f.v),heading=direction.heading;
        const reference=row=>smoothed?(row===o?prepared.refs[i][f.o.indexOf(row)]:prepared.refs[nextIndex][next.o.indexOf(row)])??row[7]:row[7];
        const center=row=>{
          const r=reference(row),length=row[8]||actor.userData.size.l,width=row[9]||actor.userData.size.w;
          const dx=[0,1,2].includes(r)?-length/2:[4,5,6].includes(r)?length/2:0;
          const dy=[0,6,7].includes(r)?-width/2:[2,3,4].includes(r)?width/2:0;
          return {x:row[1]+dx*Math.cos(heading)-dy*Math.sin(heading),y:row[2]+dx*Math.sin(heading)+dy*Math.cos(heading)};
        };
        const a=center(o),b=target?center(target):a;
        actor.position.set(-lerp(a.y,b.y,u),0,-lerp(a.x,b.x,u));actor.rotation.y=heading;
        Object.assign(actor.userData,{motion:direction.direction,track:o[0],ref:reference(o),reported:o[7]});
      }
    }
    for(const [id,actor] of actors)if(!active.has(id)){rig.remove(actor);release(actor);actors.delete(id);}
    refreshLamps(t);
    for(const target of roadMeshes){
      const geometry=target.m.geometry;
      geometry.setDrawRange(0,target.count*6);
      if(target.count){
        const position=geometry.attributes.position;
        position.clearUpdateRanges();
        position.addUpdateRange(0,target.count*18);
        position.needsUpdate=true;
      }
    }
    refreshSensors(t);updateSigns(t);
    for(const visual of [...actors.values(),...signActors.values()])visual.visible=!studio;
    if(studio)for(const c of cues){c.warning.visible=false;c.sonar.visible=false}
    for(const c of cues)for(const item of c.mirror.children)if(item.userData.lampGlow)item.visible=!studio;
    for(const item of stopLamps.children)item.visible=view!=='front'&&(view!=='overhead'||!item.isSprite);
    renderScene();canvas.style.visibility='visible';
    return f;
  }
  appearance("dark");finish("graphite");resize();setTime(0);
  return {get geo(){return geo},get overview(){return prepared.overview},setContext,setAdvanced(enabled){mapped=!!enabled;setTime(time)},showRoadMap,get canvas(){return canvas},setEstimates(on){estimatesEnabled=!!on;setTime(time)},setSmoothing(enable){smoothed=!!enable;setTime(time)},setTheme(value){appearance(value);setTime(time)},setPaint(value){finish(value);setTime(time)},get hasRoutePreview(){return positioned?positioned.s<positioned.length-.1:route.count>0;},setSize(w,h){renderer.setSize(w,h,false);camera.aspect=w/h;positionCamera();},setTime,setView(value){wideOverhead=value==='wide';view=wideOverhead?'overhead':value;positionCamera();setTime(time);},inspect(){return {advanced:mapped,alignment:useMap()&&geo.fusion?geo.fusion.changes.length:null,surroundings:neighbourhood.visible?neighbourhood.children.map(o=>o.name):[],mapSegments:mapped&&smoothed&&positioned?(positioned.totals.asphalt||0):0,time,echoes:signalState(Math.round(1000*time)).echoes,smoothed,estimatesEnabled,estimates:shownEstimates.map(e=>({...e})),estimatedSamples:prepared.stats.estimated,retained:held.map(m=>({...m})),turnEstimate:turnEstimate&&{...turnEstimate},turnView,world:roadState(),prep:prepared.stats,map:map?.inspect()||{visible:false},lamps:lampState,laneGlow:cues.map(c=>c.warning.userData.frame),carColor,night,ultrasound:cues.map(c=>c.sonar.visible),mirrors:cues.map(c=>c.mirror.visible),historySegments:pastWhite.count+pastYellow.count,routeSegments:positioned?.totals.route??route.count,previewSegments:lanePreview.count+yellowPreview.count,objects:actors.size,lanes:lastFrame?.b.length||0,markingSegments:positioned?positioned.totals.white+positioned.totals.yellow:white.count+yellow.count,edgeSegments:positioned?.totals.edge??edges.count,stopAnchors:[...signActors.values()].filter(a=>a.userData.anchor).map(a=>({...a.userData.anchor})),signs:[...signActors.values()].map(a=>({kind:a.userData.kind,x:a.userData.anchor?-a.userData.anchor.left:a.position.x,z:a.userData.anchor?-a.userData.anchor.forward:a.position.z})),recognizedSigns:lastSigns.display.map(s=>({kind:s.kind,value:s.value,unit:s.unit})),model:fleet.meta.identity,actors:[...actors.values()].map(a=>({id:a.userData.track,x:-a.position.z,y:-a.position.x,reference:a.userData.ref,reportedReference:a.userData.reported,kind:a.userData.kind,shape:a.userData.shape,direction:a.userData.motion,heading:a.rotation.y}))};},dispose(){if(disposed)return;disposed=true;observer.disconnect();visibility?.disconnect();canvas.removeEventListener('webglcontextlost',lost);release(scene);for(const texture of signTextures)texture.dispose();signTextures.clear();fleet.dispose();envTarget.dispose();renderer.dispose();renderer.forceContextLoss();map?.dispose();canvas.remove();}};
  } catch(error) {cleanupVisibility?.disconnect();cleanupObserver?.disconnect();if(cleanupScene)release(cleanupScene);for(const texture of signTextures)texture.dispose();signTextures.clear();cleanupEnvironment?.dispose();fleet.dispose();renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();throw error;}
}
