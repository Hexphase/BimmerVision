"use strict";
var crypto=require("crypto"), preference=require("./recording-preference");
var backupKeys=["autoUpload","pauseRecording","doNotBackupWhileDriving","onlyLockedDrives"];
var booleanKeys=["sleepRecording","autoBackupLockedBMW","recordingEnabled","continuousPhone","localWifi","tailscaleEnabled","widgetLockOnTap"].concat(backupKeys);

function reject(code,message){var error=Error(message);error.statusCode=code;throw error;}
function object(value){return !!value&&typeof value==="object"&&!Array.isArray(value);}
function driveId(drive){
 return crypto.createHash("sha256").update(JSON.stringify([drive.mount,drive.device||""])).digest("hex").slice(0,32);
}
function CarSettings(options){this.options=options;}
CarSettings.prototype.context=async function(){
 var o=this.options, control=await o.controls.read(), desk=o.status(), phone=preference.phonePolicy(o.directory,o.uid);
 var visit=control.transfer&&control.transfer.visible?control.transfer.visit:"";
 var local=visit?preference.visitWifi(o.ram,o.uid,visit,control.transfer.localWifi):phone.localWifi;
 var drives=(desk.drives||[]).filter(function(d){return typeof d.mount==="string";});
 var current=control.volume||(desk.drive&&desk.drive.mount);
 var selected=drives.filter(function(d){return d.mount===current;})[0], backup=desk.backup||{};
 var values={backupMethod:backup.backupMethod||(backup.configured?"idriveWifi":"mobile"),
  autoBackupLockedBMW:backup.autoBackupLockedBMW===true,sleepRecording:preference.sleepRecording(o.directory,o.uid),
  recordingEnabled:control.continuous===true,selectedDriveId:selected?driveId(selected):null,
  continuousPhone:phone.continuous,localWifi:local===true,tailscaleEnabled:!!preference.tailnet(o.directory,o.uid),widgetLockOnTap:preference.widget(o.directory,o.uid)};
 backupKeys.forEach(function(key){values[key]=backup[key]===true;});
 var output={schemaVersion:1,values:values,backupMethodSelected:backup.backupMethodSelected===true,backupConfigured:backup.configured===true,
  canSelectDrive:!desk.activeId&&desk.state!=="Recording"&&!desk.writeInProgress&&!desk.finalizing&&!desk.deleting&&!desk.recovering&&!desk.testingSpeed,
  drives:drives.map(function(d){return {id:driveId(d),name:String(d.name||"USB").slice(0,128)};})};
 return {output:output,drives:drives,desk:desk,visit:visit};
};
CarSettings.prototype.read=async function(){return (await this.context()).output;};
CarSettings.prototype.update=async function(body,authorize){
 if(!object(body)||Object.keys(body).length!==2||body.schemaVersion!==1||!object(body.changes)||Object.keys(body.changes).length!==1)
  reject(400,"Send one version 1 setting.");
 var key=Object.keys(body.changes)[0],value=body.changes[key];
 if(key==="backupMethod"){
  if(value!=="mobile"&&value!=="idriveWifi")reject(400,"Choose mobile or idriveWifi.");
 }else if(key==="selectedDriveId"){
  if(typeof value!=="string"||!/^[a-f0-9]{32}$/.test(value))reject(400,"Select a connected USB drive.");
 }else if(booleanKeys.indexOf(key)<0||typeof value!=="boolean")reject(400,"Unknown setting or invalid value.");
 var c=await this.context(), state=c.output, v=state.values, o=this.options;
 authorize();
 if(key==="selectedDriveId"){
  var chosen=c.drives.filter(function(d){return driveId(d)===value;})[0];
  if(!chosen)reject(409,"The selected USB drive is no longer connected.");
  if(value!==v.selectedDriveId&&!state.canSelectDrive)reject(409,"Wait for recording and USB writes to finish.");
  preference.setVolume(o.directory,o.uid,chosen.mount);
 }else if(key==="recordingEnabled"){
  if(value&&(!c.desk.drive||c.desk.deleting||c.desk.testingSpeed||c.desk.recovering))reject(409,"Select a ready USB drive before recording.");
  preference.write(o.directory,o.uid,value);
 }else if(key==="sleepRecording")preference.setSleepRecording(o.directory,o.uid,value);
 else if(key==="backupMethod"||key==="autoBackupLockedBMW"){
  var service=o.backup();
  if(!service)reject(503,"Remote Backup unavailable.");
  if(key==="autoBackupLockedBMW"&&v.backupMethod!=="mobile")reject(409,"Choose BimmerVision Mobile App first.");
  await service.command({action:"method",id:crypto.randomBytes(16).toString("hex"),
   mobileToggle:key==="autoBackupLockedBMW",backupMethod:key==="backupMethod"?value:"mobile",autoBackupLockedBMW:key==="autoBackupLockedBMW"?value:true},authorize);
 }else if(key==="widgetLockOnTap")preference.setWidget(o.directory,o.uid,value);
 else if(key==="tailscaleEnabled")preference.setTailnet(o.directory,o.uid,value);
 else if(key==="continuousPhone")preference.writePhone(o.directory,o.uid,value,v.localWifi);
 else if(key==="localWifi"){
  if(!c.visit&&!v.continuousPhone)reject(409,"Open Connect Phone to change the Wi-Fi connection.");
  if(c.visit)preference.setVisitWifi(o.ram,o.uid,c.visit,value);
  if(v.continuousPhone)preference.writePhone(o.directory,o.uid,true,value);
 }else{
  var backup=o.backup();
  if(v.backupMethod!=="idriveWifi")reject(409,"Select iDrive Wi-Fi first.");
  if(!backup||!state.backupConfigured)reject(409,"Set up Remote Backup in iDrive first.");
  if(key==="pauseRecording"&&!v.autoUpload)reject(409,"Enable Auto Upload before changing this setting.");
  var command={action:"settings",id:crypto.randomBytes(16).toString("hex")};
  command[key]=value;
  await backup.command(command,authorize);
 }
 var result=await this.read();
 if(result.values[key]!==value)reject(409,"The setting changed. Refresh its current value.");
 return result;
};
module.exports={CarSettings:CarSettings};
