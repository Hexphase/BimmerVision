// Display-only trajectories. All samples use the camera clock, even when the
// player has several lane updates between successive camera reports.
const vehicle=o=>o[3]===3||o[3]===4||o[3]===5;
const usable=o=>o[1]<=150&&(o[6]==null||o[6]>=30);
const lerp=(a,b,t)=>a+(b-a)*t;
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const median=(a,fallback)=>a.length?a.sort((a,b)=>a-b)[a.length>>1]:fallback;

function body(points){
 const votes=new Map();
 for(const {o} of points)votes.set(o[3],(votes.get(o[3])||0)+1);
 const type=[...votes].sort((a,b)=>b[1]-a[1])[0][0];
 const model=points[0].o.slice();
 model[3]=type;
 for(const k of [8,9,10]){
   const values=points.filter(p=>p.o[3]===type).map(p=>p.o[k]).filter(v=>Number.isFinite(v)&&v>0);
   model[k]=median(values,null);
 }
 return model;
}

// Some reports briefly reverse the velocity sign, especially near zero.
// Unwrap the vehicle axis modulo pi, then resolve front/back once using the
// movement status and ground velocity across the continuous segment.
function orient(points){
 let axis,score=0;
 for(const p of points){
  const {o,motion,pose}=p;
  const measured=Number.isFinite(o[13])?o[13]:motion.heading;
  const a=measured+pose.angle;
  axis=axis==null?a:axis+wrap(2*(a-axis))/2;
  p.angle=axis;
  const weight=motion.source==='movement status'?5:motion.known?1:.15;
  score+=weight*Math.cos(pose.angle+motion.heading-axis);
 }
 if(score<0)for(const p of points)p.angle+=Math.PI;
}

// Reconcile changes between a corner, bumper or centre reference. An enum
// change with no matching displacement must not move a body by its length.
function centers(track){
 const {points,model}=track;
 const L=model[8]|| (model[3]===4?8:4.57),W=model[9]||1.85;
 const groups=[];
 for(const p of points){
  const ref=p.o[7],prev=groups.at(-1);
  if(prev&&ref===prev.ref){prev.end=p;prev.count++;continue;}
  const x=[0,1,2].includes(ref)?-L/2:[4,5,6].includes(ref)?L/2:0;
  const y=[0,6,7].includes(ref)?-W/2:[2,3,4].includes(ref)?W/2:0;
  groups.push({ref,x,y,start:p,end:p,count:1});
 }
 // Compare the step at a reference change with the ground displacement.
 // If neither convention accounts for it, keep the measured reference.
 let normal=0,reverse=0;
 for(let i=1;i<groups.length;i++){
  const a=groups[i-1],b=groups[i],p=a.end,q=b.start,dt=q.t-p.t;
  const dx=q.rawX-p.rawX,dy=q.rawY-p.rawY,c=Math.cos(p.angle),s=Math.sin(p.angle);
  const yaw=p.angle-p.pose.angle,vx=p.o[11]??0,vy=p.o[12]??0;
  const u=dx*c+dy*s-dt*(vx*Math.cos(yaw)+vy*Math.sin(yaw));
  const v=dy*c-dx*s-dt*(vy*Math.cos(yaw)-vx*Math.sin(yaw));
  const du=b.x-a.x,dv=b.y-a.y;
  const same=Math.hypot(u,v),plus=Math.hypot(u+du,v+dv),minus=Math.hypot(u-du,v+dv);
  b.merge=same<1.6&&same+.55<Math.min(plus,minus);
  if(!b.merge&&Math.min(plus,minus)<1.6){normal+=plus;reverse+=minus;}
 }
 const sign=reverse+.8<normal?-1:1;
 let index=0;
 for(let i=0;i<groups.length;){
  let best=groups[i++];
  while(i<groups.length&&groups[i].merge){
   if(groups[i].count>best.count)best=groups[i];
   i++;
  }
  const end=groups[i-1].end;
  while(index<points.length){
   const p=points[index++],c=Math.cos(p.angle),s=Math.sin(p.angle);
   p.x=p.rawX+sign*best.x*c-best.y*s;
   p.y=p.rawY+sign*best.x*s+best.y*c;
   p.ref=best.ref;
   if(p===end)break;
  }
 }
}

// Symmetric local linear regression preserves constant-speed motion even at
// the ends. Downweight isolated position errors using the first fit's residuals.
function fit(points,i){
 const p=points[i],sigma=.16+Math.min(1,p.o[1]/100)*.085;
 let first=i,last=i;
 while(first>0&&i-first<24&&p.t-points[first-1].t<3*sigma)first--;
 while(last+1<points.length&&last-i<24&&points[last+1].t-p.t<3*sigma)last++;
 let x=p.x,y=p.y,angle=p.angle,vx=0,vy=0;
 for(let pass=0;pass<2;pass++){
  let w=0,t=0,tt=0,sx=0,sy=0,sa=0,tx=0,ty=0,ta=0;
  for(let j=first;j<=last;j++){
   const q=points[j],dt=q.t-p.t;
   let k=Math.exp(-.5*(dt/sigma)**2);
   if(pass){
    const error=Math.hypot(q.x-x-dt*vx,q.y-y-dt*vy);
    k/=1+(error/(.65+.008*p.o[1]))**2;
   }
   w+=k;t+=k*dt;tt+=k*dt*dt;
   sx+=k*q.x;sy+=k*q.y;sa+=k*q.angle;
   tx+=k*dt*q.x;ty+=k*dt*q.y;ta+=k*dt*q.angle;
  }
  const det=w*tt-t*t;
  if(det<1e-10)break;
  vx=(w*tx-t*sx)/det;vy=(w*ty-t*sy)/det;
  x=(tt*sx-t*tx)/det;y=(tt*sy-t*ty)/det;angle=(tt*sa-t*ta)/det;
 }
 return {x,y,angle};
}

// Identify the turn from the recorded path, using steering for an early
// start at low speed. Steering alone while parked is not a heading change.
function turnFrames(frames,nodes){
 const turns=[];
 let active=null,last=-Infinity,near=0,far=0;
 for(let i=0;i<nodes.length;i++){
  const p=nodes[i],f=frames[p.frame];
  const within=(j,seconds)=>nodes[j]?.run===p.run&&nodes[j].t-p.t<=seconds;
  near=Math.max(i,near);far=Math.max(i,far);
  while(within(near+1,.55))near++;
  while(within(far+1,1.8))far++;
  const changing=Math.abs(wrap(nodes[near].angle-p.angle))>.065;
  const steering=Math.abs(f.steering)>18&&Math.abs(wrap(nodes[far].angle-p.angle))>.08;
  if(active?.run!==p.run||p.t-last>.45)active=null;
  if(changing||steering){
   if(!active)active={run:p.run,angle:p.angle};
   last=p.t;
  }
  turns[p.frame]=active;
 }
 markLaneChanges(frames,nodes,turns);
 return turns;
}

// A gentle lane change may never reach the yaw threshold for a turn.
// When the two near markings switch slots by one lane, check the path
// on both sides of the crossing. One road axis covers both steering lobes.
function markLaneChanges(frames,nodes,turns){
 let previous=null;
 for(let i=0;i<nodes.length;i++){
  const p=nodes[i],rows=frames[p.frame].b;
  const left=rows?.find(b=>b[0]===0)?.[2],right=rows?.find(b=>b[0]===1)?.[2];
  const width=left-right;
  if(!(width>=2.5&&width<=4.8))continue;
  const prev=previous;
  previous={left,right,p};
  if(!prev||prev.p.run!==p.run||p.t-prev.p.t>.45||turns[p.frame]?.merge)continue;
  const jump=((left-prev.left)+(right-prev.right))/2;
  const sign=Math.sign(jump);
  if(Math.abs(Math.abs(jump)-width)>.75||
    Math.abs(sign>0?prev.left:prev.right)>.95||Math.abs(sign>0?right:left)>.95)continue;
  let lo=i,hi=i;
  while(nodes[lo-1]?.run===p.run&&p.t-nodes[lo-1].t<=2.8)lo--;
  while(nodes[hi+1]?.run===p.run&&nodes[hi+1].t-p.t<=2.8)hi++;
  const a=nodes[lo],b=nodes[hi];
  if(p.t-a.t<1.4||b.t-p.t<1.4||Math.abs(wrap(b.angle-a.angle))>.035)continue;
  const angle=a.angle+wrap(b.angle-a.angle)/2;
  const delta=((b.y-a.y)*Math.cos(angle)-(b.x-a.x)*Math.sin(angle))*sign;
  if(Math.abs(delta-width)>1.15)continue;
  // Reject a bend, a marking glitch on a straight, or a change of run.
  let peak=0,valid=true;
  for(let j=lo;j<=hi;j++){
   const n=nodes[j],yaw=sign*wrap(n.angle-angle);
   if(yaw<-.035||yaw>.23||turns[n.frame]?.merge){valid=false;break;}
   peak=Math.max(peak,yaw);
  }
  if(!valid||peak<.025)continue;
  const merge={merge:true,angle,from:a.t,to:b.t};
  for(let j=lo;j<=hi;j++)turns[nodes[j].frame]=merge;
 }
}

// Corroborate a sideways move with independent, measured ground velocity
// in the incoming road frame. A change in bearing to the BMW is insufficient.
function lateralEvidence(points,i,first,last,angle){
 const t=points[i].t;
 let l=i,r=i;
 while(l>first&&t-points[l].t<.32)l--;
 while(r<last&&points[r].t-t<.32)r++;
 // Near the ends, use a full one-sided window. A few noisy samples
 // leaving the field of view cannot establish a new lane or heading.
 while(l>first&&points[r].t-points[l].t<.6)l--;
 while(r<last&&points[r].t-points[l].t<.6)r++;
 const duration=points[r].t-points[l].t;
 if(duration<.48||r-l<3||points[i].o[14]!==1)return false;
 const a=points[l].smooth,b=points[r].smooth;
 const shift=(b.y-a.y)*Math.cos(angle)-(b.x-a.x)*Math.sin(angle);
 if(Math.abs(shift)<.5*duration)return false;
 let count=0,agree=0,crossing=0,speed=0;
 for(let j=l;j<=r;j++){
  const {o,pose}=points[j];
  if(o[14]!==1)continue;
  if(o[5]===6)crossing++;
  if(!Number.isFinite(o[11])||!Number.isFinite(o[12]))continue;
  const delta=pose.angle-angle;
  const lateral=o[11]*Math.sin(delta)+o[12]*Math.cos(delta);
  count++;speed+=lateral;
  if(lateral*Math.sign(shift)>.38)agree++;
 }
 if(count<4)return crossing>=4&&crossing>=(r-l+1)*.75;
 const expected=duration*speed/count;
 return agree>=.8*count&&count>=(r-l+1)*.7&&Math.abs(shift-expected)<.12+.22*Math.abs(expected);
}

// During a merge the bearing error can reverse direction halfway through
// a genuine crossing. Trust integrated lateral velocity only when the
// measured positions at both settled ends confirm the net displacement.
function mergeTravel(points,first,last,angle){
 const a=points[first],b=points[last];
 if(b.t-a.t<1||Math.abs(wrap(a.pose.angle-angle))>.02||Math.abs(wrap(b.pose.angle-angle))>.02)return null;
 const shift=(b.smooth.y-a.smooth.y)*Math.cos(angle)-(b.smooth.x-a.smooth.x)*Math.sin(angle);
 if(Math.abs(shift)<1)return null;
 const steps=[];
 let distance=0,prior;
 for(let j=first;j<=last;j++){
  const {pose,o,t}=points[j];
  if(o[14]!==1||!Number.isFinite(o[11])||!Number.isFinite(o[12]))return null;
  const v=o[11]*Math.sin(pose.angle-angle)+o[12]*Math.cos(pose.angle-angle);
  if(j>first){
   const step=(v+prior)*.5*(t-points[j-1].t);
   steps.push(step);
   distance+=step;
  }
  prior=v;
 }
 return Math.abs(shift-distance)<.2+.15*Math.abs(shift)?steps:null;
}

function holdRoadPosition(points){
 for(let i=0;i<points.length;){
  const start=points[i],turn=start.turn;
  if(!turn){i++;continue;}
  const first=i;
  while(i<points.length&&points[i].turn===turn)i++;
  const last=i-1,origin=start.smooth;
  const c=Math.cos(turn.angle),s=Math.sin(turn.angle);
  const travel=turn.merge&&mergeTravel(points,first,last,turn.angle);
  let side=0,yaw=origin.angle,forward=0;
  for(let j=first;j<=last;j++){
   const p=points[j],a=p.smooth,prior=points[j-1]?.smooth;
   // A parked target should not slide along the road either.
   const stopped=[1,2,3,8,9,10].includes(p.o[5])||
    (Number.isFinite(p.o[11])&&Number.isFinite(p.o[12])&&Math.hypot(p.o[11],p.o[12])<.35);
   if(j>first&&!stopped&&(travel||lateralEvidence(points,j,first,last,turn.angle))){
    // Apply only the supported increment. Do not snap back to an
    // accumulated lateral error when evidence resumes.
    side+=travel?travel[j-first-1]:(a.y-prior.y)*c-(a.x-prior.x)*s;
    yaw+=wrap(a.angle-yaw)*Math.min(1,(p.t-points[j-1].t)/.16);
   }
   if(j>first&&!stopped)forward+=(a.x-prior.x)*c+(a.y-prior.y)*s;
   p.fixed={x:origin.x+forward*c-side*s,y:origin.y+forward*s+side*c,
    angle:yaw,station:start.pose.localS};
  }
  // If a car first appears mid-merge, the first bearing is often the
  // least reliable. Anchor its fitted path from the settled end instead,
  // preserving any independently supported displacement along that path.
  const tailPoint=points[last];
  if(turn.merge&&Math.abs(wrap(start.pose.angle-turn.angle))>.035&&
     Math.abs(wrap(tailPoint.pose.angle-turn.angle))<.015&&tailPoint.o[14]===1){
   const end=tailPoint.fixed;
   const offset=(tailPoint.smooth.y-end.y)*c-(tailPoint.smooth.x-end.x)*s;
   for(let j=first;j<=last;j++){
    points[j].fixed.x-=offset*s;
    points[j].fixed.y+=offset*c;
   }
  }
  // Ease back to ordinary tracking as the BMW straightens. Keep the same
  // correction if a track ends mid-turn, including its last unpaired sample.
  const tail=points[last],end=tail.fixed;
  for(let j=i;j<points.length&&!points[j].turn;j++){
   const p=points[j],u=(p.t-tail.t)/(turn.merge?1.1:.55);
   if(u>=1)break;
   const weight=1-u*u*(3-2*u);
   p.fixed={x:p.smooth.x+weight*(end.x-tail.smooth.x),y:p.smooth.y+weight*(end.y-tail.smooth.y),
    angle:p.smooth.angle+weight*wrap(end.angle-tail.smooth.angle),
    station:end.station,weight};
  }
 }
}

// Blend offsets, not distances along the route. Sampling intermediate
// stations on release would replay the entire merge in about a second.
export function trackOffset(world,at){
 const current=at(world.run,world.localS??world.s);
 if(!world.anchorWeight)return current;
 const anchor=at(world.run,world.anchorS);
 if(!anchor||!current)return anchor||current;
 return {east:lerp(current.east,anchor.east,world.anchorWeight),
  north:lerp(current.north,anchor.north,world.anchorWeight)};
}

export function prepareVehicleTracks(frames,nodes,classify){
 const turns=turnFrames(frames,nodes);
 const runs=[],prior=new Map(),samples=new Map();
 let stamp;
 for(const pose of nodes){
  const f=frames[pose.frame],t=f.objectT??f.t;
  if(t===stamp||Math.abs(t-f.t)>.001)continue;
  stamp=t;
  const batch=new Map();samples.set(t,batch);
  for(const o of f.o){
   if(!vehicle(o)||!usable(o)||batch.has(o[0]))continue;
   const c=Math.cos(pose.angle),s=Math.sin(pose.angle);
   const rawX=pose.x+c*o[1]-s*o[2],rawY=pose.y+s*o[1]+c*o[2];
   const p={o,t,rawX,rawY,pose,turn:turns[pose.frame],motion:classify(o,f.v)};
   let track=prior.get(o[0]);
   const prev=track?.points.at(-1);
   const dt=prev?t-prev.t:Infinity;
   const continuous=prev&&prev.pose.run===pose.run&&dt>0&&dt<=.24;
   const split=continuous&&Math.hypot(rawX-prev.rawX,rawY-prev.rawY)>Math.max(8,dt*75+2);
   if(!continuous||split){
    if(split)track.fadeOut=true;
    track={key:'vehicle-'+runs.length,points:[],fadeIn:split};
    runs.push(track);prior.set(o[0],track);
   }else prev.next=p;
   track.points.push(p);
   batch.set(o[0],{p,track});
  }
 }
 for(const track of runs){
  const {points}=track;
  track.model=body(points);
  orient(points);centers(track);
  for(let i=0;i<points.length;i++)points[i].smooth=fit(points,i);
  holdRoadPosition(points);
 }
 function at(o,stamp,t,pose,navigation){
  const item=samples.get(stamp)?.get(o[0]);
  if(!item||!vehicle(o)||!pose||item.p.pose.run!==pose.id)return null;
  const {p,track}=item,q=p.next;
  const a=p.fixed??p.smooth,b=q?.fixed??q?.smooth??a;
  const u=q?Math.max(0,Math.min(1,(t-p.t)/(q.t-p.t))):0;
  // Transform the interpolated world position into the current car frame
  // exactly once. During a turn, sample the map correction at the anchor.
  const x=lerp(a.x,b.x,u),y=lerp(a.y,b.y,u),angle=lerp(a.angle,b.angle,u);
  const station=p.fixed||q?.fixed?lerp(a.station??p.pose.localS??0,b.station??q?.pose.localS??p.pose.localS??0,u):q?pose.s:p.pose.localS;
  const world={x,y,angle,run:pose.id,localS:station};
  if(a.weight!=null||b.weight!=null){
   world.anchorS=a.station??b.station;
   world.anchorWeight=lerp(a.weight??(p.fixed?1:0),b.weight??(q?.fixed?1:0),u);
   world.localS=q?pose.s:p.pose.localS;
  }
  const shift=pose.navigation&&navigation&&trackOffset(world,(id,s)=>navigation.at(id,s));
  const c=Math.cos(pose.heading),s=Math.sin(pose.heading);
  const dx=x-pose.x+(shift?shift.east-(pose.navigation.x-pose.x):0);
  const dy=y-pose.y+(shift?shift.north-(pose.navigation.y-pose.y):0);
  const opacity=Math.max(0,Math.min(1,track.fadeIn?(t-track.points[0].t)/.16:1,
    track.fadeOut?(track.points.at(-1).t-t)/.16:1));
  return {key:track.key,model:track.model,x:c*dx+s*dy,y:c*dy-s*dx,
    heading:angle-pose.heading,world,ref:p.ref,opacity};
 }
 function mergeAt(frame,t){
  const m=turns[frame];
  if(!m?.merge)return null;
  const u=Math.max(0,Math.min(1,(t-m.from)/.45,(m.to-t)/.65));
  return {angle:m.angle,weight:u*u*(3-2*u)};
 }
 return {at,mergeAt};
}
