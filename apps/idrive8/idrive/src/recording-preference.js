"use strict";
var fs=require("fs"), path=require("path"), crypto=require("crypto");
function location(owner){return "/var/opt/bimmervision-id8-recorder/preferences/"+owner;}
function directory(dir,owner){
 var st=fs.lstatSync(dir);
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==owner||(st.mode&511)!==448)throw Error("Unsafe recording preference directory");
}
function readValue(dir,owner,name,marker){
 var fd;
 try{
  directory(dir,owner);
  fd=fs.openSync(path.join(dir,name),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  var st=fs.fstatSync(fd);
  if(!st.isFile()||st.uid!==owner||(st.mode&511)!==384||st.size>2048)throw Error("Unsafe preference file");
  return marker ? true : JSON.parse(fs.readFileSync(fd,"utf8"));
 }catch(e){if(e.code==="ENOENT")return undefined;throw Error("Recording preference unavailable: "+e.message);}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function syncDirectory(dir){
 var fd=fs.openSync(dir,"r");
 try{fs.fsyncSync(fd);}catch(e){if(e.code!=="EINVAL"&&e.code!=="ENOTSUP")throw e;}finally{fs.closeSync(fd);}
}
function writeValue(dir,owner,name,value,initialize){
 directory(dir,owner);
 var file=path.join(dir,name),tmp=file+".tmp-"+crypto.randomBytes(8).toString("hex"),fd;
 try{
  fd=fs.openSync(tmp,"wx",384);fs.writeFileSync(fd,JSON.stringify(value)+"\n");
  if(process.getuid()!==owner)fs.fchownSync(fd,owner,owner);
  fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;directory(dir,owner);
  if(initialize){try{fs.linkSync(tmp,file);}catch(e){if(e.code!=="EEXIST")throw e;}}
  else fs.renameSync(tmp,file);
  syncDirectory(dir);
 }finally{
  if(fd!==undefined)fs.closeSync(fd);
  try{fs.unlinkSync(tmp);}catch(e){if(e.code!=="ENOENT")throw e;}
 }
}
function recording(dir,owner,name){
 var v=readValue(dir,owner,name||"recording-preference.json");
 if(v!==undefined&&(!v||typeof v.continuous!=="boolean"))throw Error("Invalid recording preference");
 return v;
}
function read(dir,owner,name){
 var v=recording(dir,owner,name);
 if(v===undefined)return undefined;
 return name ? {continuous:v.continuous,localWifi:v.continuous&&v.localWifi===true}:v.continuous;
}
function write(dir,owner,continuous,initialize,name,localWifi){
 if(typeof continuous!=="boolean")throw Error("Invalid recording preference");
 var old=recording(dir,owner,name),value={continuous:continuous};
 if(name){
  value.localWifi=continuous&&localWifi===true;
  if(old&&old.continuous===continuous&&old.localWifi===value.localWifi)return;
 }else{
  if(old&&(initialize||old.continuous===continuous))return;
  value.action=crypto.randomBytes(16).toString("hex");
 }
 writeValue(dir,owner,name||"recording-preference.json",value,initialize);
}
function sleepRecording(dir,owner){return readValue(dir,owner,"recording-sleep.json")===true;}
function setSleepRecording(dir,owner,enabled){
 if(typeof enabled!=="boolean")throw Error("Invalid recording sleep preference");
 if(sleepRecording(dir,owner)!==enabled)writeValue(dir,owner,"recording-sleep.json",enabled);
}
function selectedVolume(dir,owner){
 var v=readValue(dir,owner,"selected-volume.json");
 if(v!==undefined&&(typeof v!=="string"||!path.isAbsolute(v)||v.length>512))throw Error("Invalid drive preference");
 return v;
}
function setVolume(dir,owner,volume){
 if(typeof volume!=="string"||!path.isAbsolute(volume)||volume.length>512)throw Error("Invalid drive preference");
 if(selectedVolume(dir,owner)!==volume)writeValue(dir,owner,"selected-volume.json",volume);
}
function visitWifi(dir,owner,visit,fallback){
 var v=visit&&readValue(dir,owner,"phone-visit-wifi.json");
 return v&&v.visit===visit&&typeof v.enabled==="boolean"?v.enabled:fallback===true;
}
function setVisitWifi(dir,owner,visit,enabled){
 if(typeof visit!=="string"||!visit||visit.length>128||typeof enabled!=="boolean")throw Error("Invalid phone visit");
 writeValue(dir,owner,"phone-visit-wifi.json",{visit:visit,enabled:enabled});
}
function widget(dir,owner){return readValue(dir,owner,"widget-lock-on-tap",true)===true;}
function setWidget(dir,owner,on){
 directory(dir,owner);
 if(typeof on!=="boolean")throw Error("Invalid widget preference");
 if(widget(dir,owner)===on)return;
 if(on)writeValue(dir,owner,"widget-lock-on-tap",true);
 else{
  try{fs.unlinkSync(path.join(dir,"widget-lock-on-tap"));}catch(e){if(e.code!=="ENOENT")throw e;}
  syncDirectory(dir);
 }
}
function controls(value){var out={};['continuous','volume','transfer','deleteAll','notificationTest','recordingAction','backupCommand','driveCommand','playback','usbSpeedTest','widgetLock','forgetPhone','disconnectDevice'].forEach(function(k){if(value&&Object.prototype.hasOwnProperty.call(value,k))out[k]=value[k];});return out;}
function phonePolicy(dir,owner){return read(dir,owner,'continuous-phone.json') || {continuous:false,localWifi:false};}
function readPhone(dir,owner){return phonePolicy(dir,owner).continuous;}
function writePhone(dir,owner,enabled,localWifi){write(dir,owner,enabled,false,'continuous-phone.json',localWifi);}
// A new generation on every opt-in invalidates old browser approvals even if
// the recorder never observed the intervening opt-out.
function tailnet(dir,owner){
 var v=readValue(dir,owner,"tailscale-access.json");
 if(v===undefined||v===null)return null;
 if(typeof v!=="string"||!/^[a-f0-9]{32}$/.test(v))throw Error("Invalid Tailscale setting");
 return v;
}
function setTailnet(dir,owner,enabled){
 if(typeof enabled!=="boolean")throw Error("Invalid Tailscale setting");
 if(enabled&&tailnet(dir,owner))return;
 writeValue(dir,owner,"tailscale-access.json",enabled?crypto.randomBytes(16).toString("hex"):null);
}
function tailnetApproval(dir,owner){return readValue(dir,owner,"tailscale-browser.json");}
function saveTailnetApproval(dir,owner,approval){writeValue(dir,owner,"tailscale-browser.json",approval);}
// Keep only bounded, non-secret per-phone notice markers. Pairing secrets,
// session handles and the original client IDs stay out of this preference.
function phoneAdvice(dir,owner,key,mark){
 if(!/^[a-f0-9]{32}$/.test(key))return false;
 var file="phone-cpu-notices.json",keys=readValue(dir,owner,file);
 keys=Array.isArray(keys)?keys.filter(function(x){return typeof x==="string"&&/^[a-f0-9]{32}$/.test(x);}):[];
 if(keys.indexOf(key)>=0)return false;
 if(mark)writeValue(dir,owner,file,keys.slice(-31).concat(key));
 return true;
}
module.exports={phoneAdvice:phoneAdvice,phonePolicy:phonePolicy,readPhone:readPhone,writePhone:writePhone,location:location,
 read:read,recording:recording,write:write,controls:controls,selectedVolume:selectedVolume,setVolume:setVolume,
 visitWifi:visitWifi,setVisitWifi:setVisitWifi,widget:widget,setWidget:setWidget,
 sleepRecording:sleepRecording,setSleepRecording:setSleepRecording,
 tailnet:tailnet,setTailnet:setTailnet,tailnetApproval:tailnetApproval,saveTailnetApproval:saveTailnetApproval};
