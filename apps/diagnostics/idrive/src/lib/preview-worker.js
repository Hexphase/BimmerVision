'use strict';
global.print=()=>{};global.printErr=()=>{};
const Decoder=require('./broadway/Decoder');
const chunks=[];let length=0;
process.stdin.on('data',chunk=>{length+=chunk.length;if(length>2*1024*1024)process.exit(2);chunks.push(chunk);});
process.stdin.on('end',()=>{
 const bytes=Buffer.concat(chunks),prefix=Buffer.from([0,0,0,1]);
 const decoder=new Decoder();let ready=false;
 decoder.onPictureDecoded=(y,w,h)=>{
  if(ready||w<16||h<10||w*h>4096*2160||y.length<w*h)return;
  const out=Buffer.alloc(160);
  for(let row=0;row<10;row++)for(let col=0;col<16;col++){
   let sum=0,count=0;
   for(let j=Math.floor(row*h/10);j<Math.floor((row+1)*h/10);j++)
    for(let i=Math.floor(col*w/16);i<Math.floor((col+1)*w/16);i++){sum+=y[j*w+i];count++;}
   out[row*16+col]=Math.round(sum/count);
  }
  ready=true;process.stdout.write(out);
 };
 let pos=bytes.indexOf(prefix);
 while(pos>=0&&!ready){const next=bytes.indexOf(prefix,pos+4);decoder.decode(bytes.subarray(pos,next<0?bytes.length:next));pos=next;}
 if(!ready)process.exitCode=1;
});
