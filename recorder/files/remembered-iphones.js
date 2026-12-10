"use strict";
var fs = require("fs"), crypto = require("crypto"), path = require("path");
var UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i, DIGEST=/^[a-f0-9]{64}$/;
function digest(entry){return typeof entry==="string"?entry:entry.digest;}
function deviceName(value){
  if(typeof value!=="string")return "";
  return Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g,"").trim()).slice(0,64).join("");
}
function devices(file) {
  var fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    var stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 511) !== 384 || stat.size > 16384)
      throw Error("Invalid remembered phone registry");
    var saved = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw Error("Invalid remembered phone registry");
    if(Object.keys(saved).length>32||Object.keys(saved).some(function(id){
      return !UUID.test(id)||!saved[id]||!DIGEST.test(digest(saved[id]));
    }))throw Error("Invalid remembered phone registry");
    return saved;
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw e;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
exports.read = function(file){
  var saved=devices(file),result={};
  Object.keys(saved).forEach(function(id){result[id]=digest(saved[id]);});
  return result;
};
function write(file,saved,onPublished){
  var tmp = file + "." + crypto.randomBytes(12).toString("hex");
  var fd = fs.openSync(tmp, "wx", 384);
  try {
    fs.writeFileSync(fd, JSON.stringify(saved));
    fs.fsyncSync(fd);
    fs.renameSync(tmp, file);
    if(onPublished)onPublished();
    const dir=fs.openSync(path.dirname(file),"r");
    try{fs.fsyncSync(dir);}catch(e){if(e.code!=="EINVAL"&&e.code!=="ENOTSUP")throw e;}finally{fs.closeSync(dir);}
  } finally {
    fs.closeSync(fd);
    try { fs.unlinkSync(tmp); } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
}

exports.change = function(file,id,value,name){
  if(!UUID.test(id)||(value!==null&&!DIGEST.test(value)))throw Error("Invalid iPhone enrollment");
  var saved=devices(file),old=saved[id];
  if(value){
    if(!old&&Object.keys(saved).length>=32)throw Error("Remembered phone limit reached");
    var same=old&&digest(old)===value;
    saved[id]={digest:value,name:deviceName(name)||(same&&old.name)||"",
      revision:same&&old.revision||crypto.randomBytes(16).toString("hex")};
  }else delete saved[id];
  write(file,saved);
};

class SavedPhones {
  constructor(file){
    this.file=file;this.key=crypto.randomBytes(32);this.rows=null;this.result=null;
  }
  handle(id,entry){
    return crypto.createHmac("sha256",this.key).update(id+":"+digest(entry)+":"+(entry.revision||"")).digest("hex");
  }
  refresh(saved,connectedId){
    saved=saved||devices(this.file);
    const ids=Object.keys(saved).sort();
    this.rows=ids.map(id=>{
      const suffix=id.slice(-6).toUpperCase();
      const unique=ids.filter(other=>other.slice(-6).toUpperCase()===suffix).length===1;
      return {id:this.handle(id,saved[id]),connected:id===connectedId,label:(deviceName(saved[id].name)||"iPhone")+" · "+(unique?suffix:id)};
    });
    return this.rows;
  }
  command(cmd,transfer){
    if(!cmd||typeof cmd.id!=="string"||!/^[a-f0-9]{32}$/.test(cmd.id)||this.result&&this.result.id===cmd.id)return;
    try{
      if(!Array.isArray(cmd.targets)||!cmd.targets.length||cmd.targets.length>32||new Set(cmd.targets).size!==cmd.targets.length)
        throw Error("Select a saved iPhone.");
      const saved=devices(this.file),ids=Object.keys(saved).filter(id=>cmd.targets.includes(this.handle(id,saved[id])));
      if(ids.length!==cmd.targets.length)throw Error("Saved iPhones changed. Select the phone again.");
      ids.forEach(id=>{delete saved[id];});
      write(this.file,saved,()=>{if(transfer)transfer.revokeSavedPhones(ids);});
      this.refresh(saved,transfer&&transfer.connectedSavedPhone());
      this.result={id:cmd.id,ok:true};
    }catch(e){this.result={id:cmd.id,ok:false,message:"Could not remove the selection. Refresh saved iPhones and try again."};}
  }
}
exports.SavedPhones=SavedPhones;
