import {planSurroundings,visibleStrips} from './surrounding-lanes.mjs?v=18';
// Build one static batch per material, independent of the number of streets.
// All map coordinates are local east/north metres. Three.js looks along -Z.
const paint={
  grass:['#163331','#d0e3d0',-40],wood:['#113332','#b8d7c5',-39],
  water:['#143d5b','#a5d6eb',-38],parking:['#233950','#cdd6de',-37],
  plaza:['#273b50','#d7dce1',-36],path:['#3d5264','#bac5cc',-35],
  rail:['#50637c','#8796a0',-34],edge:['#59849e','#839cab',-33],
  median:['#173938','#b4cfc0',-36],
  road:['#263f5c','#c2d1da',-32],line:['#87c3ce','#487987',-31],
  opposing:['#34536c','#a8bec9',-31,.62],axis:['#71aeb8','#53828a',-30,.85],
  spanEdge:['#14283f','#7f909d',-30],span:['#3a5870','#bccbd7',-29],
  spanLine:['#8cc3d0','#477584',-28],spanTone:['#477187','#a4b9c4',-28,.6],shadow:['#081831','#889da8',-27,.4],
  wall:['#304d6c','#abbcca',-23,.86],side:['#1e3854','#c4d1d9',-22,.86],
  roof:['#496885','#e1e9ec',-21,.9]
};

export function makeNeighbourhood(THREE,area,widths){
  const group=new THREE.Group(),batches=new Map();
  group.visible=false;
  if(!area)return group;
  function point(ink,p,h=-.015){
    let a=batches.get(ink);
    if(!a){a=[];batches.set(ink,a)}
    a.push(-p[1],h,-p[0]);
  }
  function quad(ink,a,b,c,d,lo,hi=lo){
    point(ink,a,lo);point(ink,b,lo);point(ink,c,hi);
    point(ink,a,lo);point(ink,c,hi);point(ink,d,hi);
  }
  function disc(ink,[x,y],r){
    for(let i=0;i<16;i++){
      const a=i*Math.PI/8,b=(i+1)*Math.PI/8;
      point(ink,[x,y]);point(ink,[x+r*Math.cos(a),y+r*Math.sin(a)]);point(ink,[x+r*Math.cos(b),y+r*Math.sin(b)]);
    }
  }
  streetSurfaces(area,widths,quad,disc);
  for(const {kind,ring,holes,height,base} of area.areas){
    const vectors=r=>r.map(([x,y])=>new THREE.Vector2(x,y));
    const contour=vectors(ring),inside=holes.map(vectors);
    const faces=THREE.ShapeUtils.triangulateShape(contour,inside);
    const points=[...contour,...inside.flat()];
    for(const face of faces)for(const i of face){
      const p=points[i];
      if(kind==='building'){
        point('shadow',[p.x-.95,p.y+.8]);
        point('roof',[p.x,p.y],height);
      }else point(kind,[p.x,p.y]);
    }
    if(kind==='building')for(const row of [ring,...holes]){
      for(let i=0;i<row.length;i++){
        const a=row[i],b=row[(i+1)%row.length];
        quad(Math.abs(b[0]-a[0])>Math.abs(b[1]-a[1])?'wall':'side',a,b,b,a,base,height);
      }
    }
  }
  for(const [name,vertices] of batches){
    const [color,,order,opacity=1]=paint[name];
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    const material=new THREE.MeshBasicMaterial({color,transparent:true,opacity,depthWrite:false,side:THREE.DoubleSide,toneMapped:false});
    material.forceSinglePass=true;
    if(['wall','side','roof'].includes(name)){
      // Fade the near cutaway instead of letting a close wall hide the BMW.
      material.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace('#include <fog_fragment>',
          '#include <fog_fragment>\n gl_FragColor.a*=smoothstep(11.,24.,vFogDepth);');
      };
    }
    const mesh=new THREE.Mesh(geometry,material);
    mesh.renderOrder=order;mesh.name=name;group.add(mesh);
  }
  return group;
}

export function tintNeighbourhood(group,night){
  for(const m of group.children)m.material.color.set(paint[m.name][night?0:1]);
}


// Drive and the 2D map share lane spacing, median geometry and junction cuts.
function streetSurfaces(area,widths,quad,disc){
  const unit=(a,b)=>{
    const x=b[0]-a[0],y=b[1]-a[1],d=Math.hypot(x,y)||1;
    return [-y/d,x/d];
  };
  const {roads,median}=planSurroundings(area);
  for(const points of median)quad('median',...points);
  for(const plan of roads){
    const {road,width}=plan;
    const {kind,pts,bridge}=road;
    const rail=kind==='rail',thin=kind==='path'||kind==='stream'||rail;
    const normals=pts.slice(1).map((p,i)=>unit(pts[i],p));
    const miter=pts.map((_,i)=>{
      const a=normals[i-1]||normals[i],b=normals[i]||a;
      const scale=1/Math.max(.55,1+a[0]*b[0]+a[1]*b[1]);
      return [(a[0]+b[0])*scale,(a[1]+b[1])*scale];
    });
    const pos=(i,d)=>[pts[i][0]+d*miter[i][0],pts[i][1]+d*miter[i][1]];
    function strip(ink,w,mark=null,offset=mark?.offset||0){
      const limits=ink==='road'?widths?.get(road):null;
      for(let i=1;i<pts.length;i++){
        if(road.covered?.[i]&&(ink==='edge'||mark))continue;
        const u=(limits?.get(i-1)??w)/2,v=(limits?.get(i)??w)/2;
        const a=pos(i-1,offset-u),b=pos(i-1,offset+u),c=pos(i,offset+v),d=pos(i,offset-v);
        if(!mark){quad(ink,a,b,c,d);continue}
        const at=(p,q,m)=>[p[0]+(q[0]-p[0])*m,p[1]+(q[1]-p[1])*m];
        visibleStrips(plan,i,mark,(f,g)=>quad(ink,at(a,d,f),at(b,c,f),at(b,c,g),at(a,d,g)));
      }
    }
    if(thin){
      if(rail){strip('rail',.16,null,-.68);strip('rail',.16,null,.68)}
      else strip(kind==='stream'?'water':'path',width);
      continue;
    }
    // Ground-level surfaces cover each other's casing at junctions.
    // Bridges retain an unbroken deck and edge above crossing streets.
    const edge=bridge?'spanEdge':'edge',fill=bridge?'span':'road';
    strip(edge,width+(bridge?1.1:.31));strip(fill,width);
    for(const p of [pts[0],pts.at(-1)])disc(fill,p,width/2);
    for(const mark of plan.strips){
      const ink=bridge?(mark.type==='opposing'?'spanTone':'spanLine'):
        mark.type==='divider'?'line':mark.type;
      strip(ink,mark.width,mark);
    }
  }
}

export function streetPaths(area,widths,xy){
  if(!area)return [];
  const layers=new Map();
  function layer(ink){
    if(!layers.has(ink))layers.set(ink,new Path2D());
    return layers.get(ink);
  }
  streetSurfaces(area,widths,(ink,a,b,c,d)=>{
    const path=layer(ink);
    path.moveTo(...xy(...a));
    for(const p of [b,c,d])path.lineTo(...xy(...p));
    path.closePath();
  },(ink,point,r)=>{
    const [x,y]=xy(...point),path=layer(ink);
    path.moveTo(x+r,y);path.arc(x,y,r,0,Math.PI*2);path.closePath();
  });
  return [...layers].map(([ink,path])=>({path,colors:paint[ink]})).sort((a,b)=>a.colors[2]-b.colors[2]);
}
