// When a solid edge becomes a divider, the road centre can move under a
// stationary through lane. Register the common stripe in the odometry frame.
// All distances here are metres along a continuous, map-matched section.
const ease=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x)};
const median=a=>a.sort((x,y)=>x-y)[a.length>>1];
const start=p=>p.dist[0],end=p=>p.dist.at(-1);

function entry(part,line,paint){
  const from=start(line),to=end(line),side=line.slot;
  if(to-from<12||to-from>85||from-part.start<28||part.end-to<24)return;
  const before=paint.find(p=>p.slot===side&&p.style===2&&Math.abs(end(p)-from)<3&&start(p)<from-20);
  const after=paint.find(p=>p.slot===side&&p.style===2&&Math.abs(start(p)-to)<5&&end(p)>to+18);
  const inside=paint.find(p=>p.slot===1-side&&p.style===1&&start(p)<from-18&&end(p)>from+6);
  const divider=paint.find(p=>p.slot===1-side&&p.style===1&&start(p)<to+5&&end(p)>to+16);
  if(!before||!after||!inside||!divider)return;
  const section=part.points.filter(p=>p.s>=from-35&&p.s<=to+32);
  const pre=section.filter(p=>p.s<from-14),post=section.filter(p=>p.s>to+10);
  const matched=section.filter(p=>p.road);
  if(pre.length<5||post.length<5||matched.length<section.length*.8||matched.some(p=>p.road!==matched[0].road))return;
  const a=median(pre.map(p=>p.angle)),b=median(post.map(p=>p.angle));
  if(Math.cos(b-a)<.9986)return;
  const heading=a+Math.atan2(Math.sin(b-a),Math.cos(b-a))/2;
  if(section.some(p=>Math.cos(p.angle-heading)<.982||p.road&&Math.cos(p.roadYaw-heading)<.996))return;
  const sign=side?-1:1,nx=-sign*Math.sin(heading),ny=sign*Math.cos(heading);
  const project=(x,y)=>x*nx+y*ny;
  const position=points=>median(points.map(p=>project(p.x,p.y)));
  const distance=position(post)-position(pre);
  if(distance<2.35||distance>4.65)return;
  function stripe(path,lo,hi){
    const offsets=[];
    for(let i=0;i<path.dist.length;i++){
      if(path.dist[i]<lo||path.dist[i]>hi||path.weights?.[i]<.5)continue;
      offsets.push(project(path.pts[2*i],path.pts[2*i+1]));
    }
    return offsets.length>=5?median(offsets):NaN;
  }
  const l=stripe(before,from-32,from-8),r=stripe(divider,to+8,to+30);
  const w1=l-stripe(inside,from-32,from-8),w2=stripe(after,to+8,to+30)-r;
  const width=(w1+w2)/2,axis=(l+r)/2;
  if(!(width>=2.8&&width<=4.25&&Math.abs(w1-w2)<.65&&Math.abs(distance-width)<.9&&
      Math.abs(l-r)<1.25&&axis-position(pre)>.8&&position(post)-axis>.8))return;
  // Solid-to-dashed by itself is also common at an exit. Require that the
  // car actually crosses the stripe and settles parallel to it afterwards.
  const offsets=section.map(p=>project(p.east,p.north));

  if(Math.max(...offsets)-Math.min(...offsets)>width*1.55)return;
  // Spread registration over the parallel approach, rather than allowing
  // a lane-sized correction at the instant the camera changes stripe IDs.
  let lo=section[0],hi=section.at(-1);
  const parallel=p=>Math.cos(p.angle-heading)>.998&&(!p.road||p.road===matched[0].road);
  for(let i=part.points.indexOf(lo)-1;i>=0;i--){
    const p=part.points[i];
    if(p.s<from-140||!parallel(p))break;
    lo=p;
  }
  for(let i=part.points.indexOf(hi)+1;i<part.points.length;i++){
    const p=part.points[i];
    if(p.s>to+95||!parallel(p))break;
    hi=p;
  }
  const left=project(lo.east,lo.north),right=project(hi.east,hi.north);
  if(Math.abs(right-left)>.028*(hi.s-lo.s))return;
  const drift=s=>left+(right-left)*(s-lo.s)/(hi.s-lo.s);
  const strength=s=>ease((s-lo.s)/32)*ease((hi.s-s)/25);
  // Use one bearing for this entire straight. Include the small change
  // of basis from map registration, never a frame-to-frame GPS derivative.
  const bearing=heading+Math.atan2(sign*(right-left),hi.s-lo.s);
  return {from,to,axis,width,drift,nx,ny,project,strength,bearing,lo:lo.s,hi:hi.s,street:matched[0].road.street};
}

export function alignEntries(part,paths){
  const paint=paths.filter(p=>p.run===part.run&&!p.originalOnly&&!p.repair&&p.type==='paint'&&
    (p.slot===0||p.slot===1)&&start(p)<part.end&&end(p)>part.start);
  const entries=[];
  for(const line of paint){
    if(line.style!==1||entries.some(e=>start(line)<e.to+96&&end(line)>e.from-112))continue;
    const fit=entry(part,line,paint);
    if(!fit)continue;
    entries.push(fit);
    for(const p of part.points){
      const correction=fit.strength(p.s)*(fit.drift(p.s)-fit.project(p.east,p.north));
      p.east+=correction*fit.nx;p.north+=correction*fit.ny;
    }
  }
  return entries;
}

// Widen the entering side only. Keep the opposite edge tied to the same
// through lanes, and retain the original endpoints at joins and turns.
export function shapeEntry(path,fit,markings,run,count){
  const {axis,from,project,width,nx,ny}=fit;
  if(path[0][2]>from||path.at(-1)[2]<fit.to)return;
  const left=[],shoulder=[];
  for(const q of path){
    if(q[2]<from-60||q[2]>fit.hi)continue;
    for(const [a,b] of markings.get(run+'/'+Math.round(q[2]))||[]){
      const d=axis-project(a,b);
      if(q[2]<from-8&&d>width*1.65&&d<width*2.35)left.push(d);
      if(q[2]>fit.to&&-d>width+.4&&-d<width+2.4)shoulder.push(-d-width);
    }
  }
  const extra=shoulder.length>=4?median(shoulder):0;
  // The last stripe within camera range may be an interior divider.
  // The auxiliary lane is outside the through-lane count.
  const matched=fit.street?.taggedLanes||fit.street?.profile?.count;
  const through=fit.street?.oneWay&&count===matched&&count>=2?count*width:0;
  const opposite=axis-Math.max(through,left.length>=4?median(left):width)-.55;
  // Keep the straight through road up to the junction. The camera
  // starts releasing its bearing well before the road actually ends.
  const end=path.at(-1)[2],atTurn=through&&end>=fit.hi&&end-fit.hi<10;
  for(const q of path){
    const s=q[2],release=atTurn?ease((end-s)/Math.max(4,end-fit.hi)):
      ease((fit.hi-s)/25)*ease((end-s)/15);
    const u=ease((s-fit.lo)/65)*ease((s-path[0][2])/15)*release;
    if(!u)continue;
    const outer=axis+.55+(width+extra)*ease((s-from+18)/58);
    const side=project(q[4],q[5])>project(q[6],q[7])?4:6;
    for(const i of [4,6]){
      const delta=(i===side?outer:opposite)-project(q[i],q[i+1]);
      q[i]+=u*delta*nx;q[i+1]+=u*delta*ny;
    }
    q[0]=(q[4]+q[6])/2;q[1]=(q[5]+q[7])/2;
    q[3]=Math.hypot(q[4]-q[6],q[5]-q[7]);
  }
  // Past the straight, the pavement blends into the turning path.
  // Do not draw that diagonal mesh join as a curb across through lanes.
  if(atTurn)return fit.hi;
}

// Keep the generic street fill under the fitted surface. It can otherwise
// protrude several metres past the shoulder before the extra lane opens.
export function trimUnderlay(widths,fit,path,run,at){
  const road=fit.street;
  if(!road||path[0][2]>fit.from||path.at(-1)[2]<fit.to)return;
  const limits=widths.get(road)||new Map();
  widths.set(road,limits);
  const samples=[];
  for(const q of path){
    if(q[2]<fit.lo||q[2]>fit.hi)continue;
    const d=at(run,q[2]);
    if(d)samples.push([q[0]+d.east,q[1]+d.north,q[3]/2]);
  }
  for(const [i,[x,y]] of road.pts.entries()){
    if(!road.covered?.[i]||!road.covered[i+1])continue;
    // Only narrow it where the mapped centre is on the fitted pavement.
    let clearance=0;
    for(const [a,b,h] of samples)clearance=Math.max(clearance,h-Math.hypot(x-a,y-b));
    if(clearance>.5)limits.set(i,Math.min(road.width,Math.max(.6,2*clearance-.4)));
  }
}


// Track a physical stripe across camera slot changes. Accept only existing
// paint with consistent support for one line in this parallel lane group.
// Keep shoulder markings outside the lane group and all recording data intact.
export function entryPaint(path,fits){
  if(!fits?.length||path.type!=='paint'||path.repair||path.originalOnly)return path;
  let pts;
  for(const fit of fits){
    if(end(path)<fit.lo||start(path)>fit.hi)continue;
    const {axis,project,width,nx,ny}=fit;
    const samples=[];
    for(let i=0;i<path.dist.length;i++){
      const s=path.dist[i];
      if(s<fit.lo||s>fit.hi||path.weights?.[i]<.45)continue;
      samples.push(project(path.pts[2*i],path.pts[2*i+1])-axis);
    }
    if(samples.length<5)continue;
    const index=Math.round(median(samples)/width);
    if(index< -2||index>1)continue;
    const target=width*index;
    if(samples.filter(d=>Math.abs(d-target)<width*.29).length<samples.length*.8)continue;
    pts??=path.pts.slice();
    for(let i=0;i<path.dist.length;i++){
      const s=path.dist[i],confidence=fit.strength(s);
      if(!confidence)continue;
      const x=path.pts[2*i],y=path.pts[2*i+1];
      const delta=axis+target-project(x,y);
      const correction=delta*confidence*ease((.46-Math.abs(delta)/width)/.17);
      pts[2*i]+=nx*correction;pts[2*i+1]+=ny*correction;
    }
  }
  return pts?{...path,pts}:path;
}
