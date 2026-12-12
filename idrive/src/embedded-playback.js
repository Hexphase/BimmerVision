"use strict";

// Draw inside the app's own iDrive page so BMW popups and cameras keep priority.
function picture(width,height) {
  const h=Math.min(height-96,width*3/4),w=h*4/3;
  return {x:(width-w)/2,y:(height-96-h)/2,w:w,h:h};
}
function tileAt(box,x,y) {
  const p=picture(box.w,box.h);
  if(x<p.x||x>=p.x+p.w||y<p.y||y>=p.y+p.h)return null;
  return (x>=p.x+p.w/2?1:0)+(y>=p.y+p.h/2?2:0);
}
function transport(width) {
  return {start:160,end:width-160,lock:width-112};
}
function frame(width, height, position, paused, ended, tile, seekFocus, lockState) {
  const words = [];
  function number(value) {
    const data = Buffer.alloc(4);
    data.writeFloatLE(value, 0);
    return data.readUInt32LE(0);
  }
  function shape(op, coords, color) {
    words.push(op, ...coords.map(number), color);
  }
  const white = 0xf5f7faff, blue = 0x54baffff;
  const cy = height - 48, {start,end,lock}=transport(width);
  const p=picture(width,height);
  words.push(1,0x101215ff,13,...[p.x,p.y,p.w,p.h].map(number));
  const zoom=Number.isInteger(tile),scale=zoom?2:1;
  const left=p.x-(zoom?(tile%2)*p.w:0),top=p.y-(zoom?Math.floor(tile/2)*p.h:0);
  words.push(19,...[left,top,p.w*scale,p.h*scale,0].map(number),1,14);
  const track = seekFocus ? white : 0x8d9298ff;
  shape(4,[36,cy-32,76,64,6],seekFocus ? 0x262a30ff : 0x1769a6ff);
  if (paused || ended) {
    words.push(10, 1);
    [[60,cy-18],[60,cy+18],[90,cy]].forEach(p=>words.push(number(p[0]),number(p[1]),white));
  } else {
    shape(2, [58, cy-18, 10, 36], white);
    shape(2, [78, cy-18, 10, 36], white);
  }
  shape(2,[start, cy-2, end-start, 4],track);
  const x = start + Math.min(1,Math.max(0,position))*(end-start);
  if(x>start) shape(2,[start,cy-2,x-start,4],blue);
  if(seekFocus) shape(4,[x-9,cy-16,18,32,4],blue);
  shape(4,[x-2,cy-10,4,20,2],white);
  const locked=lockState==='locked', pending=lockState==='pending';
  const button=locked?0x1769a6ff:0x262a30ff, ink=pending?0x8d9298ff:white;
  shape(4,[lock,cy-32,76,64,6],button);
  // A hollow shackle above the body opens on the right until the lock is confirmed.
  shape(4,[lock+25,cy-21,26,29,10],ink);
  shape(4,[lock+31,cy-15,14,23,5],button);
  if(!locked)shape(2,[lock+44,cy-6,8,11],button);
  shape(4,[lock+19,cy-1,38,23,4],ink);
  if(pending){
    for(const dx of [27,36,45])shape(4,[lock+dx,cy+9,4,4,2],button);
  }else shape(4,[lock+36,cy+6,4,10,2],button);
  const data = Buffer.alloc(words.length*4);
  words.forEach((v,i)=>data.writeUInt32LE(v>>>0,i*4));
  return data;
}

function present(display, file, position, paused, ended, tile, seekFocus, lockState) {
  const box = display.embed;
  if(display.boundFile!==file) {
    display.mode=2;
    display.frameOverride=box;
    display.file=file;
    if(!display.boundFile)display.layout();
    else{
      const id=Buffer.alloc(4);id.writeUInt32LE(1,0);
      display.send(13,Buffer.concat([id,Buffer.from(file)]));
    }
    display.boundFile=file;
    const claim=Buffer.alloc(20);
    claim.writeUInt32LE(1,0);
    [0,0,box.w,box.h].forEach((v,i)=>claim.writeFloatLE(v,4+i*4));
    display.send(9,claim);
  }
  if(display.caps&2){
    const grab=Buffer.alloc(8);grab.writeUInt32LE(1,0);grab.writeUInt32LE(3,4);
    display.send(0x4d520002,grab);
  }
  redraw(display,position,paused,ended,tile,seekFocus,lockState);
}

function redraw(display,position,paused,ended,tile,seekFocus,lockState) {
  if(!display.embed||!display.boundFile)return;
  display.lastVideoFrame=frame(display.embed.w,display.embed.h,position,paused,ended,tile,seekFocus,lockState);
  display.send(7,display.lastVideoFrame);
}
// Claim only the image rectangle. The rotary controller stays with the list.
function preview(display,file){
  const b=display.box;
  const w=2*Math.floor(Math.min(b.w*0.42,(b.h-96)*4/3)/2),h=2*Math.floor(w*3/8);
  if(w<180||h<120)return;
  display.mode=1;
  display.frameOverride={x:b.x+b.w-w-18,y:b.y+b.h-h-16,w:w,h:h};
  display.file=file;
  display.layout();
  const data=Buffer.alloc(18*4);
  let n=0;
  function word(v){data.writeUInt32LE(v,n);n+=4}
  function scalar(v){data.writeFloatLE(v,n);n+=4}
  word(19);[0,0,w,h,0].forEach(scalar);word(1);
  word(10);word(1);
  const r=h*0.19;
  for(const point of [[-0.65,-1],[-0.65,1],[1.08,0]]){
    scalar(w/2+point[0]*r);scalar(h/2+point[1]*r);word(0xffffff80);
  }
  display.send(7,data);
  if(display.caps&1){
    const claim=Buffer.alloc(20);
    claim.writeUInt32LE(1,0);
    claim.writeFloatLE(w,12);claim.writeFloatLE(h,16);
    display.send(9,claim);
  }
  return data;
}
module.exports={present,tileAt,redraw,transport,preview};
