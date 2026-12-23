// Shared local east/north frame. The drive reconstruction can be aligned
// with GPS without ever altering the positions in the recorded GPS layer.
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v)),lerp=(a,b,t)=>a+(b-a)*t;
export function byTime(arr,t){
 let lo=0,hi=arr.length;
 while(lo<hi){const m=(lo+hi)>>1;if(arr[m].t<=t)lo=m+1;else hi=m}
 return lo-1;
}
export function recordedTrace(nodes,gps){
 const first=gps[0]?.[0]??Infinity, last=gps.at(-1)?.[0]??-Infinity;
 const samples=[];
 let lastFix=-Infinity;
 for(const [t,x,y] of gps){
   if(![t,x,y].every(Number.isFinite)||t<=lastFix)continue;
   lastFix=t;
   const i=byTime(nodes,t),a=nodes[i],b=nodes[i+1];
   if(!a||!b||b.split||b.t-a.t>.35)continue;
   const f=clamp((t-a.t)/(b.t-a.t),0,1);
   samples.push({t,s:lerp(a.s,b.s,f),dx:x-lerp(a.x,b.x,f),dy:y-lerp(a.y,b.y,f),run:a.run});
 }
 const med=a=>a.sort((x,y)=>x-y)[a.length>>1];
 const trace=[];
 for(const [nodeIndex,p] of nodes.entries()){
   if(p.t<first||p.t>last+.1)continue;
   const near=[];
   for(let j=Math.max(0,byTime(samples,p.t-6));j<samples.length&&samples[j].t<=p.t+6;j++){
     const a=samples[j];
     if(a.run===p.run&&Math.abs(a.s-p.s)<65&&Math.abs(a.t-p.t)<=6)near.push(a);
   }
   if(near.length<3||!near.some(a=>Math.abs(a.t-p.t)<1.6))continue;
   // Downweight isolated GPS discontinuities at turns. Preserve odometry locally.
   let x=med(near.map(q=>q.dx)), y=med(near.map(q=>q.dy));
   for(let pass=0;pass<2;pass++){
     let dx=0,dy=0,w=0;
     for(const q of near){
       const r2=(q.dx-x)**2+(q.dy-y)**2;
       const k=Math.exp(-.5*(((q.t-p.t)/1.8)**2+((q.s-p.s)/21)**2))/(1+r2/4);
       dx+=q.dx*k;dy+=q.dy*k;w+=k;
     }
     x=dx/w;y=dy/w;
   }
   const prev=trace.at(-1);
   trace.push({...p,nodeIndex,x:p.x+x,y:p.y+y,split:!prev||p.split||p.t-prev.t>.35});
 }
 return trace;
}

export function gpsPoints(gps){
 const points=[];
 for(const [t,x,y] of gps){
  const p=points.at(-1);
  if(![t,x,y].every(Number.isFinite)||p&&t<=p.t)continue;
  const split=!p||t-p.t>2||Math.hypot(x-p.x,y-p.y)>12+85*(t-p.t);
  points.push({t,x,y,split});
 }
 return points;
}

export function gpsAt(points,t){
 const i=byTime(points,t),a=points[i],b=points[i+1];
 if(!a)return null;
 if(!b||b.split)return t-a.t<=.35?a:null;
 const u=(t-a.t)/(b.t-a.t);
 return {t,x:lerp(a.x,b.x,u),y:lerp(a.y,b.y,u)};
}

// Reuse the robust location corrections for Standard without fetching map data.
export function localOffsets(nodes,trace){
 const samples=new Map();
 for(const p of trace){
  const n=nodes[p.nodeIndex];
  if(!samples.has(n.run))samples.set(n.run,new Map());
  const run=samples.get(n.run);
  if(!run.has(n.localS))run.set(n.localS,{east:p.x-n.x,north:p.y-n.y});
 }
 return {at:(run,s)=>samples.get(run)?.get(s)};
}
