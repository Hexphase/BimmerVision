import {assignDividedCounts} from './surrounding-lanes.mjs?v=18';
import {decodeTile} from './vector-tile.mjs?v=1';
import {indexNetwork} from './map-lanes.mjs?v=8';

const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const types=new Set(['motorway','trunk','primary','secondary','tertiary','minor','residential','unclassified','living_street','service','track','busway','raceway']);
const grid=(x,y)=>Math.floor(x/64)+','+Math.floor(y/64);
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const roadKey=([x,y])=>Math.round(10*x)+','+Math.round(10*y);
const empty=()=>({lines:[],areas:[],tiles:[]});

// A tile is requested for its area alone, never for a specific recorded point.
// Only keep features near the drive. Keep the full street topology at turns.
export async function surroundingTiles(plan,origin,signal){
  if(!plan.length||signal.aborted)return [];
  async function get(url,meta){
    const child=new AbortController(),abort=()=>child.abort();
    const timeout=setTimeout(abort,meta?9000:12000);
    signal.addEventListener('abort',abort,{once:true});
    try{
      if(signal.aborted)return;
      const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:child.signal,redirect:'error'});
      if(!r.ok||Number(r.headers?.get('content-length'))>6000000)return;
      return meta?await r.json():await r.arrayBuffer();
    }catch{return}
    finally{clearTimeout(timeout);signal.removeEventListener('abort',abort)}
  }
  const catalog=await get('https://tiles.openfreemap.org/planet',true);
  const format=catalog?.tiles?.[0];
  if(typeof format!=='string'||!/^https:\/\/tiles\.openfreemap\.org\/planet\/[a-z0-9_-]+\/\{z\}\/\{x\}\/\{y\}\.pbf$/i.test(format))return [];
  const results=[];let next=0;
  await Promise.all(Array.from({length:Math.min(4,plan.length)},async()=>{
    while(next<plan.length&&!signal.aborted){
      const tile=plan[next++];
      const bytes=await get(format.replace('{z}',tile.z).replace('{x}',tile.x).replace('{y}',tile.y));
      if(!bytes||signal.aborted)continue;
      const features=[];
      try{
        decodeTile(bytes,tile,origin,(layer,tags,type,parts)=>features.push({layer,tags,type,parts}));
        results.push({tile,features});
      }catch{ /* Use the road inventory inside a missing or damaged tile. */ }
    }
  }));
  return results.sort((a,b)=>a.tile.y-b.tile.y||a.tile.x-b.tile.x);
}

function attributes(tags){
  const kind=tags.class;
  if(tags.indoor||tags.brunnel==='tunnel'||tags.layer<0)return null;
  if(kind==='rail'||kind==='transit')return {kind:'rail',width:1.6};
  if(kind==='path'||kind==='pedestrian'||kind==='pier')return {kind:'path',width:kind==='pedestrian'?3:1.45};
  if(!types.has(kind))return null;
  const oneWay=[true,1,-1,'1','-1','yes','true'].includes(tags.oneway);
  const lanes=Number(tags.lanes);
  const ramp=!!tags.ramp,service=kind==='service'||kind==='track';
  const width=service?(tags.service==='driveway'?3:4.3):ramp?4.6:
    kind==='motorway'||kind==='trunk'?8:kind==='primary'?9.4:oneWay?4.6:6.85;
  return {kind:ramp?'ramp':kind,width,bridge:tags.brunnel==='bridge'||tags.layer>0,
    oneWay,reverse:Number(tags.oneway)===-1,service,
    taggedLanes:Number.isInteger(lanes)&&lanes>=1&&lanes<=10?lanes:undefined};
}
function land(layer,tags){
  if(tags.brunnel==='tunnel'||tags.hide_3d||tags.layer<0)return;
  if(layer==='building')return 'building';
  if(layer==='water')return 'water';
  if(layer==='transportation'&&['path','pedestrian','pier'].includes(tags.class))return 'plaza';
  if(layer==='landuse'&&tags.class==='parking')return 'parking';
  if(tags.class==='wood'||tags.class==='forest')return 'wood';
  if(['grass','park','garden','pitch','meadow','recreation_ground'].includes(tags.class))return 'grass';
}
function orientation(ring){
  let a=0,prev=ring.at(-1);
  for(const p of ring){a+=prev[0]*p[1]-prev[1]*p[0];prev=p}
  return a;
}

export function buildSurroundings(trace,inventory,tiles=[]){
  const result=empty();
  if(!trace.length)return result;
  const cells=new Set();
  for(const p of trace)cells.add(grid(p.x,p.y));
  const near=new Set();
  for(const cell of cells){
    const [x,y]=cell.split(',').map(Number);
    for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++)near.add((x+i)+','+(y+j));
  }
  const seen=new Set(),segments=new Set();
  const match=indexNetwork(inventory.filter(r=>r.profile?.count));
  function addLine(pts,style,backup=false){
    let current=[];
    function flush(){
      if(current.length>=2){
        let profile=style.profile;
        if(!profile&&!style.service&&!['path','rail','stream','ramp'].includes(style.kind)){
          // A midpoint can fall on a crossing or an adjacent carriageway.
          // Require a consistent lane inventory along most of the street.
          const votes=new Map(),steps=Math.min(15,current.length-1);
          for(let j=0;j<steps;j++){
            const m=1+Math.floor((j+.5)*(current.length-1)/steps),a=current[m-1],b=current[m];
            const hit=match({x:(a[0]+b[0])/2,y:(a[1]+b[1])/2,angle:Math.atan2(b[1]-a[1],b[0]-a[0])});
            if(!hit||hit.dist>4.5||hit.score>=3.25)continue;
            const q=hit.road.profile;
            if(style.oneWay&&!q.oneWay&&q.count>1)continue;
            const key=q.count+'/'+q.oneWay;
            const entry=votes.get(key)||{q,n:0};
            entry.n++;votes.set(key,entry);
          }
          for(const {q,n} of votes.values())if(n>=Math.max(2,steps*.68))profile=q;
        }
        const width=profile?.count?clamp(profile.count*(profile.width||3.4),3.2,28):style.width;
        result.lines.push({...style,width,profile,pts:current});
      }
      current=[];
    }
    for(let j=1;j<pts.length;j++){
      const a=pts[j-1],b=pts[j],d=distance(a,b);
      if(d<.05)continue;
      if(d>20000){flush();continue}
      const count=Math.ceil(d/6);
      for(let k=0;k<count;k++){
        const at=f=>[a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f];
        const u=at(k/count),v=at((k+1)/count),[x,y]=at((k+.5)/count);
        if(!near.has(grid(x,y))||backup&&result.tiles.some(([l,b,r,t])=>x>=l&&x<r&&y>=b&&y<t)){flush();continue}
        const id=[roadKey(u),roadKey(v)].sort().join('/');
        if(segments.has(id)){flush();continue}
        segments.add(id);
        if(!current.length)current.push(u);
        current.push(v);
      }
    }
    flush();
  }
  for(const {tile,features} of tiles){
    let roads=false;
    for(const {layer,tags,type,parts} of features){
      if(type===2){
        const attr=layer==='transportation'?attributes(tags):layer==='waterway'&&tags.brunnel!=='tunnel'?{kind:'stream',width:tags.class==='river'?6:1.7}:null;
        if(!attr)continue;
        if(types.has(tags.class))roads=true;
        for(const line of parts)addLine(line,attr);
      }else{
        const kind=land(layer,tags);
        if(!kind)continue;
        let polygon;
        for(const ring of parts){
          if(ring.length<3)continue;
          if(orientation(ring)>0){polygon?.holes.push(ring);continue}
          polygon=null;
          if(!ring.some(([x,y])=>near.has(grid(x,y))))continue;
          const key=kind+roadKey(ring[0])+roadKey(ring[1])+ring.length;
          if(seen.has(key))continue;
          seen.add(key);
          const height=kind==='building'?clamp(Number(tags.render_height)||5,2,65):0;
          polygon={kind,ring,holes:[],height,base:clamp(Number(tags.render_min_height)||0,0,height)};
          result.areas.push(polygon);
        }
      }
    }
    if(roads)result.tiles.push(tile.bounds);
  }
  // Use one network per area. Duplicate centerlines from different providers
  // are often several metres apart, enough to look like a second road.
  const local=inventory.filter(r=>!r.profile&&['S1100','S1200','S1400','S1630','S1640','S1730','S1740','S1780'].includes(r.kind));
  for(const road of local)addLine(road.pts,{kind:road.kind==='S1630'?'ramp':'street',width:road.kind==='S1630'?4.5:6.85},true);
  const onLocal=indexNetwork(local);
  for(const road of inventory){
    if(!road.profile)continue;
    const [x,y]=road.pts[0],b=road.pts[1];
    if(onLocal({x,y,angle:Math.atan2(b[1]-y,b[0]-x)}))continue;
    addLine(road.pts,{kind:'street',profile:road.profile,width:6.85},true);
  }
  if(tiles.length&&inventory.some(r=>r.profile?.count>=4))assignDividedCounts(result.lines,match);
  result.vector=tiles.length>0;
  return result;
}

// Keep the recorded road layer in front. Use the vector network for the
// continuation beyond the recording and for every other approach. Only
// shared vertices open a gap. An X in a plan view is not proof of a turn.
export function alignStreets(context){
  const {trace,area,lanes}=context;
  if(!lanes.length||!area.lines.length)return;
  const runs=new Map(),nodes=new Map();
  for(const row of lanes)if(row.ink==='asphalt'){
    if(!runs.has(row.run))runs.set(row.run,[]);
    runs.get(row.run).push([row.path[0][2],row.path.at(-1)[2]]);
  }
  for(const p of trace){
    if(!runs.get(p.run)?.some(([a,b])=>a<=p.localS&&p.localS<=b))continue;
    const k=grid(p.x,p.y);
    if(!nodes.has(k))nodes.set(k,[]);
    const list=nodes.get(k);
    if(list.length&&list.at(-1).run===p.run&&p.localS-list.at(-1).localS<.85)continue;
    list.push(p);
  }
  function closest(x,y,max,angle){
    let d=max,point=null;
    for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
      const bucket=nodes.get(grid(x+i*64,y+j*64));
      if(!bucket)continue;
      for(const p of bucket){
        const dist=Math.hypot(p.x-x,p.y-y);
        if(dist<d&&(!Number.isFinite(angle)||Math.abs(Math.cos(p.angle-angle))>.925)){
          d=dist;point=p;
        }
      }
    }
    return point;
  }
  const branches=new Map();
  for(const line of area.lines){
    if(['stream','path','rail'].includes(line.kind)||line.bridge)continue;
    const pts=line.pts,hide=[];
    for(let i=1;i<pts.length;i++){
      const a=pts[i-1],b=pts[i];
      const angle=Math.atan2(b[1]-a[1],b[0]-a[0]);
      const limit=Math.min(11,Math.max(3.35,line.width/2+1.25));
      hide[i]=!!closest((a[0]+b[0])/2,(a[1]+b[1])/2,limit,angle);
      for(const [u,v] of [[a,b],[b,a]]){
        const k=roadKey(u);
        if(!branches.has(k))branches.set(k,[]);
        branches.get(k).push({p:u,angle:Math.atan2(v[1]-u[1],v[0]-u[0]),width:line.width,aligned:hide[i]});
      }
    }
    line.covered=hide;
  }
  const cut=new Map();
  for(const arms of branches.values()){
    if(arms.length<3)continue;
    const [x,y]=arms[0].p,p=closest(x,y,11);
    if(!p||!arms.some(a=>a.aligned&&Math.abs(Math.cos(a.angle-p.angle))>.925))continue;
    const along=(x-p.x)*Math.cos(p.angle)+(y-p.y)*Math.sin(p.angle);
    for(const arm of arms){
      const side=Math.sin(arm.angle-p.angle);
      if(Math.abs(side)<.47)continue;
      const center=p.localS+along;
      const span=arm.width/2/Math.abs(side)+.7;
      if(!cut.has(p.run))cut.set(p.run,[]);
      cut.get(p.run).push({center,span,side});
    }
  }
  context.openings=cut;
  context.lanes=clipOpenings(lanes,cut);
}

export function clipOpenings(lanes,cut){
  if(!cut?.size)return lanes;
  const split=[];
  for(const row of lanes){
    const intervals=cut.get(row.run);
    if(!intervals||row.ink==='asphalt'){split.push(row);continue}
    const surf=lanes.find(q=>q.ink==='asphalt'&&q.run===row.run&&q.path[0][2]<=row.path[0][2]&&q.path.at(-1)[2]>=row.path.at(-1)[2]);
    const [x,y,s]=row.path[0],q=surf?.path.findIndex(p=>p[2]===s);
    const a=surf?.path[q],b=surf?.path[q+1];
    const side=a&&b?(b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]):0;
    // Clip at the actual branch limits, not at the nearest samples. This
    // keeps a narrow opening from eating several extra metres of curb.
    const end=row.path.at(-1)[2];
    const cuts=intervals.filter(i=>(row.ink!=='verge'||i.side*side>=0)&&
      i.center+i.span>s&&i.center-i.span<end).sort((a,b)=>a.center-a.span-(b.center-b.span));
    if(!cuts.length){split.push(row);continue}
    let j=1;
    function at(station){
      while(j<row.path.length-1&&row.path[j][2]<station)j++;
      const p=row.path[j-1],q=row.path[j];
      const f=(station-p[2])/(q[2]-p[2]);
      return p.map((v,k)=>k===2?station:v+f*(q[k]-v));
    }
    function keep(lo,hi){
      if(hi-lo<.1)return;
      const path=[at(lo)];
      while(j<row.path.length&&row.path[j][2]<hi){
        if(row.path[j][2]>lo)path.push(row.path[j]);
        j++;
      }
      path.push(at(hi));
      split.push({...row,path,joinedStart:lo>s||row.joinedStart,joinedEnd:hi<end||row.joinedEnd});
    }
    let next=s;
    for(const gap of cuts){
      keep(next,gap.center-gap.span);
      next=Math.max(next,gap.center+gap.span);
    }
    keep(next,end);
  }
  return split;
}
