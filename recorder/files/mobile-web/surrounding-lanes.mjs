// Display geometry only: no derived counts or median geometry enter route
// matching, perception tracks, or the recorded-road alignment.
const major=new Set(['motorway','trunk','primary','secondary']);
const excluded=new Set(['service','track','path','stream','rail','ramp','busway']);
const key=([x,y])=>Math.round(x*10)+','+Math.round(y*10);
const grid=([x,y])=>Math.floor(x/32)+','+Math.floor(y/32);
const length=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const valid=n=>Number.isInteger(n)&&n>=1&&n<=10;

function plan(road){
  const {profile,kind}=road;
  const oneWay=!!(road.oneWay||profile?.oneWay);
  const skip=road.service||excluded.has(kind);
  const count=skip?0:valid(road.taggedLanes)?road.taggedLanes:valid(profile?.count)?profile.count:0;
  const width=count&&count!==profile?.count?Math.min(32,count*3.4):road.width;
  const result={road,oneWay,count,width,estimated:!count||(!road.taggedLanes&&!profile?.reported),
    pairable:!skip&&oneWay&&!road.bridge&&major.has(kind),cuts:[],strips:[],distance:[0]};
  for(let i=1;i<road.pts.length;i++)result.distance.push(result.distance[i-1]+length(road.pts[i-1],road.pts[i]));
  return result;
}

function markings(p){
  const {road,width,oneWay}=p;
  if(road.service||excluded.has(road.kind))return;
  // A cartographic width alone isn't a reliable lane count. On divided
  // highways require the opposing carriageway as corroboration.
  if(!p.count&&p.paired?.size&&width>=6.3){
    p.count=2;
    p.pairOnly=true;
  }
  if(!p.count&&!oneWay&&width>=5.8&&p.distance.at(-1)>=18)p.count=2;
  if(p.count<2||!oneWay&&p.count%2)return;
  const span=width/p.count;
  for(let i=1;i<p.count;i++){
    const center=!oneWay&&2*i===p.count;
    const offset=span*(i-p.count/2);
    if(center){
      // A shift in tone suggests the two directions on an unmarked street.
      // No painted centre stripe or passing rule is implied.
      p.strips.push({type:'opposing',offset:width/4,width:width/2});
      if(major.has(road.kind)||!p.estimated||road.kind==='tertiary')
        p.strips.push({type:'axis',offset:0,width:.14});
    }else{
      p.strips.push({type:'divider',offset,width:.15,dashed:true});
    }
  }
}

// A shared node opens a break in the inferred markings on all approaches.
// Keep grade-separated and unrelated crossings independent.
function junctions(plans){
  const vertices=new Map(),bins=new Map();
  for(const p of plans){
    const {pts,kind,bridge}=p.road;
    if(excluded.has(kind)&&kind!=='ramp')continue;
    for(let i=1;i<pts.length;i++){
      const a=pts[i-1],b=pts[i],angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
      const k=grid([(a[0]+b[0])/2,(a[1]+b[1])/2]);
      if(!bins.has(k))bins.set(k,[]);
      bins.get(k).push({p,i,a,angle});
      for(const j of [i-1,i]){
        const k=key(pts[j])+'/'+!!bridge;
        if(!vertices.has(k))vertices.set(k,[]);
        vertices.get(k).push({p,j,angle});
      }
    }
  }
  for(const arms of vertices.values()){
    // A tile may omit the vertex on the through road. Only an endpoint
    // that actually meets that road can substitute for the shared node.
    if(arms.length<3){
      for(const {p,j,angle} of arms){
        if(j!==0&&j!==p.road.pts.length-1)continue;
        const [x,y]=p.road.pts[j];
        for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){
          for(const q of bins.get(grid([x+32*u,y+32*v]))||[]){
            if(q.p===p||!!q.p.road.bridge!==!!p.road.bridge)continue;
            const cross=Math.abs(Math.sin(angle-q.angle));
            if(cross<.48)continue;
            const dx=x-q.a[0],dy=y-q.a[1],c=Math.cos(q.angle),s=Math.sin(q.angle);
            const station=q.p.distance[q.i-1]+dx*c+dy*s;
            if(Math.abs(dx*s-dy*c)>.85||station<q.p.distance[q.i-1]||station>q.p.distance[q.i])continue;
            if(station<.1||station>q.p.distance.at(-1)-.1)continue;
            const a=.6+p.width/(2*cross),b=.6+q.p.width/(2*cross);
            q.p.cuts.push([station-a,station+a]);
            p.cuts.push([p.distance[j]-b,p.distance[j]+b]);
          }
        }
      }
      continue;
    }
    for(const a of arms){
      let half=0;
      for(const b of arms){
        const cross=Math.abs(Math.sin(b.angle-a.angle));
        if(b.p!==a.p&&cross>.48)half=Math.max(half,.6+b.p.width/(2*cross));
      }
      if(!half)continue;
      const s=a.p.distance[a.j];
      a.p.cuts.push([s-half,s+half]);
    }
  }
  for(const p of plans){
    p.cuts.sort((a,b)=>a[0]-b[0]);
    const merged=[];
    for(const interval of p.cuts){
      const prev=merged.at(-1);
      if(prev&&prev[1]>=interval[0])prev[1]=Math.max(prev[1],interval[1]);
      else merged.push(interval);
    }
    p.cuts=merged;
  }
}

// buildSurroundings has already sampled the network at <=6 m. Pair a
// sustained run of opposing one-way vectors by proximity and direction.
// The fill sits below both roads and any mapped cross street.
function medians(plans,visit){
  const bins=new Map(),quads=[];
  for(const p of plans){
    if(!p.pairable)continue;
    const {pts}=p.road;
    for(let i=1;i<pts.length;i++){
      const a=pts[i-1],b=pts[i],d=length(a,b);
      if(d<.05)continue;
      const k=grid([(a[0]+b[0])/2,(a[1]+b[1])/2]);
      if(!bins.has(k))bins.set(k,[]);
      bins.get(k).push({p,a,d,x:(b[0]-a[0])/d,y:(b[1]-a[1])/d});
    }
  }
  function opposite(p,point,dx,dy){
    let best;
    for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){
      const rows=bins.get(grid([point[0]+32*u,point[1]+32*v]));
      for(const q of rows||[]){
        if(q.p===p||q.p.road.kind!==p.road.kind)continue;
        if((dx*q.x+dy*q.y)*(p.road.reverse?-1:1)*(q.p.road.reverse?-1:1)>-.976)continue;
        const x=point[0]-q.a[0],y=point[1]-q.a[1];
        const t=Math.max(0,Math.min(q.d,x*q.x+y*q.y));
        const rx=q.x*t-x,ry=q.y*t-y,d=Math.hypot(rx,ry);
        if(d>28||Math.abs(rx*dx+ry*dy)>3||best&&best.d<=d)continue;
        const gap=d-(p.width+q.p.width)/2;
        if(gap<.65||gap>17)continue;
        best={p:q.p,d,side:Math.sign(dx*ry-dy*rx),point:[point[0]+rx,point[1]+ry]};
      }
    }
    return best;
  }
  for(const [id,p] of plans.entries()){
    if(!p.pairable)continue;
    const pts=p.road.pts;
    let group=[];
    function flush(){
      if(group.length>=3&&group.at(-1).s-group[0].s>=32){
        const other=group[0].p;
        if(visit){visit(p,other,group);group=[];return;}
        // Scope a guessed divider to the paired stretch. A short parallel
        // run cannot establish the rest of a long road's lane layout.
        p.paired??=new Set();
        for(let i=1;i<group.length;i++)p.paired.add(group[i].i);
        if(id<plans.indexOf(other))for(let i=1;i<group.length;i++){
          const a=group[i-1],b=group[i];
          quads.push([a.a,a.point,b.point,b.a]);
        }
      }
      group=[];
    }
    for(const [i,a] of pts.entries()){
      const l=pts[Math.max(0,i-1)],r=pts[Math.min(i+1,pts.length-1)],d=length(l,r);
      const q=d>.05&&opposite(p,a,(r[0]-l[0])/d,(r[1]-l[1])/d);
      const prev=group.at(-1);
      if(!q||prev&&(q.p!==prev.p||q.side!==prev.side||Math.abs(prev.d-q.d)>2.25))flush();
      if(q)group.push({...q,a,i,s:p.distance[i]});
    }
    flush();
  }
  return quads;
}

// Some inventories place the combined count on a single line in the
// median. Test that line against the midpoint of two opposing roads.
// A direct, directional count takes precedence over an even split.
export function assignDividedCounts(lines,match){
  const plans=lines.map(plan);
  medians(plans,(p,other,group)=>{
    if(p.count)return;
    const votes=p.votes??=new Map();
    for(let i=1;i<group.length;i++){
      const a=group[i-1],b=group[i],ds=b.s-a.s;
      const x=(a.a[0]+b.a[0]+a.point[0]+b.point[0])/4;
      const y=(a.a[1]+b.a[1]+a.point[1]+b.point[1])/4;
      const angle=Math.atan2(b.a[1]-a.a[1],b.a[0]-a.a[0]);
      const hits=match({x,y,angle},true).filter(h=>h.dist<Math.min(3.5,b.d*.22)&&h.cosine>.988);
      const info=hits[0]?.road.profile;
      if(!info?.reported||info.oneWay||info.count<4||info.count%2||
          hits.some(h=>h.road.profile.count!==info.count||h.road.profile.oneWay))continue;
      const count=info.count/2,width=info.width||3.45;
      if(other.count&&other.count!==count||b.d-width*count<.65)continue;
      const vote=votes.get(count)||{count,width,length:0};
      vote.length+=ds;votes.set(count,vote);
    }
  });
  for(const p of plans){
    if(p.votes?.size!==1)continue;
    const [{count,width,length}]=p.votes.values();
    if(length<32||length<p.distance.at(-1)*.7)continue;
    p.road.profile={count,width,oneWay:true,reported:false,paired:true};
    p.road.width=count*width;
  }
}

export function planSurroundings(area){
  const roads=area.lines.map(plan);
  const median=medians(roads);
  junctions(roads);
  for(const p of roads)markings(p);
  return {roads,median};
}

// Subtract junction openings without restarting the dash phase at each one.
export function visibleStrips(p,i,strip,emit){
  if(p.road.covered?.[i]||p.pairOnly&&!p.paired.has(i))return;
  const lo=p.distance[i-1],hi=p.distance[i],d=hi-lo;
  if(d<.01)return;
  function draw(a,b){
    if(b<=a)return;
    if(!strip.dashed){emit((a-lo)/d,(b-lo)/d);return}
    for(let s=Math.floor(a/9)*9;s<b;s+=9){
      const from=Math.max(s,a),to=Math.min(b,s+3.4);
      if(to>from)emit((from-lo)/d,(to-lo)/d);
    }
  }
  let a=lo;
  for(const [start,end] of p.cuts){
    if(start>=hi)break;
    if(end<=a)continue;
    draw(a,start);
    a=end;
    if(a>=hi)return;
  }
  draw(a,hi);
}
