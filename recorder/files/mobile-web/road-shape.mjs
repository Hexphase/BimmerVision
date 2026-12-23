// Advanced only. All offsets are measured along the normal to the driven
// trajectory at the given station. Keep width independent of lane count.
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const mix=(a,b,u)=>a+(b-a)*u;
const ease=u=>u*u*(3-2*u);
const median=values=>values.sort((a,b)=>a-b)[values.length>>1];

function observations(row){
  const edge=side=>median(row.lines.filter(p=>p.type==='edge'&&p.quality>=.45&&side*p.d>1)
    .map(p=>p.d));
  const left=edge(1),right=edge(-1);
  const span=left-right;
  return {left,right,span:span>=2.8&&span<=32?span:null};
}

// The closest reliable pair on either side of a dropout anchors the width.
// Reject isolated pairs and relax back to inventory over distance, never time.
function anchorWidths(part){
  const observed=part.map(observations);
  const anchors=observed.map(({span},i)=>{
    if(span==null)return null;
    const group=[];
    for(let j=Math.max(0,i-5);j<=Math.min(i+5,part.length-1);j++){
      const other=observed[j].span;
      if(other!=null&&Math.abs(part[j].s-part[i].s)<=8&&Math.abs(span-other)<.85)group.push(other);
    }
    return group.length>=3?median(group):null;
  });
  return observed.map((o,i)=>{
    let a=i,b=i;
    const s=part[i].s;
    while(a>=0&&anchors[a]==null&&s-part[a].s<32)a--;
    while(b<part.length&&anchors[b]==null&&part[b].s-s<32)b++;
    const da=anchors[a]==null?Infinity:s-part[a].s;
    const db=anchors[b]==null?Infinity:part[b].s-s;
    const near=Math.min(da,db);
    if(near>=32)return {...o,blend:0};
    const both=da+db<=40&&Math.abs(anchors[a]-anchors[b])<=1.8;
    const span=both?mix(anchors[a],anchors[b],da/(da+db||1)):anchors[da<db?a:b];
    const blend=both?1:ease(clamp((32-near)/22,0,1));
    return {...o,measured:span,blend};
  });
}

export function roadShape(part,widths,bias,info,displayed){
  const count=info.count||0,anchors=anchorWidths(part);
  const rows=part.map(({s,n,lines:source},i)=>{
    const width=widths[i],lines=displayed?displayed(n):source;
    const {left,right,measured,blend}=anchors[i];
    const nominal=(count||2)*width;
    const span=mix(nominal,measured??nominal,blend);
    const neighbors=part.slice(Math.max(0,i-5),i+6);
    const axis=median(neighbors.map(q=>q.hit.offset))+bias[i];
    // At a curb dropout, carry the observed width relative to the remaining
    // curb. Avoid recentering on GPS when the vehicle is off-centre.
    let center=axis;
    if(left&&right)center=(left+right)/2;
    else if(left&&(count||blend))center=mix(axis,left-span/2,count?1:blend);
    else if(right&&(count||blend))center=mix(axis,right+span/2,count?1:blend);
    center=clamp(center,Math.min(0,1.32-span/2),Math.max(0,span/2-1.32));
    let l=left??center+span/2,r=right??center-span/2;
    // Never extend the pavement to a solitary distant projection.
    if(measured!=null&&Math.abs(l-r-measured)>1.1&&blend>.6){
      if(Math.abs(l-axis-span/2)>Math.abs(r-axis+span/2))l=r+span;
      else r=l-span;
    }
    return {s,n,lines,l,r,axis,bias:bias[i],center:(l+r)/2,width,hasLeft:!!left,hasRight:!!right};
  });
  return rows.map((p,i)=>{
    // Smooth in metres, with a shorter window on bends and no averaging
    // across match boundaries. This retains a sustained taper.
    const window=rows.slice(Math.max(0,i-6),i+7);
    let l=0,r=0,width=0,weight=0;
    for(const q of window){
      const turn=1-Math.cos(q.n.angle-p.n.angle);
      const w=Math.exp(-.5*((q.s-p.s)/3.5)**2-18*turn);
      l+=w*(q.l-p.l);r+=w*(q.r-p.r);width+=w*(q.width-p.width);weight+=w;
    }
    l=p.l+l/weight;r=p.r+r/weight;
    return {...p,l,r,center:(l+r)/2,width:p.width+width/weight};
  });
}

// A change in an inventory attribute is not a gap in the road. Taper
// estimated widths either side of the shared station. Keep measured sides
// fixed and never link across a break in the match, a sharp turn or a fork.
export function joinSurfaces(a,b){
  if(!a||a.batch!==b.batch||a.uncertain||b.uncertain||a.run!==b.run)return;
  const last=a.points.at(-1),first=b.points[0],gap=first.s-last.s;
  if(gap<=0||gap>3.5||Math.cos(first.n.angle-last.n.angle)<.98||
    Math.abs(first.axis-last.axis)>1.4||a.info.oneWay!==b.info.oneWay&&a.count&&b.count)return;
  const range=Math.min(18,(first.s-a.points[0].s)/2,(b.points.at(-1).s-first.s)/2);
  const before=a.points.filter(p=>first.s-p.s<=range);
  const after=b.points.filter(p=>p.s-first.s<=range);
  if(!before.length||!after.length)return;
  if(!!a.count!==!!b.count){
    // A missing inventory field isn't evidence of a wider road. Carry
    // only the pavement span, never the lane count or its markings.
    const anchor=a.count?last:first;
    const unknown=a.count?b.points:a.points.slice().reverse();
    const start=unknown[0].s;
    for(const p of unknown){
      const d=Math.abs(p.s-start);
      if(d>=38||p.hasLeft||p.hasRight)break;
      const t=ease(clamp((d-16)/22,0,1));
      const w=mix(anchor.l-anchor.r,p.l-p.r,t);
      const c=clamp(p.center,1.25-w/2,w/2-1.25);
      p.l=c+w/2;p.r=c-w/2;p.center=c;
    }
  }
  for(const [edge,flag] of [['l','hasLeft'],['r','hasRight']]){
    if(before.some(p=>p[flag])||after.some(p=>p[flag]))continue;
    const delta=first[edge]-last[edge];
    if(Math.abs(delta)>4.3)continue;
    for(const p of before.concat(after)){
      const u=(p.s-first.s)/range;
      p[edge]+=(u<0?.5:-.5)*delta*ease(1-Math.abs(u));
      p.center=(p.l+p.r)/2;
    }
  }
  a.connection=first;
  b.connected=true;
}
