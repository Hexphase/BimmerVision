// Advanced playback only. Distances are metres along an uninterrupted run.
// All changes are on display copies. Neither the camera input nor GPS is edited.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
const lerp=(a,b,t)=>a+(b-a)*t;
const ease=t=>t*t*(3-2*t);
const xy=(q,d)=>[q.x-Math.sin(q.a)*d,q.y+Math.cos(q.a)*d];
const lateral=(q,x,y)=>(y-q.y)*Math.cos(q.a)-(x-q.x)*Math.sin(q.a);
const angle=(a,b)=>Math.atan2(Math.sin(b-a),Math.cos(b-a));

// Each camera track gets a single vote per station, independent of how
// many points landed in the sampling window. Never fit to an inferred line.
export function calibrate(part,widths,profile){
  const count=profile.count||0;
  const samples=part.map(({lines,hit},i)=>{
    const w=widths[i],observed=new Map();
    for(const l of lines){
      if(l.crossing||l.type!=='edge'&&l.type!=='paint'||l.quality<.45)continue;
      const key=l.type+':'+(l.slot??Math.sign(l.d));
      if(!observed.has(key))observed.set(key,[]);
      observed.get(key).push(l.d);
    }
    const edges=[],marks=[];
    for(const [key,values] of observed){
      const d=median(values);
      (key.startsWith('edge')?edges:marks).push(d);
    }
    const left=edges.find(d=>d>0),right=edges.find(d=>d<0);
    const errors=[];
    if(left&&right&&left-right>=3&&(!count||Math.abs(left-right-count*w)<2.4)){
      errors.push((left+right)/2-hit.offset);
    }else if(count&&edges.length===1){
      errors.push(edges[0]-Math.sign(edges[0])*count*w/2-hit.offset);
    }
    // In the US two-way inventory the left ego stripe is the road axis
    // when driving in the right lane. Resolve the half-lane tie only with
    // a stable pair bracketing the vehicle and no contradictory curb.
    if(count===2&&!profile.oneWay&&!edges.length){
      const l=observed.get('paint:0'),r=observed.get('paint:1');
      if(l&&r){
        const a=median(l),b=median(r);
        if(a>1&&b< -1&&Math.abs(a-b-w)<.38&&Math.abs(a-hit.offset)<1.85&&hit.offset>-.1){
          return a-hit.offset;
        }
      }
    }
    // A stripe is an anchor only if it maps unambiguously to a grid line.
    // Never infer lane count or opposing traffic from one white stripe.
    if(count)for(const d of marks){
      const index=Math.round((d-hit.offset)/w+count/2);
      if(index<0||index>count)continue;
      const err=d-hit.offset-(index-count/2)*w;
      if(Math.abs(err)<.38*w)errors.push(err);
    }
    if(!errors.length)return null;
    const offset=median(errors);
    if(Math.abs(offset)>1.85||errors.some(e=>Math.abs(e-offset)>.75))return null;
    return offset;
  });
  return part.map(({s},i)=>{
    const local=[];
    for(let j=Math.max(0,i-18);j<=Math.min(i+18,part.length-1);j++){
      const delta=Math.abs(s-part[j].s);
      if(delta<=23&&samples[j]!=null)local.push({d:delta,v:samples[j],s:part[j].s});
    }
    if(local.length<4)return 0;
    const m=median(local.map(p=>p.v));
    const kept=local.filter(p=>Math.abs(p.v-m)<.43);
    if(kept.length<4||kept.length<local.length*.6||kept.at(-1).s-kept[0].s<5)return 0;
    let sum=0,weights=0;
    for(const p of kept){
      const w=Math.exp(-.5*(p.d/9)**2);weights+=w;sum+=w*p.v;
    }
    const nearest=Math.min(...kept.map(p=>p.d));
    return clamp(sum/weights,-1.6,1.6)*ease(clamp((21-nearest)/12,0,1));
  });
}

function sample(row,s){
  const a=row.samples;
  if(s<a[0].s||s>a.at(-1).s)return null;
  let l=0,r=a.length-1;
  while(r-l>1){const i=(l+r)>>1;if(a[i].s>s)r=i;else l=i}
  const p=a[l],q=a[r],t=(s-p.s)/(q.s-p.s);
  const registration=p.registration&&q.registration?
    [lerp(p.registration[0],q.registration[0],t),lerp(p.registration[1],q.registration[1],t)]:null;
  return {s,registration,x:lerp(p.x,q.x,t),y:lerp(p.y,q.y,t),a:p.a+angle(p.a,q.a)*t,
    center:lerp(p.center,q.center,t),width:lerp(p.width,q.width,t),bias:lerp(p.bias,q.bias,t)};
}
function reference(row,q,k){return q.center+k*q.width}
function pick(row,q,d,edge){
  if(!q||Math.abs(d)<.65)return null;
  if(edge)return Math.sign(d)*(row.count||2)/2;
  if(!row.count)return null;
  const k=Math.round((d-q.center)/q.width+row.count/2)-row.count/2;
  return Math.abs(k)<=row.count/2?k:null;
}

export function reconcile(overview,context){
  const runs=new Map(),changes=[];
  for(const row of context.fits||[]){
    if(row.samples.length<2)continue;
    if(!runs.has(row.run))runs.set(row.run,[]);
    runs.get(row.run).push(row);
  }
  const find=(id,s,end=s)=>runs.get(id)?.find(r=>r.samples[0].s<=s&&r.samples.at(-1).s>=end);
  const biasAt=(run,s)=>{
    const row=find(run,s);
    if(!row)return 0;
    const d=Math.min(s-row.samples[0].s,row.samples.at(-1).s-s);
    return sample(row,s).bias*ease(clamp(d/7,0,1));
  };
  const mapTranslation=(run,s,dx,dy,angle)=>{
    const row=find(run,s);
    if(!row)return [dx,dy];
    const q=sample(row,s),d=Math.min(s-row.samples[0].s,row.samples.at(-1).s-s);
    const u=ease(clamp(d/7,0,1));
    const target=q.registration||[dx+Math.sin(angle)*q.bias,dy-Math.cos(angle)*q.bias];
    return [lerp(dx,target[0],u),lerp(dy,target[1],u)];
  };
  const blocked=(run,start,end,slot)=>{
    const side=slot%2?-1:1;
    if(context.openings?.get(run)?.some(g=>(slot<4||g.side*side>0)&&g.center+g.span>=start&&g.center-g.span<=end))return true;
    if((overview.streets||[]).some(r=>r.id===run&&(r.hi??r.far+r.radius)>=start&&(r.lo??r.near-r.radius)<=end))return true;
    return (overview.features||[]).some(f=>f.run===run&&
      ['junction','opening','split','merge'].includes(f.kind)&&
      (f.slot==null||f.slot===slot)&&f.s>=start-4&&f.s<=end+4);
  };
  const paths=[],groups=new Map(),corrections=new Map();
  const slice=(p,i,j)=>({...p,dist:p.dist.slice(i,j+1),pts:p.pts.slice(2*i,2*j+2),
    weights:p.weights?.slice(i,j+1),fadeStart:i===0&&p.fadeStart,fadeEnd:j===p.dist.length-1&&p.fadeEnd});
  for(const path of overview.paths||[]){
    if(path.originalOnly)continue;
    // A Standard interpolation can already span a mapped side street.
    // Clip only the inferred part on the side where the branch connects.
    const mouths=context.openings?.get(path.run);
    if(mouths&&['seam','bridge','estimate'].includes(path.type)&&Number.isInteger(path.slot)){
      const side=path.slot%2?-1:1;
      const {dist,slot,run}=path;
      let first=0,opening;
      for(let i=1;i<dist.length;i++){
        if(!mouths.some(m=>(slot<4||side*m.side>0)&&m.center+m.span>dist[i-1]&&m.center-m.span<dist[i]))continue;
        if(i-first>1)paths.push(slice(path,first,i-1));
        if(!opening||first!==i-1){
          opening={run,slot,from:dist[i-1],to:dist[i],kind:'opening'};
          changes.push(opening);
        }else opening.to=dist[i];
        first=i;
      }
      if(first){
        if(first<dist.length-1)paths.push(slice(path,first,dist.length-1));
        continue;
      }
    }
    if(!['paint','edge'].includes(path.type)||!Number.isInteger(path.slot)||path.dist.length<2){
      paths.push(path);continue;
    }
    const p={...path,pts:path.pts.slice()};
    paths.push(p);
    const key=p.run+':'+p.slot;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(p);
    // Look for a brief excursion which returns to the same map boundary.
    // Require agreement both before and after. A sustained offset wins
    // over the inventory, as does a changing lane or a mapped opening.
    const obs=p.dist.map((s,i)=>{
      const row=find(p.run,s);
      if(!row)return null;
      const q=sample(row,s),d=lateral(q,p.pts[2*i],p.pts[2*i+1]);
      const k=pick(row,q,d,p.type==='edge');
      if(k==null)return null;
      return {s,row,q,k,d,e:d-reference(row,q,k)};
    });
    for(let i=3;i<obs.length-3;i++){
      const a=obs[i-1],first=obs[i];
      if(!a?.row.count||!first||Math.abs(a.e)>.4||Math.abs(first.e)<=.4)continue;
      let j=i;
      while(j<obs.length&&obs[j]?.row===a.row&&Math.abs(obs[j].e)>.4&&obs[j].s-a.s<9)j++;
      const b=obs[j];
      if(!b||b.row!==a.row||a.k!==b.k||Math.abs(b.e)>.4||Math.abs(b.e-a.e)>.28||j+2>=obs.length)continue;
      const support=[obs[i-3],obs[i-2],obs[j+1],obs[j+2]];
      if(support.some(v=>!v||v.row!==a.row||v.k!==a.k||Math.abs(v.e)>.41))continue;
      if(blocked(p.run,a.s,b.s,p.slot)||Math.abs(angle(a.q.a,b.q.a))>.32)continue;
      const peak=Math.max(...obs.slice(i,j).map(v=>Math.abs(v.d-reference(v.row,v.q,a.k))));
      if(peak<.68||peak>2.4||b.s-a.s>9)continue;
      for(let t=i;t<j;t++){
        const v=obs[t],u=(v.s-a.s)/(b.s-a.s);
        const d=reference(v.row,v.q,a.k)+lerp(a.e,b.e,u);
        const [x,y]=xy(v.q,d);
        p.pts[2*t]=x;p.pts[2*t+1]=y;
      }
      if(!corrections.has(p))corrections.set(p,[]);
      corrections.get(p).push([i-1,j]);
      changes.push({run:p.run,slot:p.slot,from:a.s,to:b.s,kind:'correction'});
      i=j;
    }
  }

  for(const group of groups.values()){
    group.sort((a,b)=>a.dist[0]-b.dist[0]);
    for(let i=1;i<group.length;i++){
      const a=group[i-1],b=group[i],start=a.dist.at(-1),end=b.dist[0],gap=end-start;
      const edge=a.type==='edge';
      if(gap<.15||gap>(edge?12:18)||a.type!==b.type||a.style!==b.style||a.color!==b.color)continue;
      if(a.dist.length<3||b.dist.length<3||blocked(a.run,start,end,a.slot))continue;
      const row=find(a.run,start,end);
      if(!row)continue;
      const left=sample(row,start),right=sample(row,end);
      if(Math.abs(angle(left.a,right.a))>.68)continue;
      const da=lateral(left,a.pts.at(-2),a.pts.at(-1)),db=lateral(right,b.pts[0],b.pts[1]);
      const k=pick(row,left,da,edge);
      if(k==null||k!==pick(row,right,db,edge)||da*db<=0)continue;
      const ea=da-reference(row,left,k),eb=db-reference(row,right,k);
      if(Math.max(Math.abs(ea),Math.abs(eb))>.78||Math.abs(ea-eb)>.55)continue;
      const slope=(p,tail)=>{
        const n=p.dist.length,j=tail?n-1:0,h=tail?Math.max(0,n-5):Math.min(n-1,4);
        const q=sample(row,p.dist[h]);
        if(!q)return Infinity;
        const d=lateral(q,p.pts[2*h],p.pts[2*h+1]);
        return ((tail?ea:eb)-(d-reference(row,q,k)))/(p.dist[j]-p.dist[h]);
      };
      const m=slope(a,true),n=slope(b,false);
      if(!(Math.max(Math.abs(m),Math.abs(n))<.18))continue;
      // A previous Standard interpolation may already occupy this gap.
      // Replace only whole inferred spans bounded by the same two ends.
      const overlaps=paths.filter(v=>v!==a&&v!==b&&v.run===a.run&&v.slot===a.slot&&
        v.dist[0]<end-.01&&v.dist.at(-1)>start+.01);
      if(overlaps.some(v=>!['seam','bridge'].includes(v.type)||v.dist[0]<start-.05||v.dist.at(-1)>end+.05))continue;
      const pts=[],dist=[],steps=Math.ceil(gap/.5);
      for(let t=0;t<=steps;t++){
        const u=t/steps,s=t===steps?end:lerp(start,end,u),q=sample(row,s);
        const residual=lerp(ea,eb,ease(u))+Math.min(gap,6)*u*(1-u)*((1-u)*m-u*n);
        pts.push(...xy(q,reference(row,q,k)+residual));dist.push(s);
      }
      pts[0]=a.pts.at(-2);pts[1]=a.pts.at(-1);
      pts[pts.length-2]=b.pts[0];pts[pts.length-1]=b.pts[1];
      a.fadeEnd=b.fadeStart=false;
      for(const v of overlaps)paths.splice(paths.indexOf(v),1);
      paths.push({...a,dist,pts,weights:undefined,fadeStart:false,fadeEnd:false,repair:true});
      changes.push({run:a.run,slot:a.slot,from:start,to:end,kind:'join'});
    }
  }
  // Separate adjusted metres so their estimate colour and confidence do
  // not leak onto measured segments, or feed back into camera calibration.
  const display=paths.flatMap(p=>{
    if(!corrections.has(p))return [p];
    let first=0;
    const pieces=[];
    for(const [i,j] of corrections.get(p)){
      if(i>first)pieces.push(slice(p,first,i));
      pieces.push({...slice(p,i,j),repair:true});
      first=j;
    }
    if(first<p.dist.length-1)pieces.push(slice(p,first,p.dist.length-1));
    return pieces;
  });
  return {paths:display,changes,biasAt,mapTranslation,blocked,find};
}

// The network suppresses duplicate lines within a sampling window. Extend
// only the map end through that window, stopping exactly at the camera end.
export function joinEnds({lanes,fusion}){
  const {paths,changes,find,blocked}=fusion;
  const candidates=paths.filter(p=>!p.repair&&p.dist.length>=3&&
    Number.isInteger(p.slot)&&['edge','paint'].includes(p.type));
  const starts=new Set(),ends=new Set();
  for(const row of lanes){
    const {run,ink,path}=row;
    if(ink==='asphalt'||row.uncertain)continue;
    for(const dir of [-1,1]){
      const start=dir<0,tip=start?path[0]:path.at(-1),s=tip[2];
      const used=start?ends:starts;
      let best;
      for(const p of candidates){
        if(p.run!==run||used.has(p))continue;
        if(ink==='verge'?p.type!=='edge':p.type!=='paint'||(ink==='guide'?p.style!==1:p.style!==2))continue;
        const j=start?p.dist.length-1:0,end=p.dist[j],gap=dir*(end-s);
        if(gap<0||gap>4.5)continue;
        const from=Math.min(s,end),to=Math.max(s,end),fit=find(run,from,to);
        if(!fit||blocked(run,from,to,p.slot))continue;
        if(paths.some(other=>other!==p&&other.run===run&&other.slot===p.slot&&
          other.dist[0]<to-.01&&other.dist.at(-1)>from+.01))continue;
        const q=sample(fit,s),r=sample(fit,end);
        const d=lateral(q,tip[0],tip[1]),v=lateral(r,p.pts[j*2],p.pts[j*2+1]);
        if(d*v<=0||Math.abs(v-d)>.75||Math.abs(angle(q.a,r.a))>.22)continue;
        const h=j+2*dir;
        const theta=Math.atan2(dir*(p.pts[2*h+1]-p.pts[2*j+1]),dir*(p.pts[2*h]-p.pts[2*j]));
        if(Math.abs(angle(r.a,theta))>.26)continue;
        const score=Math.abs(v-d)+.15*gap;
        if(!best||score<best.score)best={p,j,end,gap,from,to,fit,d,v,score};
      }
      if(!best)continue;
      const {p,j,end,gap,from,to,fit,d,v}=best;
      used.add(p);
      // Taper the lateral mismatch into the map over the last few metres.
      const span=Math.min(6,(path.at(-1)[2]-path[0][2])/2);
      for(let i=0;i<path.length;i++){
        const point=start?path[i]:path.at(-1-i),distance=Math.abs(point[2]-s);
        if(distance>=span)break;
        const q=sample(fit,point[2]);
        if(!q)break;
        const shift=(v-d)*ease(1-distance/span);
        point[0]-=Math.sin(q.a)*shift;point[1]+=Math.cos(q.a)*shift;
      }
      const steps=Math.ceil(gap/.5);
      for(let i=1;i<steps;i++){
        const station=lerp(s,end,i/steps);
        const point=[...xy(sample(fit,station),v),station,tip[3]];
        if(start)path.unshift(point);else path.push(point);
      }
      const point=[p.pts[2*j],p.pts[2*j+1],end,tip[3]];
      if(!steps)Object.assign(tip,point);
      else if(start)path.unshift(point);else path.push(point);
      row[start?'joinedStart':'joinedEnd']=true;
      p[start?'fadeEnd':'fadeStart']=false;
      if(ink==='guide'){row.period=9;row.painted=p.dash??3.75}
      changes.push({run,slot:p.slot,from,to,kind:'handoff'});
    }
  }
}
