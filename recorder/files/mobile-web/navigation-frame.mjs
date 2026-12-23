import {alignEntries,shapeEntry,trimUnderlay,entryPaint} from './lane-entry.mjs?v=18';
import {clipOpenings} from './street-context.mjs?v=18';
// One fixed east/north map for Advanced playback. Solve the transform from
// odometry to the street map once per distance sample, never per video frame.
import {indexNetwork} from './map-lanes.mjs?v=8';
const mix=(a,b,u)=>a+(b-a)*u;
const clamp=(a,l,h)=>Math.max(l,Math.min(h,a));
const median=a=>a.sort((x,y)=>x-y)[a.length>>1];

function streetIndex(area){
  const roads=[];
  for(const line of area?.lines||[]){
    if(line.bridge||line.service||['path','rail','stream','service','track'].includes(line.kind))continue;
    let part=[];
    for(let i=1;i<line.pts.length;i++){
      if(!line.covered?.[i]){part=[];continue}
      if(!part.length){
        part=[line.pts[i-1]];
        roads.push({kind:'S1400',street:line,pts:part,oneWay:line.oneWay||line.profile?.oneWay});
      }
      part.push(line.pts[i]);
    }
  }
  return indexNetwork(roads);
}

// Solve only the drift of the coordinate frame. A road match can jump by
// metres as a shoulder disappears. This is never a steering measurement.
// Fit translation over distance, downweighting isolated changes of match.
// Keep samples on opposite sides of a turn from pulling on one another.
function smooth(points){
  for(const [i,p] of points.entries()){
    const near=[];
    for(let j=Math.max(0,i-100);j<=Math.min(points.length-1,i+100);j++){
      const q=points[j],d=q.s-p.s;
      if(Math.abs(d)>92)continue;
      const turn=1-Math.cos(q.angle-p.angle);
      const w=Math.exp(-.5*(d/35)**2-turn*13);
      if(w>.015)near.push({q,w:w*q.trust});
    }
    let x=median(near.map(({q})=>q.dx)),y=median(near.map(({q})=>q.dy));
    for(let pass=0;pass<3;pass++){
      let sx=0,sy=0,total=0;
      for(const {q,w} of near){
        const v=w/(1+((q.dx-x)**2+(q.dy-y)**2)/2.25);
        sx+=v*q.dx;sy+=v*q.dy;total+=v;
      }
      x=sx/total;y=sy/total;
    }
    p.east=x;p.north=y;
  }
  // A second, symmetric pass removes discontinuities from the robust fit.
  // Constrain only the map correction, never the recorded lane change.
  const filtered=points.map((p,i)=>{
    let x=0,y=0,total=0;
    for(let j=Math.max(0,i-40);j<=Math.min(points.length-1,i+40);j++){
      const q=points[j],w=Math.exp(-.5*((q.s-p.s)/16)**2);
      x+=w*q.east;y+=w*q.north;total+=w;
    }
    return [x/total,y/total];
  });
  for(const [i,p] of points.entries())[p.east,p.north]=filtered[i];
  for(const direction of [1,-1]){
    for(let i=direction>0?1:points.length-2;i>=0&&i<points.length;i+=direction){
      const a=points[i-direction],b=points[i],d=Math.abs(b.s-a.s);
      const length=Math.hypot(b.east-a.east,b.north-a.north);
      const limit=.22*d;
      if(length<=limit)continue;
      b.east=mix(a.east,b.east,limit/length);
      b.north=mix(a.north,b.north,limit/length);
    }
  }
}

export function navigationFrame(overview,geo){
  if(!geo.trace?.length||(!geo.lanes?.length&&!geo.area?.lines?.length))return null;
  const streets=streetIndex(geo.area),runs=new Map(),centers=new Map();
  for(const r of geo.lanes||[]){
    if(r.ink!=='asphalt'||r.uncertain)continue;
    for(const q of r.path)centers.set(r.run+'/'+q[2],q);
  }
  // Repeated yellow centre markings provide a stronger lateral anchor
  // than the midpoint of two shoulders of unequal width.
  const paint=new Map();
  if(geo.us)for(const path of overview.paths||[]){
    if(path.originalOnly||path.type!=='paint'||path.color!==2||path.slot!==0||
      path.dist.at(-1)-path.dist[0]<10)continue;
    for(let i=0;i<path.dist.length;i++){
      if(path.weights?.[i]<.45)continue;
      paint.set(path.run+'/'+Math.round(path.dist[i]),[path.pts[2*i],path.pts[2*i+1]]);
    }
  }
  let part;
  for(const p of geo.trace){
    const n=overview.nodes[p.nodeIndex];
    if(!n)continue;
    const s=n.localS;
    if(!part||p.split||p.run!==part.run||s<part.end||s-part.end>6){
      part={run:p.run,start:s,end:s,points:[]};
      if(!runs.has(p.run))runs.set(p.run,[]);
      runs.get(p.run).push(part);
    }
    part.end=s;
    const pavement=centers.get(p.run+'/'+s);
    if(part.points.length&&s-part.points.at(-1).s<(pavement ? .05 : 1.15))continue;
    const dx=p.x-n.x,dy=p.y-n.y;
    let [east,north]=geo.fusion?.mapTranslation(n.run,s,dx,dy,n.angle)??[dx,dy];
    let trust=1,road,roadYaw;
    if(pavement){
      // Match the road centre to the very same vectors used for the
      // surrounding streets. Snapping the vehicle here would erase merges.
      const pose={x:pavement[0]+east,y:pavement[1]+north,angle:n.angle};
      const [hit,other]=streets(pose,true);
      if(hit&&hit.dist<4.5&&hit.cosine>.965&&
         !(other&&other.score-hit.score<1.2&&Math.abs(hit.offset-other.offset)>2.3)){
        road=hit.road;roadYaw=Math.atan2(-hit.nx,hit.ny);
        const stripe=paint.get(n.run+'/'+Math.round(s));
        let across=(hit.mx-pose.x)*hit.nx+(hit.my-pose.y)*hit.ny;
        if(stripe&&!hit.road.oneWay&&pavement[3]<10.8){
          const e=(stripe[0]-pavement[0])*hit.nx+(stripe[1]-pavement[1])*hit.ny;
          const left=(stripe[0]-n.x)*hit.nx+(stripe[1]-n.y)*hit.ny;
          if(Math.abs(e)<3.4&&left>1&&left<3.2){
            across-=e;trust=5;
          }
        }
        east+=across*hit.nx;north+=across*hit.ny;
        if(trust===1)trust=pavement[3]>10?2:1;
      }
    }
    part.points.push({s,dx:east,dy:north,angle:n.angle,trust,x:n.x,y:n.y,road,roadYaw});
  }
  const entries=new Map();
  for(const [run,parts] of runs){
    const fits=[];
    for(const r of parts){
      smooth(r.points);
      fits.push(...alignEntries(r,overview.paths||[]));
    }
    entries.set(run,fits);
  }
  function at(run,s){
    const r=runs.get(run)?.find(r=>s>=r.start&&s<=r.end&&r.points.length>1);
    if(!r)return null;
    const a=r.points;
    let lo=0,hi=a.length-1;
    while(hi-lo>1){
      const j=(hi+lo)>>1;
      if(a[j].s<=s)lo=j;else hi=j;
    }
    const p=a[lo],q=a[hi],f=clamp((s-p.s)/(q.s-p.s),0,1);
    return {east:mix(p.east,q.east,f),north:mix(p.north,q.north,f),start:r.start,end:r.end};
  }
  const trace=geo.trace.map(p=>{
    const n=overview.nodes[p.nodeIndex],delta=n&&at(p.run,n.localS);
    return delta?{...p,x:n.x+delta.east,y:n.y+delta.north}:p;
  });
  function approach(run,s,x,y){
    const fit=entries.get(run)?.find(f=>s>f.lo&&s<f.hi);
    if(!fit)return null;
    // The camera tracks the common divider for the crossing. Ease back
    // to the BMW before a real bend or an interruption in the map match.
    const weight=fit.strength(s);
    const lateral=Number.isFinite(x+y)?clamp(fit.axis-fit.project(x,y),-fit.width*.7,fit.width*.7)*weight:0;
    return {bearing:fit.bearing,weight,east:fit.nx*lateral,north:fit.ny*lateral};
  }
  return {at,trace,approach,...drawLayers(overview,geo,at,streets,entries)};
}

// Fit the rendered pavement, in map coordinates, separately from the
// recorded driving path. A lateral manoeuvre must not bend the whole road.
function pavementStrip(row,at,streets,markings,edges){
  const counts=new Map();
  const points=row.path.map(q=>{
    const [x,y,s,width,lx,ly,rx,ry]=q,shift=at(row.run,s);
    const nx=(lx-rx)/width,ny=(ly-ry)/width;
    const cx=x+(shift?.east||0),cy=y+(shift?.north||0);
    const angle=Math.atan2(-nx,ny);
    const [road,second]=streets({x:cx,y:cy,angle},true);
    let delta=0;
    if(road&&road.cosine>.98&&road.dist<4.2&&(!second||second.score-road.score>1||Math.abs(second.offset-road.offset)<1)){
      delta=clamp(road.offset,-3.6,3.6);
      const street=road.road.street;
      const count=street.taggedLanes||street.profile?.count;
      if(road.road.oneWay&&count)counts.set(count,1+(counts.get(count)||0));
    }
    let minimum=0;
    for(const [a,b] of markings.get(row.run+'/'+Math.round(s))||[]){
      minimum=Math.max(minimum,Math.abs((a-x)*nx+(b-y)*ny-delta));
    }
    return {x,y,nx,ny,s,cx:cx+nx*delta,cy:cy+ny*delta,delta,width,minimum,shift};
  });
  let through=0;
  if(!row.count&&counts.size===1){
    const [[count,votes]]=counts;
    // Do not widen through a repeated pair of observed road edges.
    const conflicts=points.filter(p=>{
      const pair=edges.get(row.run+'/'+Math.round(p.s));
      if(!pair?.[4]||!pair[5])return false;
      const dx=pair[4][0]-pair[5][0],dy=pair[4][1]-pair[5][1];
      return Math.abs(dx*p.nx+dy*p.ny)+1.35<count*2.75;
    });
    if(conflicts.length<3&&votes>=Math.max(8,.68*points.length))through=count;
  }
  const path=points.map((p,i)=>{
    const near=[];
    for(let j=Math.max(0,i-46);j<=Math.min(points.length-1,i+46);j++){
      const q=points[j],d=q.s-p.s;
      if(Math.abs(d)>62||q.nx*p.nx+q.ny*p.ny<.95||p.shift?.start!==q.shift?.start)continue;
      near.push(q);
    }
    // A moving median can jump by a lane when just one sample crosses
    // the 50% threshold. Use a continuous distance-weighted estimate.
    let typical=0,total=0;
    for(const q of near){
      const w=Math.exp(-.5*((q.s-p.s)/32)**2);
      typical+=w*q.width;total+=w;
    }
    typical/=total;
    let half=0,weight=0,lateral=0,sum=0;
    for(const q of near){
      const d=q.s-p.s;
      const w=Math.exp(-.5*(d/26)**2);
      half+=w*clamp(q.width,typical-1.1,typical+1.1)/2;
      weight+=w;
      const v=Math.exp(-.5*(d/7)**2);
      lateral+=v*((q.cx-p.cx)*p.nx+(q.cy-p.cy)*p.ny);
      sum+=v;
    }
    const delta=p.delta+clamp(lateral/sum,-.65,.65);
    const taper=clamp(Math.min(p.s-points[0].s,points.at(-1).s-p.s)/8,0,1);
    const cx=p.x+p.nx*delta*taper,cy=p.y+p.ny*delta*taper;
    let extent=Math.max(half/weight,through*3.4/2);
    // A stripe outside the initial surface is evidence for a wider
    // envelope, not a reason to clip the stripe or move the car.
    for(const q of near){
      if(q.minimum>q.width/2+2)continue;
      extent=Math.max(extent,q.minimum+.1-.035*Math.abs(q.s-p.s));
    }
    const h=mix(p.width/2,extent,taper);
    return [cx,cy,p.s,2*h,cx+h*p.nx,cy+h*p.ny,cx-h*p.nx,cy-h*p.ny];
  });
  // Enforce a gradual taper in both directions. A disappearing observation
  // is not a physical end to the shoulder. Keep joined endpoints coincident.
  const half=path.map(q=>q[3]/2);
  for(const dir of [1,-1]){
    for(let i=dir===1?1:path.length-2;i>=0&&i<path.length;i+=dir){
      const j=i-dir;
      if(points[i].shift?.start!==points[j].shift?.start)continue;
      half[i]=Math.max(half[i],half[j]-.026*Math.abs(path[i][2]-path[j][2]));
    }
  }
  for(const [i,q] of path.entries()){
    const {s,nx,ny,shift}=points[i];
    let h=0,total=0;
    for(let j=Math.max(0,i-22);j<=Math.min(path.length-1,i+22);j++){
      if(points[j].shift?.start!==shift?.start)continue;
      const w=Math.exp(-.5*((points[j].s-s)/11)**2);
      h+=w*half[j];total+=w;
    }
    const a=row.joinedStart?s-path[0][2]:Infinity,b=row.joinedEnd?path.at(-1)[2]-s:Infinity;
    h=mix(q[3]/2,h/total,clamp(Math.min(a,b)/18,0,1));
    path[i]=[q[0],q[1],s,h*2,q[0]+nx*h,q[1]+ny*h,q[0]-nx*h,q[1]-ny*h];
  }
  const surface={...row,path};
  // Accept only a sustained directional match. The inventory through
  // count excludes a separate, observed turn pocket.
  if(through)surface.through=through;
  return surface;
}

// Work in the finished pavement frame, after any turn lane has opened.
// Keep the existing measured paint and fill only missing interior stripes.
function throughGuides(surface,fits,markings){
  const {run,path,through}=surface;
  if(!through||through<2)return [];
  const guides=[];
  for(let i=1;i<through;i++){
    let part=[];
    const flush=()=>{
      if(part.length>1&&part.at(-1)[2]-part[0][2]>=8)
        guides.push({run,ink:'guide',reported:false,count:through,path:part,period:9,painted:3.75});
      part=[];
    };
    for(const [x,y,s,width,lx,ly,rx,ry] of path){
      const nx=(lx-rx)/width,ny=(ly-ry)/width;
      const fit=fits?.find(f=>s>=f.lo&&s<=f.hi&&f.street?.oneWay&&
         (f.street.taggedLanes||f.street.profile?.count)===through);
      let offset=(i/through-.5)*width;
      if(fit){
        // The divider separating the pocket from the through road stays
        // anchored even when the camera renumbers its nearest stripes.
        const sign=nx*fit.nx+ny*fit.ny;
        if(Math.abs(sign)>.96){
          const target=fit.axis-(sign>0?through-i:i)*fit.width;
          const hold=path.at(-1)[2]-fit.hi<10&&s>=fit.to;
          offset=mix(offset,(target-fit.project(x,y))/sign,hold?1:fit.strength(s));
        }
      }
      const paint=markings.get(run+'/'+Math.round(s))||[];
      if(width<through*2.8||Math.abs(offset)>width/2-1.2||
          paint.some(([a,b])=>Math.abs((a-x)*nx+(b-y)*ny-offset)<1.25)){
        flush();continue;
      }
      part.push([x+nx*offset,y+ny*offset,s,width]);
    }
    flush();
  }
  return guides;
}

function drawLayers(overview,geo,at,streets,entries){
  const widths=new Map(),markings=new Map(),edges=new Map(),layers=[],intervals=new Map();
  const observed=geo.fusion?.paths||overview.paths?.filter(p=>!p.originalOnly)||[];
  const source=observed.map(p=>entryPaint(p,entries.get(p.run)));
  for(const p of source){
    if(!['paint','edge'].includes(p.type)||p.repair)continue;
    for(let i=0;i<p.dist.length;i++){
      if(p.weights?.[i]<.45)continue;
      const k=p.run+'/'+Math.round(p.dist[i]);
      if(p.type==='edge'){
        if(!edges.has(k))edges.set(k,[]);
        edges.get(k)[p.slot]=[p.pts[2*i],p.pts[2*i+1]];
        continue;
      }
      if(!markings.has(k))markings.set(k,[]);
      markings.get(k).push([p.pts[2*i],p.pts[2*i+1]]);
    }
  }
  for(const r of geo.lanes||[]){
    if(r.ink==='verge')continue;
    if(r.ink!=='asphalt'||r.uncertain||r.path[0].length<8){layers.push(r);continue}
    const surface=pavementStrip(r,at,streets,markings,edges);
    let vergeEnd=Infinity;
    for(const fit of entries.get(r.run)||[]){
      vergeEnd=shapeEntry(surface.path,fit,markings,r.run,surface.through)??vergeEnd;
      trimUnderlay(widths,fit,surface.path,r.run,at);
    }
    layers.push(surface,...throughGuides(surface,entries.get(r.run),markings));
    if(!intervals.has(r.run))intervals.set(r.run,[]);
    intervals.get(r.run).push([r.path[0][2],r.path.at(-1)[2]]);
    for(const i of [4,6]){
      const path=surface.path.filter(p=>p[2]<=vergeEnd).map(p=>[p[i],p[i+1],p[2],p[3]]);
      layers.push({...r,ink:'verge',path});
    }
  }
  // Replace only the curbs covered by the fitted surface. Retain KAFAS
  // paint, curb fragments outside the match and unresolved junctions.
  const paths=[];
  for(const p of source){
    const bounds=intervals.get(p.run);
    if(!bounds||p.type!=='edge'){paths.push(p);continue}
    let first=0;
    for(let i=0;i<=p.dist.length;i++){
      if(i<p.dist.length&&!bounds.some(([a,b])=>p.dist[i]>=a&&p.dist[i]<=b))continue;
      if(i-first>1)paths.push({...p,pts:p.pts.slice(2*first,2*i),dist:p.dist.slice(first,i),
        weights:p.weights?.slice(first,i),fadeStart:true,fadeEnd:true});
      first=i+1;
    }
  }
  const verges=layers.filter(r=>r.ink==='verge');
  const surfaces=layers.filter(r=>r.ink==='asphalt');
  const clipped=clipOpenings(surfaces.concat(verges),mouths(geo,surfaces,at));
  return {widths,lanes:layers.filter(r=>r.ink!=='verge').concat(clipped.filter(r=>r.ink==='verge')),paths};
}

// A vector tile can simplify away the shared vertex on the through road.
// A side road must actually terminate on the driven road. A crossing of
// two projected segments by itself is never enough to open a curb.
function mouths(geo,surfaces,at){
  const cuts=new Map();
  for(const [run,list] of geo.openings||[])cuts.set(run,list.slice());
  const cells=new Map();
  for(const row of surfaces)for(const q of row.path){
    const d=at(row.run,q[2]);
    if(!d||q.length<8)continue;
    const x=q[0]+d.east,y=q[1]+d.north,k=Math.floor(x/10)+','+Math.floor(y/10);
    if(!cells.has(k))cells.set(k,[]);
    cells.get(k).push({x,y,s:q[2],half:q[3]/2,nx:(q[4]-q[6])/q[3],ny:(q[5]-q[7])/q[3],run:row.run});
  }
  for(const line of geo.area?.lines||[]){
    if(line.bridge||!line.width||['path','rail','stream'].includes(line.kind))continue;
    const a=line.pts;
    if(a.length<2)continue;
    for(const end of [false,true]){
      const [x,y]=end?a.at(-1):a[0],[u,v]=end?a.at(-2):a[1];
      const len=Math.hypot(u-x,v-y);
      if(len<.5||line.covered?.[end?a.length-1:1])continue;
      const seen=new Set(),cx=Math.floor(x/10),cy=Math.floor(y/10);
      for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
        for(const p of cells.get((cx+i)+','+(cy+j))||[]){
          if(seen.has(p.run)||Math.hypot(p.x-x,p.y-y)>3.1)continue;
          const across=((u-x)*p.nx+(v-y)*p.ny)/len;
          const offset=(x-p.x)*p.nx+(y-p.y)*p.ny;
          if(Math.abs(across)<.55||Math.abs(offset)>1.7)continue;
          const along=((u-x)*p.ny-(v-y)*p.nx)/len;
          const center=p.s+(x-p.x)*p.ny-(y-p.y)*p.nx+
            (Math.sign(across)*p.half-offset)*along/across;
          const span=line.width/2/Math.abs(across)+.25;
          seen.add(p.run);
          if(!cuts.has(p.run))cuts.set(p.run,[]);
          const list=cuts.get(p.run);
          if(!list.some(q=>q.side*across>0&&Math.abs(q.center-center)<span))
            list.push({center,span,side:across});
        }
      }
    }
  }
  return cuts;
}
