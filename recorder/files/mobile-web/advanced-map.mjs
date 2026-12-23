import {recordedTrace,byTime} from './map-tracks.mjs?v=21';
import {navigationFrame} from './navigation-frame.mjs?v=18';
import {laneProfile,mapLanes} from './map-lanes.mjs?v=8';
import {reconcile,joinEnds} from './lane-fusion.mjs?v=8';
import {surroundingTiles,buildSurroundings,alignStreets} from './street-context.mjs?v=18';
// Recordings stay local. Only request fixed public map tiles, with no clip
// identifiers, query points, referrer, cookies, or app authorization headers.
const pi=Math.PI, half=pi*6378137, deg=6371000*pi/180;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x)), lerp=(x,y,u)=>x+(y-x)*u;
export function tilePlan(origin,gps,z,limit=16){
  if(!origin||!Number.isFinite(origin.lat)||!Number.isFinite(origin.lon)||Math.abs(origin.lat)>85||Math.abs(origin.lon)>180)return [];
  const mx=deg*Math.cos(origin.lat*pi/180),n=2**z,span=2*half/n;
  const X=x=>(x/n*360-180-origin.lon)*mx;
  const Y=y=>(Math.atan(Math.sinh(pi-2*pi*y/n))*180/pi-origin.lat)*deg;
  const cells=new Map();
  for(const [t,dx,dy] of gps){
    if(![t,dx,dy].every(Number.isFinite))continue;
    const lon=origin.lon+dx/mx,lat=origin.lat+dy/deg;
    if(Math.abs(lat)>85||Math.abs(lon)>180)continue;
    const x=Math.floor((lon+180)*n/360),y=Math.floor((1-Math.asinh(Math.tan(lat*pi/180))/pi)*n/2);
    const key=[x,y].join('/');
    if(!cells.has(key))cells.set(key,{z,x,y,bounds:[X(x),Y(y+1),X(x+1),Y(y)],box:[x*span-half,half-(y+1)*span,(x+1)*span-half,half-y*span].map(v=>v.toFixed(4)).join(',')});
  }
  // Bound work even for malformed GPS or a very long archive.
  const list=[...cells.values()];
  if(list.length<=limit)return list;
  return Array.from({length:limit},(_,i)=>list[Math.round(i*(list.length-1)/(limit-1))]);
}
export function nearbyPlan(origin,gps){
 // Request the next tile too when a side street or the view ahead could
 // straddle a tile boundary. The URLs still contain whole tile IDs only.
 const cells=new Map();
 for(const t of tilePlan(origin,gps,14,16))cells.set(t.x+'/'+t.y,t);
 const margin=195;
 for(const dx of [-margin,margin])for(const dy of [-margin,margin]){
   if(cells.size>=24)break;
   const shifted=gps.map(([t,x,y])=>[t,x+dx,y+dy]);
   for(const q of tilePlan(origin,shifted,14,16)){
     if(cells.size>=24)break;
     cells.set(q.x+'/'+q.y,q);
   }
 }
 return [...cells.values()];
}
export function layerURL(tile,layer){
 const {x,y,z,box}=tile;
 if(layer==='lanes')return 'https://services.arcgis.com/xOi1kZaI0eWDREZv/ArcGIS/rest/services/HPMS_National_2024_FullJoin_FHWA/FeatureServer/0/query?'+new URLSearchParams({
  geometry:box,geometryType:'esriGeometryEnvelope',inSR:'3857',outSR:'4326',outFields:'THROUGH_LANES,DIR_THROUGH_LANES,LANE_WIDTH,FACILITY_TYPE,MEDIAN_TYPE,F_SYSTEM',returnGeometry:'true',f:'json'});
 const roadLayer={roads:8,primary:2,secondary:6}[layer];
 if(roadLayer)return 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/'+roadLayer+'/query?'+new URLSearchParams({
  geometry:box,geometryType:'esriGeometryEnvelope',inSR:'3857',outSR:'4326',outFields:'MTFCC',returnGeometry:'true',f:'json'});
 if(layer==='satellite')return 'https://titiler.terrascope.be/wms?'+new URLSearchParams({
   SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetMap',LAYERS:'esa-worldcover-s2rgbnir-10m-2021-v2_tcc',STYLES:'',
   FORMAT:'image/png',CRS:'EPSG:3857',BBOX:box,WIDTH:'256',HEIGHT:'256',TIME:'2021-01-01'});
 if(layer==='detail')return 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?'+new URLSearchParams({
   bbox:box,bboxSR:'3857',imageSR:'3857',size:'768,768',format:'jpg',f:'image'});
 return 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/'+z+'/'+y+'/'+x;
}
export function localRoads(payloads,origin){
 const mx=deg*Math.cos(origin.lat*pi/180),roads=[],seen=new Map();
 for(const response of payloads){
  if(!Array.isArray(response?.features))continue;
  for(const f of response.features){
   if(!Array.isArray(f?.geometry?.paths))continue;
   const attributes=f.attributes||{};
   const profile='THROUGH_LANES' in attributes?laneProfile(attributes):null;
   for(const part of f.geometry.paths){
    if(!Array.isArray(part)||part.length<2||part.length>50000)continue;
    const pts=[];
    for(const xy of part){
     if(!Array.isArray(xy)||!xy.every(Number.isFinite)||xy.length<2){pts.length=0;break}
     const p=[Math.round((xy[0]-origin.lon)*mx*100)/100,Math.round((xy[1]-origin.lat)*deg*100)/100];
     if(!pts.length||p[0]!==pts.at(-1)[0]||p[1]!==pts.at(-1)[1])pts.push(p);
    }
    if(pts.length<2)continue;
    const key=pts.join('|');
    const old=seen.get(key);
    if(old){
      if(!old.kind)old.kind=attributes.MTFCC;
      if(!old.profile?.count&&profile?.count)old.profile=profile;
      continue;
    }
    const road={pts,kind:attributes.MTFCC,profile};
    seen.set(key,road);roads.push(road);
   }
  }
 }
 return roads;
}
async function fetchTile(tile,layer,signal){
 const ctrl=new AbortController(),abort=()=>ctrl.abort();
 signal.addEventListener('abort',abort,{once:true});
 const timer=setTimeout(abort,layer==='detail'?14000:8500);
 try{
   if(signal.aborted)return null;
   const r=await fetch(layerURL(tile,layer),{signal:ctrl.signal,credentials:'omit',referrerPolicy:'no-referrer'});
   if(!r.ok)return null;
   if(['primary','secondary','roads','lanes'].includes(layer))return await r.json();
   const blob=await r.blob();
   if(!blob.type.startsWith('image/')||blob.size>4000000)return null;
   const img=new Image(),url=URL.createObjectURL(blob);
   try{img.src=url;await img.decode()}finally{URL.revokeObjectURL(url)}
   if(img.width<128||img.height<128)return null;
   return {img,bounds:tile.bounds};
 }catch{return null}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
}
async function requestAll(tiles,layer,signal){
 const out=[];let i=0;
 await Promise.all(Array.from({length:Math.min(4,tiles.length)},async()=>{
   while(i<tiles.length&&!signal.aborted){
    const tile=tiles[i++];
    const value=await fetchTile(tile,layer||tile.provider,signal);
    if(value)out.push(value);
   }
 }));
 signal.throwIfAborted();return out;
}
export function inRegion(p){
 return p&&p.lat>=24&&p.lat<=50&&p.lon>=-125&&p.lon<=-66;
}
export async function prepareContext(data,overview,signal){
 const {gps,mapOrigin:origin}=data;
 if(!origin||!gps?.length)throw Error('GPS unavailable');
 const us=inRegion(origin);
 const plan=tilePlan(origin,gps,14,8);
 const [payloads,inventory,tiles,major]=await Promise.all([
   us?requestAll(plan,'roads',signal):[],us?requestAll(plan,'lanes',signal):[],
   surroundingTiles(nearbyPlan(origin,gps),origin,signal),
   us?requestAll(plan.flatMap(tile=>['primary','secondary'].map(provider=>({...tile,provider}))),null,signal):[]
 ]);
 const roads=localRoads([...payloads,...major],origin).concat(localRoads(inventory,origin));
 let context=buildLocalMap(overview,gps,roads);
 if(!context.trace.length)throw Error('Not enough GPS fixes');
 if(context.matches.length){
   const tiles=tilePlan(origin,context.matches.map(m=>[m.t,m.x,m.y]),16,4);
   const detail=await requestAll(tiles,'detail',signal);
   if(detail.length){
    const sample=await orthoSample(detail).catch(()=>null);
    if(sample)context=buildLocalMap(overview,gps,roads,sample);
   }
   context.detail=detail;
 }
 signal.throwIfAborted();
 context.us=us;
 context.area=buildSurroundings(context.trace,roads,tiles);
 return finishAlignment(overview,context);
}
export function finishAlignment(overview,context){
 // Use the vector streets already loaded for the scene to cover missing
 // inventory geometry. An estimated cartographic width is not a lane count.
 let network=context.roads;
 if(context.area?.vector){
   const extra=context.area.lines.filter(l=>!l.bridge&&!l.service&&
     ['motorway','trunk','primary','secondary','tertiary','minor','residential','living_street','unclassified','ramp'].includes(l.kind))
     .map(l=>({kind:'S1400',pts:l.pts,vectorFallback:true}));
   if(extra.length){
     network=network.concat(extra);
     context.fits=[];
     context.lanes=mapLanes(overview,context.trace,network,context.fits);
   }
 }
 alignStreets(context);
 if(!context.fits?.length||!overview.paths?.length){
   context.navigation=navigationFrame(overview,context);
   return context;
 }
 const fusion=reconcile(overview,context);
 context.fusion=fusion;
 // Suppress duplicate guide lines against the corrected display geometry.
 if(fusion.changes.length){
   context.lanes=mapLanes(overview,context.trace,network,[],fusion.paths);
   alignStreets(context);
 }
 joinEnds(context);
 context.navigation=navigationFrame(overview,context);
 return context;
}
export function getImagery(data,layer,signal){
 return requestAll(tilePlan(data.mapOrigin,data.gps,layer==='aerial'?16:14,layer==='aerial'?20:8),layer,signal);
}
async function orthoSample(items) {
 const pixels=await Promise.all(items.map(async tile=>{
  const img=tile.img;
  try {await img.decode()}catch{return null}
  const [x0,y0,x1,y1]=tile.bounds;
  if((x1-x0)/img.width>1.1)return null;
  const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
  const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
  const data=ctx.getImageData(0,0,c.width,c.height).data;
  return {x0,x1,y0,y1,w:c.width,h:c.height,data};
 }));
 return (x,y)=>{
  for(const p of pixels){
   if(!p||x<p.x0||x>=p.x1||y>p.y1||y<=p.y0)continue;
   const i=(Math.floor((x-p.x0)*p.w/(p.x1-p.x0))+p.w*Math.floor((p.y1-y)*p.h/(p.y1-p.y0)))*4;
   return (p.data[i]*.21+p.data[i+1]*.72+p.data[i+2]*.07);
  }
  return null;
 };
}
// Optional small correction to a matched street. Never introduce a road
// from pixel brightness alone. Reject incomplete or ambiguous returns.
function refineCrossing(sample,m,c,d,width){
 if(!sample)return null;
 const median=a=>a.sort((x,y)=>x-y)[a.length>>1];
 const arms=[];
 for(const side of [-1,1]){
   const offsets=[],widths=[];
   for(let k=12;k<=48;k+=2){
     const left=k*side;
     const profile=[];
     for(let j=-28;j<=28;j++){
       const s=j*.5+m.skew*left,lum=sample(m.x+c*s-d*left,m.y+d*s+c*left);
       if(!Number.isFinite(lum))break;
       profile.push(lum);
     }
     if(profile.length!==57)continue;
     const edges=[];
     for(let j=3;j<54;j++){
       const contrast=(profile[j+1]+profile[j+2]+profile[j+3]-profile[j-1]-profile[j-2]-profile[j-3])/3;
       if(Math.abs(contrast)>22)edges.push({d:(j-28)*.5,contrast});
     }
     let best=null;
     for(const a of edges)for(const b of edges){
       if(a.contrast>=0||b.contrast<=0||a.d>0||b.d<0)continue;
       const w=b.d-a.d,offset=(b.d+a.d)/2;
       if(Math.abs(offset)>5||w<width*.65||w>width*1.5)continue;
       const score=Math.min(-a.contrast,b.contrast)-Math.abs(w-width);
       if(!best||score>best.score)best={w,offset,score};
     }
     if(best){offsets.push(best.offset);widths.push(best.w)}
   }
   if(offsets.length<10)return null;
   const center=median(offsets),w=median(widths);
   if(median(offsets.map(x=>Math.abs(x-center)))>1||median(widths.map(x=>Math.abs(x-w)))>1.5)return null;
   arms.push({center,w,n:offsets.length});
 }
 if(Math.abs(arms[0].center-arms[1].center)>1.5||Math.abs(arms[0].w-arms[1].w)>2)return null;
 return {offset:(arms[0].center+arms[1].center)/2,support:arms.map(q=>q.n)};
}
// All geometry is in local metres. Only the map overlay receives the GPS correction.
// Keep objects, lane observations and the physical sign anchor in the car's frame.
export function buildLocalMap(overview, gps, roads, sample=null) {
 const {nodes,streets}=overview;
 const trace=recordedTrace(nodes,gps);
 // A shared internal vertex in two *different* through streets can support
 // a four-arm layout. A geometric line crossing alone may be an overpass.
 const vertices=new Map(),junctions=[];
 roads.forEach(({pts,kind},road)=>{
   if(kind!=='S1400')return;
   for(let i=1;i<pts.length-1;i++){
     const [x,y]=pts[i],key=x+','+y;
     const sides=[pts[i-1],pts[i+1]].map(([a,b])=>{
       const d=Math.hypot(a-x,b-y);
       return {x:(a-x)/d,y:(b-y)/d,d};
     });
     const [a,b]=sides;
     if(Math.min(a.d,b.d)<5||a.x*b.x+a.y*b.y>-.90)continue;
     if(!vertices.has(key))vertices.set(key,[]);
     vertices.get(key).push({road,x,y,vx:(b.x-a.x)/2,vy:(b.y-a.y)/2});
   }
 });
 for(const pair of vertices.values()){
   if(pair.length!==2||pair[0].road===pair[1].road)continue;
   const [a,b]=pair;
   if(Math.abs(a.vx*b.vx+a.vy*b.vy)<.4)junctions.push(pair);
 }
 const matches=[];
 const adjusted=streets.map(road=>{
   const centre=(road.near+road.far)/2;
   const origin=nodes.filter(n=>n.run===road.id).reduce((best,n)=>!best||Math.abs(n.localS-centre)<Math.abs(best.localS-centre)?n:best,null);
   if(!origin)return road;
   const c=Math.cos(origin.angle),d=Math.sin(origin.angle),candidates=[];
   for(const pair of junctions){
     const [along,cross]=pair.slice().sort((a,b)=>Math.abs(c*b.vx+d*b.vy)-Math.abs(c*a.vx+d*a.vy));
     const perp=c*cross.vy-d*cross.vx,skew=(c*cross.vx+d*cross.vy)/perp;
     if(Math.abs(c*along.vx+d*along.vy)<.955||Math.abs(skew)>.32)continue;
     const dist=p=>((p.x-cross.x)*cross.vy-(p.y-cross.y)*cross.vx)/perp;
     for(let j=1;j<trace.length;j++){
       const a=trace[j-1],b=trace[j];
       if(b.run!==road.id||b.split||Math.abs(b.localS-centre)>10||Math.abs(b.angle-origin.angle)>.2)continue;
       const u=dist(a),v=dist(b);
       if(u>0||v<=0||v-u>2.3)continue;
       const f=-u/(v-u),s=lerp(a.localS,b.localS,f),gap=Math.hypot(lerp(a.x,b.x,f)-cross.x,lerp(a.y,b.y,f)-cross.y);
       if(gap>7||Math.abs(s-centre)>7)continue;
       candidates.push({s,gap,t:lerp(a.t,b.t,f),run:road.id,centre,skew,x:cross.x,y:cross.y,cross:cross.road});
     }
   }
   if(candidates.length!==1)return road;
   const match=candidates[0];
   // Bound the adjustment near a stop sign. Taper it to zero at both joins.
   match.photo=sample?refineCrossing(sample,match,c,d,road.width):null;
   const adjustment=match.photo?match.photo.offset*.7:0;
   const shift=clamp((match.s+adjustment-centre)*.80,-1.25,4);
   match.estimatedTime=trace.filter(q=>q.run===road.id).reduce((a,b)=>Math.abs(a.localS-centre-shift)<=Math.abs(b.localS-centre-shift)?a:b).t;
   match.estimatedX=match.x+adjustment*c;match.estimatedY=match.y+adjustment*d;
   const arms=road.arms.map(arm=>({...arm,path:arm.path.map(([x,y,s])=>{
     const u=clamp(Math.min((s-road.lo)/21,(road.hi-s)/21),0,1);
     const left=(y-origin.y)*c-(x-origin.x)*d;
     const offset=(shift+match.skew*left)*u*u*(3-2*u);
     return [x+c*offset,y+d*offset,s+offset];
   })}));
   Object.assign(match,{shift,localX:origin.x+c*shift,localY:origin.y+d*shift});
   matches.push(match);
   return {...road,near:road.near+shift,far:road.far+shift,arms,match};
 });
 const feature=p=>{
   if(p?.layout!=='crossroad')return p;
   const m=matches.find(m=>m.run===p.run&&Math.abs(m.centre-p.s)<.75);
   return m?{...p,label:'Mapped crossroad',reason:'GPS and the road map support this crossing. The curbs, width and exact alignment are estimated.',x:m.localX,y:m.localY,s:p.s+m.shift}:p;
 };
 const fits=[],lanes=mapLanes(overview,trace,roads,fits);
 return {trace,lanes,fits,at(t){const p=trace[byTime(trace,t)];return p&&t-p.t<=.35?p:null},matches,roads,adjusted,feature};
}
