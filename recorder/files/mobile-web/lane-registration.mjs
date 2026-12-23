// Advanced only. KAFAS renumbers the ego and adjacent stripes during a
// lane change. Associate stripes by distance from a mapped road instead.
// The translation from map space to the odometry frame must stay stable as
// the vehicle traverses the width of a lane, even when GPS hugs a centreline.
const median=a=>a.sort((a,b)=>a-b)[a.length>>1];
const clamp=x=>Math.max(0,Math.min(1,x));
const ease=x=>clamp(x)**2*(3-2*clamp(x));
const dot=(a,b)=>a.nx*b.nx+a.ny*b.ny;

function stripes(lines){
  const bins=new Map();
  for(const l of lines){
    if(l.type!=='paint'||l.quality<.45||![1,2,5,6,7,8].includes(l.style))continue;
    const key=l.slot+':'+l.style;
    if(!bins.has(key))bins.set(key,{dashed:l.style===1||l.style===5,ds:[]});
    bins.get(key).ds.push(l.d);
  }
  return [...bins.values()].map(v=>({d:median(v.ds),dashed:v.dashed})).sort((a,b)=>a.d-b.d);
}

// Require the entire ordered sequence of solid boundaries and intervening
// dividers. Neither the vehicle position nor an indicator can add a lane.
function anchor(row,marks,w,count){
  // A solid can become a dashed line at the start of a new lane.
  // Accept its unpainted far side only with a corroborating camera edge
  // approximately one lane further out, plus another divider and solid.
  if(marks.length===3&&marks[1].dashed&&marks[0].dashed!==marks[2].dashed){
    const side=marks[0].dashed?-1:1;
    const expected=(side<0?marks[0]:marks[2]).d+side*w;
    const edges=row.lines.filter(l=>l.type==='edge'&&l.quality>=.45&&Math.abs(l.d-expected)<.92);
    if(!edges.length)return;
    const end={d:expected,dashed:false};
    marks=side<0?[end,...marks]:[...marks,end];
  }
  if(marks.length<3||marks.length>4||count&&count!==marks.length-1)return;
  const last=marks.length-1;
  if(marks.some((m,j)=>m.dashed!==(j>0&&j<last)))return;
  const lo=marks[0].d,hi=marks[last].d;
  if(lo> -1||hi<1)return;
  for(let i=1;i<=last;i++){
    if(Math.abs(marks[i].d-marks[i-1].d-w)>.64)return;
  }
  const {hit,n}=row;
  const center=(lo+hi)/2,delta=center-hit.offset;
  if(Math.abs(delta)>w*1.24)return;
  return {s:row.s,count:last,span:(hi-lo)*hit.cosine,
    dx:row.dx+Math.sin(n.angle)*delta,dy:row.dy-Math.cos(n.angle)*delta};
}
function project(row,ref){
  const {hit}=row;
  return ((hit.mx-row.n.x-ref.dx)*hit.nx+(hit.my-row.n.y-ref.dy)*hit.ny)/hit.cosine;
}

// An outer stripe can move from adjacent-right to ego-right. Test its
// position against the carried grid, independently of the new slot number.
function supports(marks,center,span,count){
  const found=new Set();
  for(const m of marks){
    const f=(m.d-center)/span+.5,j=Math.round(f*count);
    if(j<0||j>count||m.dashed!==(j>0&&j<count))continue;
    if(Math.abs(f-j/count)*span<.78)found.add(j);
  }
  return found.size;
}

export function registerLanes(part,points,info,features){
  if(part.length<6||info.count>3||info.count===1)return;
  // A marking passing directly under the vehicle should not redefine a
  // well-supported pair of outside edges. Use the near-zero sample only
  // when corroborating a new open side with an independent curb.
  const marks=part.map(q=>stripes(q.lines.filter(l=>!l.crossing)));
  const seeds=part.map((q,i)=>{
    const m=marks[i];
    if(m.length>=3&&!m[0].dashed&&!m.at(-1).dashed)return anchor(q,m,points[i].width,info.count);
    const full=stripes(q.lines);
    if(full.length===3&&full[0].dashed!==full[2].dashed)return anchor(q,full,points[i].width,info.count);
  });
  const locks=[];
  for(let i=0;i<part.length;i++){
    const seed=seeds[i];
    if(!seed)continue;
    const near=[];
    for(let j=Math.max(0,i-10);j<=Math.min(part.length-1,i+10);j++){
      const o=seeds[j];
      if(o&&o.count===seed.count&&Math.abs(o.s-seed.s)<=15&&Math.abs(o.span-seed.span)<.68&&
        Math.abs(project(part[i],o)-project(part[i],seed))<.65)near.push(o);
    }
    if(near.length<4||near.at(-1).s-near[0].s<6)continue;
    locks[i]={s:seed.s,count:seed.count,dx:median(near.map(o=>o.dx)),dy:median(near.map(o=>o.dy)),
      span:median(near.map(o=>o.span))};
  }
  if(!locks.length)return;
  const candidates=[];
  const barriers=features.filter(f=>['split','merge','junction'].includes(f.kind));
  for(const dir of [1,-1]){
    let ref,lastSupport;
    for(let i=dir===1?0:points.length-1;i>=0&&i<points.length;i+=dir){
      const row=part[i],{s,hit}=row;
      if(locks[i]){ref=locks[i];lastSupport=s}
      if(!ref)continue;
      if(Math.abs(s-ref.s)>240||barriers.some(f=>Math.abs(f.s-s)<3)||
        i!==0&&i!==points.length-1&&dot(hit,part[i-dir].hit)<.975){ref=null;continue}
      const center=project(row,ref),span=ref.span/hit.cosine;
      if(Math.abs(center)>span/2-.75||Math.abs(center-hit.offset)>4.9){ref=null;continue}
      const supported=supports(marks[i],center,span,ref.count);
      if(supported>=2)lastSupport=s;
      const gap=Math.abs(s-lastSupport);
      if(gap>32){ref=null;continue}
      const alpha=ease((32-gap)/20)*ease((240-Math.abs(s-ref.s))/38);
      // When fewer slots are visible, prefer the fit which still explains
      // more physical dividers. A later narrower road must not pull an
      // intact dashed divider backwards through the lane change.
      const score=alpha*1000+supported*100-Math.abs(s-ref.s);
      if(!candidates[i]||candidates[i].score<score)candidates[i]={ref,score,alpha};
    }
  }
  // Taper a lost fit before an unsupported boundary instead of switching
  // a full lane-width correction off in a single sample.
  for(const dir of [1,-1]){
    let boundary;
    for(let i=dir===1?0:points.length-1;i>=0&&i<points.length;i+=dir){
      if(!candidates[i])boundary=points[i].s;
      else if(boundary!=null)candidates[i].alpha=Math.min(candidates[i].alpha,ease(Math.abs(boundary-points[i].s)/28));
    }
  }
  for(const [i,p] of points.entries()){
    const match=candidates[i];
    if(!match)continue;
    // Blend *map translations*, never vehicle-relative offsets. This
    // tapers a real lane drop without smoothing away the car's movement.
    let weight=0,center=0,span=0,dx=0,dy=0;
    const {alpha}=match,row=part[i];
    for(let j=Math.max(0,i-22);j<=Math.min(points.length-1,i+22);j++){
      const q=candidates[j],d=Math.abs(points[j].s-p.s);
      if(!q||d>28||dot(row.hit,part[j].hit)<.98)continue;
      if(barriers.some(f=>(f.s-p.s)*(f.s-points[j].s)<=0))continue;
      const w=Math.exp(-.5*(d/10)**2)*q.alpha;
      weight+=w;center+=w*project(row,q.ref);span+=w*q.ref.span;
      dx+=w*q.ref.dx;dy+=w*q.ref.dy;
    }
    if(!weight)continue;
    center/=weight;span/=weight*row.hit.cosine;
    // Keep measured paint and objects immutable. Change just the estimated
    // road envelope and the background map's registration to that envelope.
    p.l+=(center+span/2-p.l)*alpha;
    p.r+=(center-span/2-p.r)*alpha;
    p.center=(p.l+p.r)/2;
    p.axis+=(center-p.axis)*alpha;
    const x=row.dx+Math.sin(p.n.angle)*p.bias,y=row.dy-Math.cos(p.n.angle)*p.bias;
    p.registration=[x+(dx/weight-x)*alpha,y+(dy/weight-y)*alpha];
    p.bias+=(center-part[i].hit.offset-p.bias)*alpha;
    p.registered=alpha>.5;
    if(p.registered){
      p.hasLeft=p.lines.some(l=>l.type==='edge'&&Math.abs(l.d-p.l)<1.1);
      p.hasRight=p.lines.some(l=>l.type==='edge'&&Math.abs(l.d-p.r)<1.1);
    }
  }
}
