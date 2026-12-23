import {registerLanes} from './lane-registration.mjs?v=8';
import {roadShape,joinSurfaces} from './road-shape.mjs?v=8';
import {calibrate} from './lane-fusion.mjs?v=8';
// Fit public road geometry to the precomputed drive. This only produces
// display surfaces. The vehicle, recorded lines, signs and actors never move.
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const cell=32;
const key=(x,y)=>Math.floor(x/cell)+','+Math.floor(y/cell);
const median=v=>v.sort((a,b)=>a-b)[v.length>>1];

export function laneProfile(a) {
  // HPMS THROUGH_LANES normally covers the two directions together.
  // Never draw that whole total on a single divided carriageway.
  const n=a.THROUGH_LANES, d=a.DIR_THROUGH_LANES;
  const divided=a.MEDIAN_TYPE>1 || a.F_SYSTEM===1;
  const valid=v=>Number.isInteger(v)&&v>=1&&v<=10;
  const count=divided ? valid(d)?d:valid(n)&&n%2===0?n/2:0 : valid(n)?n:0;
  const width=a.LANE_WIDTH>=9&&a.LANE_WIDTH<=14?a.LANE_WIDTH*.3048:null;
  return {count,width,oneWay:divided||a.FACILITY_TYPE===1||a.FACILITY_TYPE===4,
    reported:!!count&&(!divided||valid(d)),major:a.F_SYSTEM>0&&a.F_SYSTEM<=4};
}

export function indexNetwork(roads) {
  const bins=new Map();
  for(const road of roads){
    if(!road.profile&&!['S1100','S1200','S1400','S1630'].includes(road.kind))continue;
    for(let i=1;i<road.pts.length;i++){
      const [x,y]=road.pts[i-1],[bx,by]=road.pts[i],dx=bx-x,dy=by-y;
      const len=Math.hypot(dx,dy);
      if(len<.2||len>20000)continue;
      const seg={x,y,len,c:dx/len,s:dy/len,road};
      const steps=Math.ceil(len/16);
      let last;
      for(let j=0;j<=steps;j++){
        const k=key(x+j*dx/steps,y+j*dy/steps);
        if(k===last)continue;
        if(!bins.has(k))bins.set(k,[]);
        bins.get(k).push(seg);last=k;
      }
    }
  }
  return (p,multiple=false)=>{
    const c=Math.cos(p.angle),s=Math.sin(p.angle);
    const candidates=new Map(),cx=Math.floor(p.x/cell),cy=Math.floor(p.y/cell);
    for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){
      const group=bins.get((cx+u)+','+(cy+v));
      if(!group)continue;
      for(const seg of group){
        const forward=c*seg.c+s*seg.s,sign=Math.sign(forward),dot=Math.abs(forward);
        if(dot<.90)continue;
        const dx=p.x-seg.x,dy=p.y-seg.y,t=clamp(dx*seg.c+dy*seg.s,0,seg.len);
        const x=t*seg.c-dx,y=t*seg.s-dy;
        const dist=Math.hypot(x,y),along=x*c+y*s;
        const profile=seg.road.profile;
        if(dist>(profile?.count>=4?12:8)||Math.abs(along)>3)continue;
        const score=dist+42*(1-dot)+Math.abs(along)-(profile?.count?1.25:0)+(seg.road.vectorFallback?1.6:0);
        const old=candidates.get(seg.road);
        if(!old||score<old.score)candidates.set(seg.road,{score,dist,offset:y*c-x*s,road:seg.road,
          mx:p.x+x,my:p.y+y,nx:-seg.s*sign,ny:seg.c*sign,cosine:dot});
      }
    }
    const rows=[...candidates.values()].sort((a,b)=>a.score-b.score||a.offset-b.offset||
      (a.road.profile?.count||0)-(b.road.profile?.count||0));
    return multiple?rows.slice(0,8):rows[0];
  };
}

// Solve each continuous piece of the drive as a sequence. At a junction the
// heading is allowed to change. Switching to a different parallel street and
// back to explain one noisy point costs more than the temporary GPS error.
function routeFit(batch){
  let previous=[];
  for(const row of batch){
    for(const hit of row.options){
      let cost=previous.length?Infinity:0;
      for(const before of previous){
        // Compare projected road positions against the wheel/steering
        // path. Raw GPS offsets can jump in sync with a bad GPS fix.
        const jump=Math.abs(hit.relative-before.relative);
        const same=hit.road===before.road;
        const penalty=same?Math.min(3,jump*.42):.65+Math.min(10,jump*1.85);
        if(before.total+penalty<cost){
          cost=before.total+penalty;
          hit.parent=before;
        }
      }
      hit.total=cost+hit.score;
    }
    previous=row.options;
  }
  let hit=previous.reduce((a,b)=>!a||b.total<a.total?b:a,null);
  for(let i=batch.length-1;i>=0;i--){
    const row=batch[i];
    row.hit=hit;
    hit=hit.parent;
  }
  for(const [i,row] of batch.entries()){
    const winner=row.hit,info=winner.road.profile;
    if(!info?.count)continue;
    const peers=batch.slice(Math.max(0,i-6),i+7);
    const conflict=peers.filter(q=>q.options.some(h=>h!==q.hit&&h.road.profile?.count&&
      (h.road.profile.count!==info.count||Math.abs(h.offset-q.hit.offset)>2.5)&&
      Math.abs(h.score-q.hit.score)<1.35));
    // A count inconsistent with both recorded curbs or a sustained tie is
    // not evidence for additional lanes. Keep only the measured envelope.
    const widths=[];
    for(const q of peers){
      const edges=q.lines.filter(l=>l.type==='edge'&&l.quality>=.45).map(l=>l.d);
      const left=edges.filter(d=>d>0),right=edges.filter(d=>d<0);
      if(left.length&&right.length)widths.push(median(left)-median(right));
    }
    const tooWide=widths.length>=3&&median(widths)+1.35<info.count*2.75;
    if(tooWide||conflict.length>=Math.ceil(peers.length*.55)){
      row.uncertain=tooWide?'edges':'parallel';
    }
  }
}

// Project the existing geometry into signed lateral offsets at fixed stations.
// Measured road edges bound the fill and existing markings suppress duplicates.
function recordedAt(overview){
  const cells=new Map();
  for(const path of overview.paths||[]){
    if(path.originalOnly)continue;
    for(let j=0;j<path.dist.length;j++){
      const k=path.run+':'+Math.round(path.dist[j]);
      if(!cells.has(k))cells.set(k,[]);
      cells.get(k).push([path.pts[j*2],path.pts[j*2+1],path.type,path.slot,path.style,path.repair?0:(path.weights?.[j]??1)]);
    }
  }
  return p=>{
    const values=[];
    for(let j=-1;j<=1;j++){
      for(const [x,y,type,slot,style,quality] of cells.get(p.run+':'+(Math.round(p.localS)+j))||[]){
        const d=(y-p.y)*Math.cos(p.angle)-(x-p.x)*Math.sin(p.angle);
        if(Math.abs(d)>.65)values.push({d,type,slot,style,quality});
        else if(type==='paint')values.push({d,type,slot,style,quality,crossing:true});
      }
    }
    return values;
  };
}

export function mapLanes(overview,trace,roads,fits=[],displayPaths=null){
  if(!roads.length||!trace.length)return [];
  const match=indexNetwork(roads),recorded=recordedAt(overview);
  // A second pass may use corrected lines to suppress duplicate paint.
  // Route choice and calibration always use the untouched measurements.
  const displayed=displayPaths?recordedAt({paths:displayPaths}):null;
  const pieces=[];
  let batch=[],last;
  function finishBatch(){
    if(!batch.length)return;
    routeFit(batch);
    let chunk=[],kind;
    const flush=()=>{
      if(chunk.length>2&&chunk.at(-1).s-chunk[0].s>=8)pieces.push({part:chunk,batch});
      chunk=[];
    };
    for(const q of batch){
      const a=q.hit.road.profile||{};
      const k=q.uncertain||[a.count||0,!!a.oneWay,!!a.reported].join('/');
      if(kind!==k||chunk.length&&Math.abs(q.hit.relative-chunk.at(-1).hit.relative)>2.5)flush();
      kind=k;chunk.push(q);
    }
    flush();batch=[];last=null;
  }
  for(const p of trace){
    if(p.split||last&&(p.run!==last.run||p.localS-last.localS>6))finishBatch();
    if(last&&p.localS-last.localS<1.2)continue;
    const n=overview.nodes[p.nodeIndex],options=match(p,true);
    if(!n||!options.length){finishBatch();continue}
    const correction=(p.y-n.y)*Math.cos(p.angle)-(p.x-n.x)*Math.sin(p.angle);
    const lines=recorded(n);
    // Repeated paired curbs help choose between nearby carriageways.
    // Cap the vote so one noisy pair cannot override the GPS trajectory.
    const edges=lines.filter(l=>l.type==='edge'&&l.quality>=.45);
    const left=median(edges.filter(l=>l.d>0).map(l=>l.d));
    const right=median(edges.filter(l=>l.d<0).map(l=>l.d));
    for(const hit of options){
      hit.relative=hit.offset+correction;
      if(options.length>1&&left-right>=3&&hit.road.profile?.count){
        const {count,width}=hit.road.profile;
        const observed=Math.abs(left-right-count*(n.laneWidth||width||3.45));
        const error=Math.abs((left+right)/2-hit.offset);
        hit.score+=Math.min(2.4,.48*observed+.55*error);
      }
    }
    batch.push({s:p.localS,n,options,lines,dx:p.x-n.x,dy:p.y-n.y});
    last=p;
  }
  finishBatch();
  const output=[];
  const segments=[];
  for(const {part,batch} of pieces){
    const uncertain=part[0].uncertain;
    const info=uncertain?{}:part[0].hit.road.profile||{},count=info.count||0,run=part[0].n.run;
    // Never spread one width sample across a whole road. Use a local
    // window and fall back to the section inventory if measurements lapse.
    const widthAt=i=>{
      const nearby=part.slice(Math.max(0,i-10),i+11);
      const widths=nearby.map(q=>q.n.laneWidth).filter(w=>w>=2.85&&w<=4.25);
      const inventory=nearby.map(q=>q.hit.road.profile?.width).filter(Number.isFinite);
      return widths.length>=3?median(widths):inventory.length?median(inventory):3.45;
    };
    const widths=part.map((_,i)=>widthAt(i));
    const rawBias=uncertain?part.map(()=>0):calibrate(part,widths,info);
    const bias=rawBias.map((_,i)=>{
      const window=rawBias.slice(Math.max(0,i-3),i+4);
      return window.reduce((s,v)=>s+v,0)/window.length;
    });
    // An unmarked two-way street gets a road envelope only. Never infer
    // a painted centre stripe just from the lane count.
    const points=roadShape(part,widths,bias,info,displayed);
    if(!uncertain)registerLanes(part,points,info,(overview.features||[]).filter(f=>f.run===run));
    const segment={points,run,count,info,uncertain,batch};
    const first=points[0];
    if(!(overview.features||[]).some(f=>f.run===run&&['junction','split','merge','opening'].includes(f.kind)&&
       Math.abs(first.s-f.s)<15))joinSurfaces(segments.at(-1),segment);
    segments.push(segment);
  }
  for(const {points,run,count,info,uncertain,connection,connected} of segments){
    if(!uncertain)fits.push({run,count,samples:points.map(p=>({
      x:p.n.x,y:p.n.y,a:p.n.angle,s:p.s,width:p.width,center:p.axis,bias:p.bias,registration:p.registration
    }))});
    const nearCrossing=s=>(overview.streets||[]).some(r=>r.id===run&&s>=r.near-r.radius&&s<=r.far+r.radius);
    const emit=(ink,select)=>{
      let path=[];
      const finish=()=>{
        if(path.length>1&&path.at(-1)[2]-path[0][2]>=4){
          const row={run,ink,count,uncertain,reported:!!info.reported,path};
          if(ink==='asphalt'||ink==='verge'){
            if(connected&&path[0][2]===points[0].s)row.joinedStart=true;
            if(connection&&path.at(-1)[2]===connection.s)row.joinedEnd=true;
          }
          output.push(row);
        }
        path=[];
      };
      const sequence=connection&&(ink==='asphalt'||ink==='verge')?points.concat(connection):points;
      for(const p of sequence){
        if(nearCrossing(p.s)){finish();continue}
        const d=select(p);
        if(d==null||!Number.isFinite(d)){finish();continue}
        const a=p.n.angle,x=p.n.x-Math.sin(a)*d,y=p.n.y+Math.cos(a)*d;
        const point=[x,y,p.s,p.l-p.r];
        if(ink==='asphalt')for(const edge of [p.l,p.r]){
          point.push(p.n.x-Math.sin(a)*edge,p.n.y+Math.cos(a)*edge);
        }
        path.push(point);
      }
      finish();
    };
    emit('asphalt',p=>(p.l+p.r)/2);
    if(uncertain)continue;
    const clear=(p,d)=>!p.lines.some(l=>Math.abs(l.d-d)<1.1);
    emit('verge',p=>!p.hasLeft&&clear(p,p.l)?p.l:null);
    emit('verge',p=>!p.hasRight&&clear(p,p.r)?p.r:null);
    if(!count||!info.oneWay&&count%2)continue;
    // Distinguish opposing traffic on multi-lane roads. The thin teal guide
    // is never drawn on a one- or two-lane street or over a measured stripe.
    if(!info.oneWay&&count>=4)emit('divide',p=>
      Math.abs(p.center)>1.1&&clear(p,p.center)?p.center:null);
    for(let j=1;j<count;j++){
      if(!info.oneWay&&j===count/2)continue;
      emit('guide',p=>{
        const d=p.center+(j-count/2)*p.width;
        return Math.abs(d)>1.12&&d>p.r+.95&&d<p.l-.95&&clear(p,d)?d:null;
      });
    }
  }
  return output;
}
