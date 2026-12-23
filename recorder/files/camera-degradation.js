'use strict';
// Same ID7 read-only XView3D getters as the Diagnostics app. Keep these
// replies out of the controller's untagged CurrentState transport.
function decode(text){
 const rows=text.trim().split(/\r?\n/);
 if(rows.length!==3||rows.some(s=>!/^ok [a-f\d]{2}$/i.test(s)))return null;
 const [top,side,raw]=rows.map(s=>parseInt(s.slice(3),16));
 return {top:top<2?top:null,side:side<2?side:null,recorderRaw:raw===255?null:raw};
}
class Degradation {
 constructor(file,spawn){
  this.file=file;this.spawn=spawn||require('child_process').spawn;
  this.next=0;this.child=null;this.state=null;
 }
 read(now){
  if(now<this.next||this.child)return;
  this.next=now+120000000;
  let child;
  try{child=this.spawn(this.file,['serve'],{stdio:['pipe','pipe','ignore']});}
  catch(ignore){return;}
  this.child=child;
  let text='';
  const timer=setTimeout(()=>{
   if(this.child!==child)return;
   this.child=null;this.state=null;
   try{child.kill('SIGKILL');}catch(ignore){}
  },6000);
  const finish=()=>{
   clearTimeout(timer);
   if(child!==this.child)return;
   this.child=null;this.state=decode(text);
  };
  child.once('error',finish);child.once('close',finish);
  child.stdout.on('data',b=>{if(text.length<256)text+=b;});
  child.stdin.on('error',()=>{});
  child.stdin.end([32,33,37].map(id=>'call 0x3003 1 '+id+' 1\n').join(''));
 }
 stop(){
  if(this.child){const child=this.child;this.child=null;try{child.kill('SIGKILL');}catch(ignore){}}
  this.state=null;this.next=0;
 }
}
module.exports={Degradation,decode};
