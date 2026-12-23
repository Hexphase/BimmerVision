/* OEM TrafficSignTypes, shared by playback, road objects and exported overlays. */
(function(root){
'use strict';
// Both camera service versions share these wire codes. 60 is UNKNOWN,
// 255 is SIGNAL_UNFILLED. Neither is evidence for a general warning (70).
const types={
 1:['no-passing','No passing'],2:['end-no-passing','End of no passing'],
 3:['end-limit','End of speed limit'],4:['end-restrictions','End of restrictions'],
 5:['speed-limit','Speed limit'],6:['end-limit-2','End of two-digit speed limit'],
 7:['end-limit-3','End of three-digit speed limit'],
 8:['left','Turn left'],9:['right','Turn right'],10:['straight','Straight ahead'],
 11:['roundabout','Roundabout'],12:['no-entry','No entry'],
 13:['vehicles-prohibited','Vehicles prohibited'],
 14:['motorway','Start of motorway'],15:['end-motorway','End of motorway'],
 16:['expressway','Start of expressway'],17:['end-expressway','End of expressway'],
 18:['calming','Traffic calming zone'],19:['end-calming','End of traffic calming zone'],
 20:['stop','Stop'],21:['yield','Yield'],22:['priority','Priority road'],23:['end-priority','End of priority road'],
 24:['bend-left','Left bend'],25:['bend-right','Right bend'],
 26:['double-left','Double bend, left first'],27:['double-right','Double bend, right first'],
 28:['narrow-road','Road narrows'],29:['narrow-left','Road narrows on left'],30:['narrow-right','Road narrows on right'],
 31:['crossroads','Crossroads'],32:['minor-crossroads','Minor road crossing'],
 33:['side-left','Side road on left'],34:['side-right','Side road on right'],
 35:['bump','Bump'],36:['bumps','Uneven road'],37:['dip','Dip'],
 38:['traffic-jam','Traffic queues'],39:['roadworks','Road works'],
 40:['descent','Steep descent'],41:['ascent','Steep ascent'],
 42:['traffic-light-warning','Traffic lights ahead'],43:['wildlife','Wild animal crossing'],
 44:['children','Children crossing'],45:['snow','Snow or ice'],46:['slippery','Slippery road'],
 47:['roundabout-ahead','Give way at roundabout'],48:['crosswind','Crosswinds'],
 49:['pedestrian-crossing','Pedestrian crossing'],50:['bicycle-crossing','Bicycle crossing'],
 51:['rail-open','Rail crossing without barrier'],52:['rail-gate','Rail crossing with barrier'],
 53:['gravel','Loose gravel'],54:['two-way','Two-way traffic'],
 55:['city','Start of built-up area'],56:['end-city','End of built-up area'],
 57:['city-change','Built-up area boundary'],58:['eco','Environmental zone'],59:['end-eco','End of environmental zone'],
 61:['all-prohibited','All vehicles prohibited'],62:['here-left','Turn left here'],63:['here-right','Turn right here'],
 64:['keep-left','Keep left'],65:['keep-right','Keep right'],66:['straight-left','Straight or left'],67:['straight-right','Straight or right'],
 68:['pedestrian','Pedestrians'],69:['livestock','Domestic animal crossing'],70:['general','General warning'],
 71:['bridge','Opening bridge'],72:['aircraft','Low-flying aircraft'],73:['river','River bank or quayside'],
 74:['rail','Rail crossing'],75:['stopping','Stopping restriction'],76:['no-standing','No standing at any time'],
 77:['shoulder','Emergency lane use allowed'],78:['end-shoulder','End of emergency lane use']
};
const plates={
 1:'Rain',2:'Fog',3:'Snow',4:'Snow or rain',5:'Time restriction',6:'School',7:'Weight restriction',
 8:'Distance ahead',9:'Length of section',10:'Left arrow',11:'Right arrow',12:'Left bend arrow',13:'Right bend arrow',
 14:'Truck',15:'Truck restriction',16:'Hazardous goods',17:'Trailer',18:'Night',19:'Zone',20:'Stop ahead',
 21:'Motorcycle',22:'Supplementary plate'
};
function supplements(s,q){
 const codes=[];
 for(const [code,score] of [[s.firstSupplementalType,q.qualityFirstSupplementalType],[s.secondSupplementalType,q.qualitySecondSupplementalType2]]){
  if(Number.isInteger(code)&&plates[code]&&Number.isInteger(score)&&score>0&&score<255)codes.push(code);
 }
 return codes;
}
function iconKey(s){return [s.kind,s.value,s.unit,s.market,...(s.plates||[])].join(':');}
function description(s){
 const primary=s.value?s.label+' '+s.value+' '+s.unit:s.label;
 return [primary,...(s.plates||[]).map(n=>plates[n])].join(', ');
}
function normalize(v,atUs){
 const result={atUs,signs:[]},r=v?.trafficSignRecognition,count=r?.numberSigns;
 if(![0,1].includes(v?.eventDataQualifier)||v.extendedQualifier!==0||![0,1,2].includes(r?.visibilityCondition)||!Number.isInteger(count)||count<0||count>20||!Array.isArray(v.trafficSign)||v.trafficSign.length<count)return result;
 for(let i=0;i<count;i++){
  const s=v.trafficSign[i],type=types[s?.type],q=v.trafficSignRecognitionQuality?.[i];
  if(!Number.isInteger(s?.type)||!type||!q||!Number.isInteger(q.qualityType)||q.qualityType<=0||q.qualityType>=255||('relevance'in s&&(!Number.isInteger(s.relevance)||s.relevance<0||s.relevance>=65535||!(s.relevance&1))))continue;
  const [kind,label]=type,unit=r.speedLimitUnit===2?'mph':r.speedLimitUnit===1?'km/h':null;
  const validValue=unit&&s.additionalInfo===1&&Number.isInteger(s.value)&&s.value>0&&s.value<255&&
    Number.isInteger(q.qualityValue)&&q.qualityValue>0&&q.qualityValue<255;
  if(kind==='speed-limit'&&!validValue)continue;
  const l=s.location,position=l&&Number.isInteger(l.locationInvalidFlags)&&!(l.locationInvalidFlags&3)&&Number.isFinite(l.x)&&Number.isFinite(l.y)&&l.x>=-20&&l.x<=250&&Math.abs(l.y)<=40?{x:l.x,y:l.y,z:!(l.locationInvalidFlags&4)&&Number.isFinite(l.z)&&l.z>=.3&&l.z<=10?l.z:2.5}:null;
  const end=kind.startsWith('end-limit');
  const digits=kind==='end-limit-2'?2:kind==='end-limit-3'?3:null;
  const numbered=end&&validValue&&(!digits||String(s.value).length===digits);
  const numeric=kind==='speed-limit'||numbered;
  const extra=supplements(s,q);
  result.signs.push({kind,label,value:numeric?s.value:null,unit:numeric?unit:null,position,...(extra.length?{plates:extra}:{})});
 }
 return result;
}
function index(rows,t){let lo=0,hi=rows.length-1,best=-1;while(lo<=hi){const m=(lo+hi)>>1;if(rows[m].t<=t){best=m;lo=m+1;}else hi=m-1;}return best;}
function travel(frames,from,to){
 let i=index(frames,from),at=from,distance=0;if(i<0)return null;
 while(at<to){const f=frames[i];if(!Number.isFinite(f.v)||f.v<0||f.v>180||at-f.t>.35)return null;const end=Math.min(to,frames[i+1]?.t??to);if(end-f.t>.35)return null;distance+=(end-at)*f.v*.44704;at=end;if(at<to)i++;}
 return distance;
}
// FASuS statusOvertakeRecognition codes in the fused display service.
// These have no world coordinates and never create a roadside object.
const passingTypes={
 1:['no-passing','No passing'],2:['end-no-passing','End of no passing'],
 3:['no-passing','No passing',17],4:['end-no-passing','End of no passing',17],
 5:['no-passing','No passing',14],6:['end-no-passing','End of no passing',14],
 7:['no-passing','Other passing restriction',22],9:['no-passing-left','No passing, left-hand traffic']
};
// Select the speed-limit artwork and number together. Never change the recording.
function forDisplay(sign,unit){
 if(sign.kind!=='speed-limit'||!['mph','km/h'].includes(unit))return sign;
 const factor=sign.unit===unit?1:unit==='mph'?1/1.609344:1.609344;
 return {...sign,market:unit==='mph'?2:0,unit,value:Math.round(sign.value*factor)};
}
function at(data,t,displayUnit){
 const rows=data.signs||[],row=rows[index(rows,t)],camera=[];
 const limits=data.speedLimits||[],last=limits[index(limits,t)];
 const limit=last&&t-last.t<=2.5?last:null,market=limit?.market;
 if(row&&t-row.t<=2.5)for(let i=0;i<row.signs.length;i++){
  const s=forDisplay({...row.signs[i],market},displayUnit),age=t-row.t,move=age<=.1?0:travel(data.frames||[],row.t,t);
  camera.push({...s,key:i+':'+iconKey(s),age,opacity:Math.min(1,Math.max(0,(2.5-age)/.7)),position:s.position&&move!==null?{...s.position,x:s.position.x-move}:null});
 }
 const current=limit&&Number.isFinite(limit.limit)&&limit.limit>0&&['mph','km/h'].includes(limit.unit)?forDisplay({kind:'speed-limit',label:'Speed limit',value:limit.limit,unit:limit.unit,market,source:'vehicle'},displayUnit):null;
 const display=current?[current]:[];
 const passing=passingTypes[limit?.passing];
 if(passing){
  const [kind,label,plate]=passing;
  display.push({kind,label,market,source:'vehicle',...(plate?{plates:[plate]}:{})});
 }
 for(const s of camera){
  // Prefer the camera face with its condition over a duplicate bare fused limit.
  const bare=display.findIndex(p=>p.source==='vehicle'&&!p.plates&&p.kind===s.kind&&(p.value??null)===s.value&&(p.unit??null)===s.unit);
  if(bare>=0&&s.plates?.length)display[bare]=s;
  else if(!display.some(p=>iconKey(p)===iconKey(s)))display.push(s);
 }
 // Keep controls visible if several camera signs compete for the four HUD slots.
 if(display.length>4){
  const rank=s=>['stop','yield','no-entry'].includes(s.kind)?0:s.kind==='speed-limit'?1:2;
  display.sort((a,b)=>rank(a)-rank(b));
 }
 return {camera,limit:current,display:display.slice(0,4)};
}
// Shared 100-unit drawing space for HUD, 3D textures and video export.
// Artwork is symbolic. A speed unit alone does not establish a country.
const ink='#141c29',paper='#fcfdff',red='#d82233',blue='#125ec3',yellow='#ffcf37';
function brush(c){
 function path(d,color=ink,w=0){
  const p=new Path2D(d);
  if(w){c.strokeStyle=color;c.lineWidth=w;c.stroke(p);}
  else{c.fillStyle=color;c.fill(p);}
 }
 function disk(x,y,r,color=ink){
  c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill();
 }
 function box(x,y,w,h,r,color=ink){
  c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=color;c.fill();
 }
 function text(value,x,y,size,color=ink,width=84){
  c.font='bold '+size+'px Arial,sans-serif';c.textAlign='center';c.textBaseline='middle';c.fillStyle=color;c.fillText(String(value),x,y,width);
 }
 function place(x,y,scale,fn,angle=0){
  c.save();c.translate(x,y);c.rotate(angle);c.scale(scale,scale);c.translate(-50,-50);fn();c.restore();
 }
 function car(x,y,k,color=ink,glass=paper,angle=0){
  place(x,y,k,()=>{
   path('M19 34L25 19Q27 14 35 14H65Q73 14 75 19L81 34H88L90 40L83 44L86 50V75H78V85H66V75H34V85H22V75H14V50L17 44L10 40L12 34Z',color);
   path('M25 39L32 22H68L75 39Z',glass);
   box(21,51,14,7,3,glass);box(65,51,14,7,3,glass);
  },angle);
 }
 function walk(x,y,k,color=ink){
  place(x,y,k,()=>{
   disk(56,15,9,color);path('M32 54L36 37L52 29L46 55L68 69L74 90M51 32L63 48L77 52M46 56L38 76L22 87',color,10);
  });
 }
 function ice(x,y,k){
  place(x,y,k,()=>{for(let i=0;i<3;i++)place(50,50,1,()=>path('M50 8V92M37 17L50 28L63 17M37 83L50 72L63 83',ink,6),i*Math.PI/3);});
 }
 function arrows(color){
  for(let i=0;i<3;i++)place(50,50,1,()=>{
   path('M28 39Q42 15 66 30',color,7);path('M62 17L76 36L52 37Z',color);
  },i*Math.PI*2/3);
 }
 function truck(){
  box(5,23,55,45,3);path('M64 32H82L96 49V68H64Z');path('M70 39H79L88 51H70Z',paper);
  for(const x of [22,48,79])disk(x,72,10);
 }
 return {path,disk,box,text,place,car,walk,ice,arrows,truck};
}

function drawPlate(c,code,x,y,width){
 if(!plates[code])return;
 c.save();c.translate(x,y);c.scale(width/100,width/100);c.lineCap=c.lineJoin='round';
 const {path,disk,box,text,place,walk,ice,truck}=brush(c);
 box(0,0,100,64,10,ink);box(3,3,94,58,7,paper);
 c.translate(0,-18);
 function rain(){path('M23 47Q17 31 34 31Q46 10 63 30Q83 28 79 47Z');path('M32 56L25 70M51 56L44 70M70 56L63 70',ink,6);}
 switch(code){
  case 1:rain();break;
  case 2:path('M16 33H56M67 33H82M27 50H75M16 67H41M52 67H82',ink,7);break;
  case 3:ice(50,50,.62);break;
  case 4:ice(31,46,.46);place(70,55,.62,rain);break;
  case 5:disk(50,50,26);disk(50,50,20,paper);path('M50 36V50L61 57',ink,5);break;
  case 6:walk(36,48,.56);walk(65,55,.43);break;
  case 7:disk(50,36,11);disk(50,36,5,paper);path('M27 40H73L82 72H18Z');text('t',50,58,27,paper);break;
  case 8:case 9:
   path('M24 69V32M15 42L24 31L33 42M76 69V32M67 42L76 31L85 42',ink,5);
   if(code===9)path('M15 58L24 69L33 58M67 58L76 69L85 58',ink,5);
   text('…',50,47,26);break;
  case 10:case 11:case 12:case 13:
   if(code%2){c.translate(100,0);c.scale(-1,1);}
   path(code<=11?'M78 50H22M41 33L22 50L41 67':'M72 70V52Q72 39 58 39H24M39 26L24 39L39 53',ink,8);break;
  case 14:case 15:
   place(50,50,.77,truck);if(code===15)path('M17 74L83 26',red,7);break;
  case 16:path('M50 23L78 50L50 77L22 50Z','#f29c26');path('M50 23L78 50L50 77L22 50Z',ink,4);text('!',50,52,34);break;
  case 17:box(12,30,58,33,5);disk(41,66,10);path('M68 56H88',ink,6);break;
  case 18:disk(49,50,25);disk(62,41,22,paper);break;
  case 19:text('ZONE',50,52,29);break;
  case 20:text('STOP',50,44,28);path('M27 64H73',ink,6);break;
  case 21:
   for(const x of [25,76]){disk(x,61,13);disk(x,61,7,paper);}
   path('M16 40H31L44 52L57 40H67L76 61M67 40L62 30H53M31 44L25 61H47L60 41',ink,6);break;
  case 22:for(const x of [28,50,72])disk(x,50,6);break;
 }
 c.restore();
}

function draw(c,sign,x,y,size){
 const {kind:k,value,unit,market}=sign,extra=sign.plates||[];
 c.save();c.translate(x,y);c.scale(size/100,size/100);c.lineJoin=c.lineCap='round';
 if(extra.length){
  extra.slice(0,2).forEach((code,i)=>drawPlate(c,code,extra.length===1?29:7+44*i,72,42));
  c.translate(13,-1);c.scale(.74,.74);
 }
 const {path,disk,box,text,place,car,walk,ice,arrows}=brush(c);
 const flip=()=>{c.translate(100,0);c.scale(-1,1);};
 const end=k.startsWith('end-');
 function cancel(){
  path('M14 86L86 14',paper,11);path('M14 86L86 14',red,7);
 }
 function board(color=blue){
  box(4,4,92,92,10,paper);box(8,8,84,84,7,color);
 }
 function ring(){
  disk(50,50,47,paper);disk(50,50,45,end?'#536071':red);disk(50,50,end?41:36,market===1?yellow:paper);
 }
 function slash(){
  path('M21 79L79 21',paper,10);path('M21 79L79 21',ink,6);
 }
 function speed(){
  text(value,50,46,String(value).length>2?33:40,ink,63);
  text(unit,50,69,12);
 }
 switch(k){
  case 'stop':{
   c.beginPath();
   for(let i=0;i<8;i++){const a=(i+.5)*Math.PI/4;c.lineTo(50+48*Math.cos(a),50+48*Math.sin(a));}
   c.closePath();c.fillStyle=red;c.fill();c.strokeStyle=paper;c.lineWidth=4;c.stroke();text('STOP',50,52,24,paper,73);break;
  }
  case 'yield':
   path('M7 15H93L50 90Z',paper,13);path('M7 15H93L50 90Z',red,9);path('M15 20H85L50 80Z',paper);break;
  case 'speed-limit':
   if(market===2||market===3){
    const face=market===3?yellow:paper;
    box(13,2,74,96,7,face);box(16,5,68,90,5);box(18,7,64,86,4,face);
    text('SPEED',50,19,14);text('LIMIT',50,34,14);text(value,50,60,36,ink,60);text(unit,50,83,12);
   }else{ring();speed();}
   break;
  case 'end-limit':case 'end-limit-2':case 'end-limit-3':
   ring();if(value)speed();else text('MAX',50,51,22,'#536071');slash();break;
  case 'end-restrictions':
   ring();path('M18 69L69 18M23 77L77 23M31 82L82 31',ink,5);break;
  case 'no-passing':case 'end-no-passing':case 'no-passing-left':
   if(k==='no-passing-left')flip();
   ring();car(34,50,.37,end?'#536071':red);car(66,50,.37);if(end)slash();break;
  case 'no-entry':disk(50,50,47,paper);disk(50,50,44,red);box(17,42,66,16,1,paper);break;
  case 'vehicles-prohibited':
   ring();car(50,36,.42);disk(32,65,8);disk(68,65,8);path('M28 53H45L50 62L60 51L68 65M60 51L57 48',ink,4);break;
  case 'all-prohibited':ring();break;
  case 'stopping':case 'no-standing':
   disk(50,50,47,paper);disk(50,50,45,red);disk(50,50,37,blue);
   path('M23 77L77 23',red,8);
   if(k==='stopping')path('M23 23L77 77',red,8);
   else {box(15,38,70,24,4,paper);text('NO STANDING',50,51,10,ink,65);}
   break;
  case 'left':case 'right':case 'straight':case 'roundabout':
  case 'here-left':case 'here-right':case 'keep-left':case 'keep-right':case 'straight-left':case 'straight-right':
   disk(50,50,47,paper);disk(50,50,44,blue);
   if(k.endsWith('right'))flip();
   if(k==='roundabout'){if(market!==9)flip();arrows(paper);}
   else if(k==='straight')path('M50 78V22M32 40L50 22L68 40',paper,9);
   else if(k.startsWith('here-'))path('M78 50H22M40 32L22 50L40 68',paper,9);
   else if(k.startsWith('keep-'))path('M70 30L30 70M30 44V70H56',paper,9);
   else if(k.startsWith('straight-'))path('M60 77V24M46 38L60 24L74 38M60 65Q60 51 46 51H23M35 39L23 51L35 63',paper,7);
   else path('M66 76V51Q66 37 52 37H24M40 21L24 37L40 53',paper,9);
   break;
  case 'priority':case 'end-priority':
   path('M50 5L95 50L50 95L5 50Z',paper,7);path('M50 5L95 50L50 95L5 50Z',paper);
   path('M50 14L86 50L50 86L14 50Z',yellow);if(end)place(50,50,.74,slash);break;
  case 'motorway':case 'end-motorway':
   board();path('M20 81L39 18H47L38 81ZM80 81L61 18H53L62 81Z',paper);
   path('M16 42H84M22 42V56M78 42V56',paper,6);if(end)cancel();break;
  case 'expressway':case 'end-expressway':board();car(50,51,.83,paper,blue);if(end)cancel();break;
  case 'calming':case 'end-calming':
   board();path('M51 34L69 18L85 34V51H51Z',paper);box(65,38,7,13,0,blue);
   walk(32,47,.68,paper);car(68,71,.4,paper,blue);disk(45,78,5,paper);if(end)cancel();break;
  case 'city':case 'end-city':case 'city-change':
   board(yellow);path('M14 69V47L26 37L38 47V57H42V30H58V52H63V43L74 34L86 43V69Z');
   if(end)cancel();if(k==='city-change')path('M25 78H75M32 72L25 78L32 84M68 72L75 78L68 84',ink,4);break;
  case 'eco':case 'end-eco':
   board('#137651');path('M30 55Q18 23 75 19Q76 66 35 59L60 33Z',paper);text('ZONE',50,76,19,paper);if(end)cancel();break;
  case 'shoulder':case 'end-shoulder':
   board();path('M17 83V17M83 83V17M50 83V68M50 56V42M50 30V17',paper,3);
   path('M32 73V26M23 36L32 26L41 36M67 73V26M58 36L67 26L76 36',paper,5);if(end)cancel();break;
  default:warning(c,k,flip,market);
 }
 c.restore();
}
function warning(c,k,flip,market){
 const {path,disk,box,place,car,walk,ice,arrows}=brush(c);
 const outline='M50 5L95 50L50 95L5 50Z';
 const triangle=[0,1,5,7].includes(market);
 const face=market===0?paper:yellow;
 if(triangle){
  const border='M50 9L94 87H6Z';
  path(border,face,12);path(border,face);path(border,market===5?ink:red,8);
  const scale=['wildlife','livestock','crosswind','rail-gate','descent','ascent','children','gravel','two-way','snow','bridge'].includes(k)?.59:.68;
  c.translate(50-50*scale,60-50*scale);c.scale(scale,scale);
 }else{path(outline,yellow,9);path(outline,yellow);path(outline,ink,3);}
 const line=(d,w=5)=>path(d,ink,w);
 if(k.endsWith('-right'))flip();
 switch(k){
  case 'bend-left':case 'bend-right':line('M58 76V52Q58 40 46 40H30M41 29L30 40L41 51',7);break;
  case 'double-left':case 'double-right':
   line('M59 75V68C59 57 37 62 37 53C37 43 59 50 59 37V28M50 37L59 28L68 37',6);break;
  case 'narrow-road':case 'narrow-left':case 'narrow-right':
   line('M33 68V55L41 44V31');line(k==='narrow-road'?'M67 68V55L59 44V31':'M67 68V31');break;
  case 'crossroads':case 'minor-crossroads':case 'side-left':case 'side-right':
   line('M50 23V77',10);line(k.startsWith('side-')?'M24 50H50':'M24 50H76',k==='minor-crossroads'?4:10);break;
  case 'bump':path('M19 57Q31 57 37 44Q50 28 63 44Q69 57 81 57V61H19Z');break;
  case 'bumps':path('M19 56Q25 56 30 44Q37 31 46 46Q50 54 54 46Q63 31 70 44Q75 56 81 56V61H19Z');break;
  case 'dip':path('M21 42H32Q40 42 43 52Q50 64 57 52Q60 42 68 42H79V49H69Q65 49 62 59Q50 76 38 59Q35 49 31 49H21Z');break;
  case 'traffic-jam':car(50,34,.27,ink,face);car(34,58,.32,ink,face);car(66,58,.32,ink,face);break;
  case 'roadworks':
   disk(42,31,6);line('M33 65L39 47L45 41L55 48M39 49L48 57V68',6);
   line('M31 42L64 62',3);path('M52 67L64 56L72 62L69 67Z');break;
  case 'ascent':case 'descent':
   if(k==='ascent')flip();
   path('M26 43L72 66H26Z');
   place(54,42,.72,()=>{path('M23 58V45H34L41 32H58L72 45H83V58Z');disk(36,59,6);disk(70,59,6);},.46);break;
  case 'traffic-light-warning':
   box(38,21,24,58,8);for(const [y,color] of [[32,'#ff3440'],[50,'#ffbf13'],[68,'#32df88']])disk(50,y,6.6,color);break;
  case 'wildlife':
   path('M19 40L34 45L56 43L64 30L76 34L79 41L68 39L61 54L46 56L34 51L28 57Z');
   line('M36 49L26 62M40 50L35 65M56 49L59 60L68 64M54 49L51 66M67 34L58 23M64 30L55 29M69 34L68 26',3.8);break;
  case 'children':walk(39,50,.54);walk(62,54,.42);break;
  case 'snow':ice(50,50,.69);break;
  case 'slippery':
   car(50,39,.41,ink,face,-.15);
   line('M40 58C26 65 56 65 40 74M58 58C44 65 74 65 58 74',3.5);break;
  case 'roundabout-ahead':if(market!==9)flip();place(50,50,.89,()=>arrows(ink));break;
  case 'crosswind':
   line('M34 67V35',4);path('M35 37L46 31V57L35 49ZM49 33L57 37V58L49 57ZM60 38L68 42V60L60 59ZM71 43L80 47V61L71 60Z');break;
  case 'pedestrian-crossing':case 'pedestrian':
   walk(50,k==='pedestrian'?50:46,k==='pedestrian'?.67:.56);
   if(k==='pedestrian-crossing')line('M33 69H39M47 69H53M61 69H67',3.5);break;
  case 'bicycle-crossing':
   for(const x of [33,67]){disk(x,57,11);disk(x,57,7.5,face);}
   line('M33 57L42 40H60L49 57H33M49 57L39 34H34M67 57L58 33H65',3.6);break;
  case 'rail-open':
   box(29,40,37,19,2);box(30,30,17,17,1);box(34,34,8,8,1,face);
   path('M53 43L51 35H61L59 44M66 48L76 59H65Z');disk(55,28,4);disk(47,23,3);
   for(const x of [35,49,63])disk(x,64,5);break;
  case 'rail-gate':
   line('M22 46H78M27 59H73',5);for(let x=32;x<=68;x+=12)line('M'+x+' 36V65',6);break;
  case 'gravel':
   car(43,48,.46,ink,face);for(const [x,y,r] of [[59,62,3],[65,53,3.5],[74,48,3],[75,57,2],[66,41,2]])disk(x,y,r);break;
  case 'two-way':line('M38 69V31M29 41L38 31L47 41M62 31V69M53 59L62 69L71 59',5.5);break;
  case 'livestock':
   box(26,39,40,18,5);path('M60 44L58 32L66 36H72L77 32L75 46L80 49L77 53L65 51Z');
   line('M27 43L21 54M33 53V64M42 53V65M55 53V65M62 53V64',4);break;
  case 'general':box(45,25,10,34,5);disk(50,70,6);break;
  case 'bridge':case 'river':
   path(k==='bridge'?'M20 52H30L47 32L52 37L34 59H23ZM80 52H70L58 38L54 43L66 59H77Z':'M20 48H45V59H24Z');
   if(k==='river')car(54,39,.37,ink,face,.55);
   line('M30 64Q35 58 40 64T50 64T60 64T70 64M39 72Q44 66 49 72T59 72',3);break;
  case 'aircraft':
   path('M47 43L48 24Q50 15 53 24L54 43L79 55V60L54 54V68L63 74V77L50 74L37 77V74L46 68V54L21 60V55Z');break;
  case 'rail':line('M32 32L68 68M32 68L68 32',8);break;
 }
}
function hasData(data){return !!data&&!data.limited&&(data.frames?.some(f=>f.o.length||f.b.length)||data.signs?.some(r=>r.signs.length)||data.speedLimits?.some(r=>r.limit||passingTypes[r.passing]));}
const api={normalize,at,draw,hasData,iconKey,description,types,plates,passingTypes,drawPlate};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.BVTrafficSigns=api;
})(typeof globalThis!=='undefined'?globalThis:this);
