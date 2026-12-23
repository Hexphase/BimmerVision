// Read only the geometry and scalar attributes needed by the local 3D viewer.
// Mapbox Vector Tile 2.1, https://github.com/mapbox/vector-tile-spec/tree/master/2.1
const text=new TextDecoder();
function check(ok){if(!ok)throw Error('Invalid map tile')}
class Cursor {
  constructor(data){this.bytes=data;this.i=0}
  get more(){return this.i<this.bytes.length}
  take(n){
    const start=this.i;
    check(n>=0&&n<=this.bytes.length-start);
    this.i+=n;
    return this.bytes.subarray(start,this.i);
  }
  uint(){
    let n=0,scale=1;
    for(let k=0;k<10&&this.more;k++){
      const b=this.bytes[this.i++];
      n+=(b&127)*scale;
      if(b<128)return n;
      scale*=128;
    }
    throw Error('Truncated map field');
  }
  *fields(){
    while(this.more){
      const key=this.uint(),wire=key&7,id=key>>>3;
      check(id>0);
      if(wire===0)yield [id,this.uint()];
      else if(wire===2)yield [id,this.take(this.uint())];
      else if(wire===1||wire===5){
        const b=this.take(wire===1?8:4),v=new DataView(b.buffer,b.byteOffset,b.byteLength);
        yield [id,wire===1?v.getFloat64(0,true):v.getFloat32(0,true)];
      }else throw Error('Bad map field type');
    }
  }
}
const delta=v=>(v>>>1)^-(v&1);
function scalar(data){
  for(const [tag,v] of new Cursor(data).fields()){
    if(tag===1)return text.decode(v);
    if(tag===6)return delta(v);
    if(tag===7)return !!v;
    if(tag>=2&&tag<=5)return v;
  }
}
function geometry(data,project){
  const r=new Cursor(data),parts=[];
  let x=0,y=0,part;
  while(r.more){
    const cmd=r.uint(),type=cmd&7,count=cmd>>>3;
    if(type===7){check(count===1&&part);continue}
    check((type===1||type===2)&&count>0&&count<=65536);
    for(let k=0;k<count;k++){
      x+=delta(r.uint());y+=delta(r.uint());
      check(Math.abs(x)<1e6&&Math.abs(y)<1e6);
      if(type===1){part=[];parts.push(part)}
      check(part);
      part.push(project(x,y));
    }
  }
  return parts;
}

export function decodeTile(buffer,tile,origin,visit){
  check(buffer.byteLength<6000000);
  const rad=Math.PI/180,deg=6371000*rad,mx=deg*Math.cos(origin.lat*rad);
  const layers=new Set(['building','transportation','water','landcover','landuse','park','waterway']);
  for(const [id,bytes] of new Cursor(new Uint8Array(buffer)).fields()){
    if(id!==3)continue;
    let layer,extent=4096;
    const keys=[],values=[],features=[];
    for(const [tag,v] of new Cursor(bytes).fields()){
      if(tag===1){layer=text.decode(v);if(!layers.has(layer))break}
      if(tag===2){check(features.length<50000);features.push(v)}
      if(tag===3)keys.push(text.decode(v));
      if(tag===4)values.push(scalar(v));
      if(tag===5)extent=v;
    }
    if(!layers.has(layer))continue;
    check(extent>=256&&extent<=65536);
    const n=2**tile.z;
    const project=(x,y)=>[
      ((tile.x+x/extent)*360/n-180-origin.lon)*mx,
      (Math.atan(Math.sinh(Math.PI*(1-2*(tile.y+y/extent)/n)))/rad-origin.lat)*deg
    ];
    for(const feature of features){
      let type,coords;
      const tags=Object.create(null);
      for(const [code,v] of new Cursor(feature).fields()){
        if(code===2){
          const r=new Cursor(v);
          while(r.more){
            const k=r.uint(),j=r.uint();
            check(k<keys.length&&j<values.length);
            tags[keys[k]]=values[j];
          }
        }
        if(code===3)type=v;
        if(code===4)coords=v;
      }
      if(coords&&(type===2||type===3))visit(layer,tags,type,geometry(coords,project));
    }
  }
}
