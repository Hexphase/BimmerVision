'use strict';
const path=require('path'),io=require('./io');
const TARGET='323207';

// The directory is the service-owned preferences parent, local to this head unit.
// This records a successful profile, never a lease or a command to replay.
class CameraProfile {
 constructor(directory,uid){
  this.file=path.join(directory,'camera-profile-'+uid+'.json');
 }
 async load(){
  try{
   const st=await io.safePath(this.file,'file');
   if(st.uid!==process.getuid()||(st.mode&63)!==0||st.size>128)return null;
   const data=JSON.parse(await io.readFile(this.file,'utf8'));
   return data && data.schema===1 && data.profile===TARGET && Object.keys(data).length===2?TARGET:null;
  }catch(ignore){return null;}
 }
 async save(profile){
  if(profile!==TARGET)throw Error('Unsupported live camera profile');
  await io.atomicJSON(this.file,{schema:1,profile});
  await io.syncDir(path.dirname(this.file));
 }
}
module.exports={CameraProfile,TARGET};
