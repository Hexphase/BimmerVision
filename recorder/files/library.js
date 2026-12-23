'use strict';
var fs=require('fs'),path=require('path'),crypto=require('crypto'),io=require('./io');
var UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function error(code,message){var e=Error(message);e.statusCode=code;return e;}
// A recorder reserves the next segment's predecessor before publishing it.
// This covers the brief interval where neither an active directory nor its
// successor manifest exists. Leases are process-local; persisted partials cover
// recovery after a process restart.
var predecessorLeases=new Map();
function reservePredecessor(root){var key=path.resolve(root),leases=predecessorLeases.get(key);if(!leases){leases=new Set();predecessorLeases.set(key,leases);}var token={id:null},released=false;leases.add(token);return {protect:function(id){if(released)throw Error('Predecessor lease released');if(id!==null&&!UUID.test(id))throw Error('Invalid predecessor UUID');token.id=id;},release:function(){if(released)return;released=true;leases.delete(token);if(!leases.size)predecessorLeases.delete(key);}};}
function assertUnreserved(root,id){var leases=predecessorLeases.get(root),blocked=false;if(leases)leases.forEach(function(lease){if(lease.id===id)blocked=true;});if(blocked)throw error(409,'Recording is reserved for an active successor');}
async function readManifest(root,id,partial){var dir=path.join(root,id+(partial?'.partial':''));await io.safePath(dir,'directory');await io.safePath(path.join(dir,'capture.bvr'),'file');var file=path.join(dir,'manifest.json');await io.safePath(file,'file');var fd=await io.open(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),m;
 try{var st=await io.fstat(fd);if(!st.isFile()||st.size>1048576)throw Error('Invalid manifest file/size');m=JSON.parse((await io.readAt(fd,st.size,0)).toString('utf8'));}finally{await io.close(fd);}
 if(m.id!==id||m.schemaVersion!==1||m.format!=='bvr1')throw Error('Invalid recording manifest');return m;}
function Library(root,options){options=options||{};this.root=path.resolve(root);this.guard=options.guard;this.activeId=options.activeId||function(){return null;};this.readers={};this.serial=Promise.resolve();this.mutating=false;this.catalog=null;this.dirtyIds=new Set();this.catalogScans=0;this.catalogCounts=null;this.summaryRevision=0;this.overviews=new (require('./recording-overview'))({cacheDir:options.cacheDir});}
Library.prototype.invalidateSummary=function(id){
 this.summaryRevision++;
 this.catalogCounts=null;
 if(id && UUID.test(id))this.dirtyIds.add(id);
 else {this.catalog=null;this.dirtyIds.clear();}
};
Library.prototype.check=async function(){try{if(!this.guard||typeof this.guard.check!=='function')throw Error('USB guard required');await this.guard.check();await io.safePath(this.root,'directory');}catch(e){this.overviews.cancel();throw error(503,e.message);}};
Library.prototype.id=function(id){if(typeof id!=='string'||!UUID.test(id))throw error(400,'Invalid recording UUID');return id;};
Library.prototype.manifest=async function(id){this.id(id);return readManifest(this.root,id,false);};
// Only immutable finalized timestamps are used to propose a deletion. Compare
// the ordering keys during the existing dependency scan, so an added or edited
// manifest cannot silently make the proposed clip newer than another candidate.
function retentionTime(m){return m.complete===true && typeof m.startedAt==='string' ? Date.parse(m.startedAt) : NaN;}
Library.prototype.checkRetentionOrder=function(id,m,catalog){
 if(!catalog)return;
 var entry=catalog.get(id),stamp=retentionTime(m);
 if(!entry || !(entry.stamp===stamp || (Number.isNaN(entry.stamp)&&Number.isNaN(stamp)))){
  this.invalidateSummary(id);
  var changed=error(409,'Recording order changed during retention');
  changed.code='RETENTION_ORDER_CHANGED';
  throw changed;
 }
};
var directoryFlags=fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
function sameFile(a,b){return a.dev===b.dev && a.ino===b.ino;}
async function readPinnedManifest(parent,id,partial,device){
 var dir=path.join(parent,id+(partial?'.partial':''));
 var child=await io.open(dir,directoryFlags);
 try{
  var childStat=await io.fstat(child);
  if(childStat.dev!==device || !childStat.isDirectory())throw Error('Recording directory changed');
  var pinned='/proc/self/fd/'+child, capture=await io.lstat(pinned+'/capture.bvr');
  if(!capture.isFile() || capture.dev!==device)throw Error('Invalid capture file');
  var manifest=pinned+'/manifest.json';
  var fd=await io.open(manifest,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   var file=await io.fstat(fd);
   if(file.dev!==device || !file.isFile() || file.size>1048576)throw Error('Invalid manifest file/size');
   var raw=await io.readAt(fd,file.size,0);
   var current=await io.lstat(manifest);
   if(raw.length!==file.size || !sameFile(file,current) || current.size!==file.size ||
      current.mtime.getTime()!==file.mtime.getTime())throw Error('Manifest changed');
   var m=JSON.parse(raw.toString('utf8'));
   if(m.id!==id || m.schemaVersion!==1 || m.format!=='bvr1')throw Error('Invalid recording manifest');
   if(!sameFile(childStat,await io.lstat(dir)))throw Error('Recording directory changed');
   return m;
  }finally{await io.close(fd);}
 }finally{await io.close(child);}
}
async function scanDependencies(id,catalog,names,read){
 for(var i=0;i<names.length;i++){var name=names[i],partial=name.endsWith('.partial'),successor=partial?name.slice(0,-8):name;if(!UUID.test(successor)||successor===id)continue;var m;
  try{try{m=await read(successor,partial);}catch(e){if(!partial||e.code!=='ENOENT')throw e;/* Atomic finalization may have renamed this partial since readdir. */m=await read(successor,false);}if(typeof m.requiresPrevious!=='boolean'||(m.previousId!=null&&!UUID.test(m.previousId)))throw Error('Invalid dependency metadata');}
  catch(e){throw error(409,'Recording dependencies cannot be checked safely');}
  if(!partial || m.complete===true)this.checkRetentionOrder(successor,m,catalog);
  if(m.requiresPrevious&&m.previousId===id)throw error(409,'Recording is required by a retained successor');
 }
}
Library.prototype.assertNoDependencies=async function(id,catalog){
 assertUnreserved(this.root,id);
 if(process.platform!=='linux' || !fs.constants.O_DIRECTORY || !fs.constants.O_NOFOLLOW){
  await scanDependencies.call(this,id,catalog,await io.readdir(this.root),readManifest.bind(null,this.root));
  assertUnreserved(this.root,id);
  return null;
 }
 var expected=await io.safePath(this.root,'directory');
 var fd=await io.open(this.root,directoryFlags);
 try{
  var opened=await io.fstat(fd);
  if(!sameFile(expected,opened))throw Error('Recording root changed');
  await this.guard.check(fd);
  var pinned='/proc/self/fd/'+fd;
  await scanDependencies.call(this,id,catalog,await io.readdir(pinned),function(child,partial){
   return readPinnedManifest(pinned,child,partial,opened.dev);
  });
  await this.guard.check(fd);
  if(!sameFile(opened,await io.safePath(this.root,'directory')))throw Error('Recording root changed');
  assertUnreserved(this.root,id);
  return opened;
 }finally{await io.close(fd);}
};
Library.prototype.list=async function(readOverview){await this.check();var names=await io.readdir(this.root),out=[];for(var i=0;i<names.length;i++){if(!UUID.test(names[i]))continue;try{var m=await this.manifest(names[i]),active=typeof this.activeId==='function'?this.activeId():this.activeId;if(m.complete===true&&active!==names[i]){try{var overview=await this.overviews.index(path.join(this.root,names[i],'capture.bvr'),m,readOverview);m.route=overview.route;m.endpoints=overview.endpoints;m.routeStatus=overview.routeStatus;}catch(overviewError){m.route=[];m.endpoints=null;}out.push(m);}}catch(e){}}return out.sort(function(a,b){return String(a.sessionId||'').localeCompare(String(b.sessionId||''))||(a.sequence||0)-(b.sequence||0)||a.id.localeCompare(b.id);});};
// The browser lists finalized clips from the same snapshot as the recorder count.
// Preserve the native manifest endpoint for playback and other clients.
var browserCatalogLimit=4096;
function browserClip(m){
 if(m.complete!==true)return null;
 var row={id:m.id,complete:true,locked:m.locked===true,routeStatus:'indexing'};
 ['sessionId','startedAt'].forEach(function(k){if(typeof m[k]==='string')row[k]=m[k].slice(0,128);});
 ['sequence','startMonotonicUs','endMonotonicUs','durationSeconds','bytes'].forEach(function(k){
  if(Number.isFinite(m[k]))row[k]=m[k];
 });
 if(m.metrics){
  row.metrics={};
  ['distanceMeters','distanceKm','topSpeedKph','avgSpeedKph','maxSteeringDeg','brakeEvents'].forEach(function(k){
   var n=m.metrics[k];if(typeof n==='string'&&n.trim())n=Number(n);
   if(Number.isFinite(n))row.metrics[k]=n;
  });
 }
 return row;
}
Library.prototype.listBrowser=async function(readOverview,ids){
 var requested=new Set(typeof ids==='string'?ids.split(',').slice(0,8).filter(function(id){return UUID.test(id);}):[]);
 await this.check();
 for(;;){
  await this.summary();
  var revision=this.summaryRevision,entries=this.catalog,rows=[];
  if(!entries || !this.catalogCounts)continue;
  for(var pair of entries){
   var id=pair[0],entry=pair[1],active=typeof this.activeId==='function'?this.activeId():this.activeId;
   if(!entry || active===id)continue;
   var row=entry.browser;
   // Extremely large libraries still list every clip without retaining all manifests.
   if(row===undefined){try{row=browserClip(await this.manifest(id));}catch(e){continue;}}
   if(!row)continue;
   if(requested.has(id)){
    try{var overview=await this.overviews.index(path.join(this.root,id,'capture.bvr'),row,readOverview);
     row=Object.assign({},row,overview);
    }catch(e){row=Object.assign({},row,{routeStatus:'unavailable'});}
   }
   rows.push(row);
  }
  if(revision===this.summaryRevision)return rows;
 }
};
// Cloud scheduling needs manifests only; never build playback/GPS overviews here.
Library.prototype.backupManifests=async function(){await this.check();var names=await io.readdir(this.root),out=[],active=typeof this.activeId==='function'?this.activeId():this.activeId;for(var i=0;i<names.length;i++){if(!UUID.test(names[i])||names[i]===active)continue;try{var m=await this.manifest(names[i]);if(m.complete===true)out.push(m);}catch(e){}}return out;};
// Grouped drive locks use the same manifests as playback and remote backup.
var reserve=require('./storage-reserve');
Library.prototype.trimOldest=async function(readSpace,authorize){
 var space=await readSpace();
 if(!reserve.needed(space))return null;
 await this.summary();
 var catalog=this.catalog,clips=[];
 catalog.forEach(function(entry,id){
  if(entry && entry.locked===false && Number.isFinite(entry.stamp))clips.push({id:id,stamp:entry.stamp});
 });
 clips.sort(function(a,b){return a.stamp-b.stamp || a.id.localeCompare(b.id);});
 for(var i=0;i<clips.length;i++){
  var id=clips[i].id;
  if(this.readers[id])continue;
  space=await readSpace();
  if(!reserve.needed(space))return null;
  try{await this.remove(id,catalog,authorize);return id;}
  catch(e){
   if(e.code==='RETENTION_ORDER_CHANGED')return null;
   if(e.code==='ENOENT'){this.invalidateSummary(id);return null;}
   if(e.statusCode===403 || e.statusCode===404)continue;
   if(e.statusCode===409 && e.message!=='Recording dependencies cannot be checked safely')continue;
   throw e;
  }
 }
 return null;
};
Library.prototype.driveGroups=async function(){
 var drives=require('./backup-drives').group(await this.backupManifests());
 return drives.map(function(d){var count=d.clips.filter(function(m){return m.locked===true;}).length;return {quality:require('./capture-health').driveQuality(d.clips),id:d.id,startedAt:d.startedAt,membership:crypto.createHash('sha256').update(d.clips.map(function(m){return m.id;}).join(',')).digest('hex'),totalClips:d.clips.length,lockedClips:count,locked:count===d.clips.length,mixed:count>0&&count<d.clips.length,bytes:d.bytes,durationSeconds:d.clips.reduce(function(n,m){return n+(Number(m.durationSeconds)||0);},0)};}).sort(function(a,b){return (Date.parse(b.startedAt)||0)-(Date.parse(a.startedAt)||0)||b.id.localeCompare(a.id);});
};
Library.prototype.setDriveLocked=function(id,membership,locked){
 var self=this;return this.lock(async function(){
  self.id(id);if(typeof locked!=='boolean'||typeof membership!=='string')throw error(400,'Invalid drive lock request');
  await self.check();var groups=require('./backup-drives').group(await self.backupManifests()),drive=groups.filter(function(d){return d.id===id;})[0];
  if(!drive||crypto.createHash('sha256').update(drive.clips.map(function(m){return m.id;}).join(',')).digest('hex')!==membership)throw error(409,'Drive changed. Refresh the drive list and try again.');
  for(var i=0;i<drive.clips.length;i++){var cid=drive.clips[i].id,active=typeof self.activeId==='function'?self.activeId():self.activeId;if(cid===active||self.readers[cid])throw error(409,'Recording is active or transferring. Try again shortly.');assertUnreserved(self.root,cid);await self.resolve(cid,'manifest.json');}
  self.mutating=true;
  try{for(var j=0;j<drive.clips.length;j++){await self.check();var m=await self.manifest(drive.clips[j].id);m.locked=locked;await io.atomicJSON(path.join(self.root,m.id,'manifest.json'),m);await io.syncDir(path.join(self.root,m.id));}return {id:id,locked:locked,totalClips:drive.clips.length};}
  finally{self.mutating=false;drive.clips.forEach(function(m){self.invalidateSummary(m.id);});}
 });
};
Library.prototype.resolve=async function(id,file){this.id(id);if(file!=='capture.bvr'&&file!=='manifest.json'&&file!=='mapping.json')throw error(400,'File is not allowlisted');await this.check();try{var m=await this.manifest(id),active=typeof this.activeId==='function'?this.activeId():this.activeId;if(m.complete!==true||active===id)throw error(404,'Recording is not finalized');return path.join(this.root,id,file);}catch(e){if(e.statusCode)throw e;throw error(404,'Recording unavailable');}};
Library.prototype.bundle=async function(id){this.id(id);await this.check();await this.resolve(id,'manifest.json');var dir=path.join(this.root,id),out=[{name:'manifest.json',path:path.join(dir,'manifest.json')},{name:'capture.bvr',path:path.join(dir,'capture.bvr')}];try{await io.safePath(path.join(dir,'mapping.json'),'file');out.push({name:'mapping.json',path:path.join(dir,'mapping.json')});}catch(e){}for(var i=0;i<out.length;i++)await io.safePath(out[i].path,'file');return out;};
Library.prototype.lock=function(fn){var self=this;var next=this.serial.then(async function(){if(self.hornLocks)await self.hornLocks.reconcile();return fn();});this.serial=next.catch(function(){});return next;};
Library.prototype.acquire=function(id){var self=this;return this.lock(async function(){await self.resolve(id,'capture.bvr');self.readers[id]=(self.readers[id]||0)+1;var released=false;return function(){if(released)return;released=true;self.readers[id]--;if(!self.readers[id])delete self.readers[id];};});};
// Hold every member of an eligible drive so per-clip web mutations cannot
// change its lock eligibility while a chunk is being sent.
var recordingReaders=new WeakMap();
Library.prototype.acquireRecordings=function(ids){
 var self=this;
 return this.lock(async function(){
  var unique=Array.from(new Set(ids));
  for(var i=0;i<unique.length;i++)await self.resolve(unique[i],'capture.bvr');
  unique.forEach(function(id){self.readers[id]=(self.readers[id]||0)+1;});
  function release(){
   if(!recordingReaders.delete(release))return;
   unique.forEach(function(id){self.readers[id]--;if(!self.readers[id])delete self.readers[id];});
  }
  recordingReaders.set(release,{library:self,ids:unique});
  return release;
 });
};
var DELETE_FILES=['capture.bvr','manifest.json','manifest.json.new','mapping.json','mapping.json.new'];
async function removable(dir){await io.safePath(dir,'directory');var files=await io.readdir(dir);for(var i=0;i<files.length;i++){if(DELETE_FILES.indexOf(files[i])<0)throw error(409,'Recording contains a file outside deletion allowlist');await io.safePath(path.join(dir,files[i]),'file');}return files;}
async function cleanup(dir,guard){var files=await removable(dir);for(var i=0;i<files.length;i++){await guard.check();var file=path.join(dir,files[i]);await io.safePath(file,'file');await io.unlink(file);}await guard.check();await io.safePath(dir,'directory');await io.rmdir(dir);}
Library.cleanupTrash=async function(root,guard){
 await guard.check();await io.safePath(root,'directory');var trash=path.join(root,'.trash'),out={removed:0,errors:[]};try{await io.safePath(trash,'directory');}catch(e){if(e.code==='ENOENT')return out;throw e;}var names=await io.readdir(trash);
 for(var i=0;i<names.length;i++){if(!/^[a-f0-9-]{36}-[a-f0-9]{16}$/i.test(names[i])||!UUID.test(names[i].slice(0,36)))continue;try{await cleanup(path.join(trash,names[i]),guard);out.removed++;}catch(e){out.errors.push({name:names[i],error:e.message});}}
 await guard.check();await io.syncDir(trash);return out;
};
Library.prototype.remove=function(id,catalog,authorize){var self=this;return this.lock(async function(){self.id(id);await self.check();var active=typeof self.activeId==='function'?self.activeId():self.activeId;if(active===id||self.readers[id])throw error(409,'Recording is active or transferring');var m=await self.manifest(id);self.checkRetentionOrder(id,m,catalog);if(m.locked || (catalog && m.locked!=null && typeof m.locked!=='boolean'))throw error(403,'Recording is locked. Unlock it before deleting.');await self.resolve(id,'manifest.json');var scannedRoot=await self.assertNoDependencies(id,catalog);var dir=path.join(self.root,id);await removable(dir);self.mutating=true;try{var trash=path.join(self.root,'.trash');await io.ensureDir(trash);await self.check();var staged=path.join(trash,id+'-'+crypto.randomBytes(8).toString('hex'));if(scannedRoot&&!sameFile(scannedRoot,await io.safePath(self.root,'directory')))throw Error('Recording root changed before removal');assertUnreserved(self.root,id);if(self.hornLocks&&self.hornLocks.apply(m))throw error(409,'Horn protection changed. Try again shortly.');if(authorize)authorize();await io.rename(dir,staged);await io.syncDir(self.root);await cleanup(staged,self.guard);await io.syncDir(trash);return {deleted:id};}finally{self.mutating=false;self.invalidateSummary(id);}});};
Library.prototype.setLocked=function(id,locked,getPlayingReader,authorize){
 var self=this;
 return this.lock(async function(){
  self.id(id);await self.check();
  var m=await self.manifest(id);
  if(getPlayingReader)await self.check();
  var active=typeof self.activeId==='function'?self.activeId():self.activeId;
  // Revalidate the displayed clip after queued library work and manifest I/O.
  var lease=getPlayingReader&&recordingReaders.get(getPlayingReader());
  var ownsReader=lease&&lease.library===self&&lease.ids.includes(id);
  if(active===id||(self.readers[id]||0)>(ownsReader?1:0))throw error(409,'Recording is active or transferring');
  m.locked=Boolean(locked);
  try{
   await io.atomicJSON(path.join(self.root,id,'manifest.json'),m,undefined,authorize);
   await io.syncDir(path.join(self.root,id));
   return {id:id,locked:m.locked};
  }finally{self.invalidateSummary(id);}
 });
};
// Camera identity is supplementary metadata; originals remain byte-for-byte intact.
Library.prototype.setMapping=function(id,mapping,authorize){var self=this;return this.lock(async function(){
 self.id(id);
 if(!mapping||mapping.schemaVersion!==1||mapping.confirmed!==true||
   ['frontRear','leftRight'].indexOf(mapping.phase0)<0||['frontRear','leftRight'].indexOf(mapping.phase1)<0||
   mapping.phase0===mapping.phase1||typeof mapping.flipHalves!=='boolean')throw error(400,'Invalid confirmed camera mapping');
 var changes;
 if(mapping.changes!==undefined){
  if(!Array.isArray(mapping.changes)||mapping.changes.length>32)throw error(400,'Invalid camera mapping changes');
  var previous=-1;
  changes=mapping.changes.map(function(change){
   if(!change||!Number.isSafeInteger(change.atUs)||change.atUs<=previous||
     ['frontRear','leftRight'].indexOf(change.phase0)<0||typeof change.flipHalves!=='boolean'){
    throw error(400,'Invalid camera mapping change');
   }
   previous=change.atUs;
   return {atUs:change.atUs,phase0:change.phase0,flipHalves:change.flipHalves};
  });
 }
 await self.check();await self.manifest(id);
 var active=typeof self.activeId==='function'?self.activeId():self.activeId;
 if(active===id||self.readers[id])throw error(409,'Recording is active or transferring');
 var file=path.join(self.root,id,'mapping.json');
 try{await io.safePath(file,'file');}catch(e){if(e.code!=='ENOENT')throw e;}
 var value={schemaVersion:1,confirmed:true,phase0:mapping.phase0,phase1:mapping.phase1,flipHalves:mapping.flipHalves};
 if(changes&&changes.length)value.changes=changes;
 await io.atomicJSON(file,value,undefined,authorize);await io.syncDir(path.dirname(file));return value;
});};
// Counts and suggested retention order. All destructive checks still read fresh manifests.
Library.prototype.summary=async function(){
 if(this.catalogCounts)return this.catalogCounts;
 await this.check();
 while(!this.catalogCounts){
  var revision=this.summaryRevision, full=!this.catalog;
  var entries=full?new Map():new Map(this.catalog);
  var ids=full?(await io.readdir(this.root)).filter(function(n){return UUID.test(n);}):Array.from(this.dirtyIds);
  if(full)this.catalogScans++;
  for(var i=0;i<ids.length;i++){
   var id=ids[i];
   try{
    var m=await this.manifest(id);
    var entry={stamp:retentionTime(m),locked:m.locked==null || typeof m.locked==='boolean' ? !!m.locked : null};
    if(entries.size<browserCatalogLimit || (entries.get(id) && entries.get(id).browser!==undefined))entry.browser=browserClip(m);
    entries.set(id,entry);
   }catch(e){
    // A missing directory means deletion. An unreadable manifest still counts
    // as a recording whose protection state is unknown.
    try{await io.lstat(path.join(this.root,id));entries.set(id,null);}
    catch(st){if(st.code==='ENOENT')entries.delete(id);else throw st;}
   }
  }
  await this.check();
  if(revision!==this.summaryRevision)continue;
  var locked=0,unknown=false;
  entries.forEach(function(value){if(!value || value.locked===null)unknown=true;else if(value.locked)locked++;});
  this.catalog=entries;this.dirtyIds.clear();
  this.catalogCounts={recordingCount:entries.size,lockedRecordingCount:unknown?null:locked};
 }
 return this.catalogCounts;
};
Library.prototype.count=async function(){return (await this.summary()).recordingCount;};
Library.prototype.removeAll=function(){var self=this;return this.lock(async function(){
 await self.check();var active=typeof self.activeId==='function'?self.activeId():self.activeId;
 if(active||Object.keys(self.readers).some(function(id){return self.readers[id]>0;}))throw error(409,'Recording is active or transferring');
 var names=(await io.readdir(self.root)).filter(function(n){return UUID.test(n)||n.endsWith('.partial')&&UUID.test(n.slice(0,-8));});
 for(var i=0;i<names.length;i++){assertUnreserved(self.root,names[i].slice(0,36));await removable(path.join(self.root,names[i]));}
 var lockedIds=new Set(), manifests=new Map();
 for(var k=0;k<names.length;k++){
  var n=names[k], pid=n.slice(0,36), isPartial=n.endsWith('.partial');
  try{
   var mf=await readManifest(self.root,pid,isPartial);
   if(mf.locked!=null&&typeof mf.locked!=='boolean'||typeof mf.requiresPrevious!=='boolean'||mf.requiresPrevious&&mf.previousId!=null&&!UUID.test(mf.previousId))throw Error('Invalid lock/dependency metadata');
   if(self.hornLocks)self.hornLocks.apply(mf);
   manifests.set(pid,mf);
   if(mf.locked)lockedIds.add(pid);
  }catch(e){throw error(409,'Recording lock/dependency metadata cannot be checked safely. Nothing deleted.');}
 }
 var protectedIds=new Set(lockedIds);
 var added=true;
 while(added){
  added=false;
  manifests.forEach(function(mf,mid){
   if(protectedIds.has(mid)&&mf.requiresPrevious&&mf.previousId&&!protectedIds.has(mf.previousId)){
    protectedIds.add(mf.previousId);
    added=true;
   }
  });
 }
 var toDelete=names.filter(function(n){return !protectedIds.has(n.slice(0,36));});
 var retained={locked:lockedIds.size,retainedDependencies:protectedIds.size-lockedIds.size};
 if(!toDelete.length)return Object.assign({deleted:0},retained);
 self.mutating=true;
 try{var trash=path.join(self.root,'.trash');await io.ensureDir(trash);
  for(var j=0;j<toDelete.length;j++){await self.check();assertUnreserved(self.root,toDelete[j].slice(0,36));var staged=path.join(trash,toDelete[j].slice(0,36)+'-'+crypto.randomBytes(8).toString('hex'));if(self.hornLocks&&self.hornLocks.pending)throw error(409,'Horn protection changed. Try again shortly.');await io.rename(path.join(self.root,toDelete[j]),staged);await io.syncDir(self.root);await cleanup(staged,self.guard);}
  await io.syncDir(trash);await io.syncDir(self.root);return Object.assign({deleted:toDelete.length},retained);
 }finally{self.mutating=false;self.invalidateSummary();}
});};
module.exports={Library:Library,UUID:UUID,reservePredecessor:reservePredecessor};
