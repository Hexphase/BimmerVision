'use strict';
var fs=require('fs'),path=require('path'),crypto=require('crypto'),util=require('util');
var QRDisplay=require('./qr-display').QRDisplay;
var Controls=require('./remote-backup-ui').RemoteBackupUI.prototype;
var readDir=util.promisify(fs.readdir),stat=util.promisify(fs.lstat),real=util.promisify(fs.realpath);
var open=util.promisify(fs.open),read=util.promisify(fs.read),close=util.promisify(fs.close);
var video=require('./embedded-playback');
var PAGE=10, uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
function focused(e){return !!e&&[true,1,'1','true'].includes(e.value)}
function now(){var t=process.hrtime();return t[0]*1000000+Math.floor(t[1]/1000)}
function date(m,zone,liveOffset){
 const system=Date.parse(m.startedAt),clock=m.clock||{},anchors=clock.displayAnchors;
 let wall;
 if(Array.isArray(anchors)&&Number.isFinite(m.startMonotonicUs)){
   const a=anchors.find(v=>v&&Number.isSafeInteger(v.wallMs)&&Number.isSafeInteger(v.sampleUs));
   if(a)wall=a.wallMs+(m.startMonotonicUs-a.sampleUs)/1000;
 }
 if(!Number.isFinite(wall)){
   const stored=clock.utcOffsetMinutes;
   const offset=Number.isFinite(stored)&&stored!==0?stored:liveOffset;
   if(!zone&&!Number.isFinite(offset))return 'Dashboard time unavailable';
   wall=system+(zone?0:offset*60000);
 }else zone='UTC';
 if(!Number.isFinite(wall))return 'Recording date unavailable';
 return new Date(wall).toLocaleString('en-US',{timeZone:zone||'UTC',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
}
function time(s){s=Math.floor(Math.max(0,s));return Math.floor(s/60)+':'+('0'+s%60).slice(-2)}
async function list(root,active){
 if(await real(root)!==root)throw Error('USB folder unavailable');
 var clips=[];
 for(const id of await readDir(root)){
   if(!active())return [];
   if(!uuid.test(id))continue;
   var dir=path.join(root,id),fd;
   try{
     if(!(await stat(dir)).isDirectory())continue;
     fd=await open(path.join(dir,'manifest.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
     var size=fs.fstatSync(fd).size;if(!size||size>1048576)continue;
     var body=Buffer.alloc(size),count=await read(fd,body,0,size,0);
     if(count.bytesRead!==size)continue;
     var m=JSON.parse(body.toString());
     if(m.id===id&&m.complete===true&&m.format==='bvr1'&&m.durationSeconds>0)
       clips.push({id:id,locked:m.locked===true,startedAt:m.startedAt,startMonotonicUs:m.startMonotonicUs,clock:m.clock,duration:m.durationSeconds});
   }catch(e){}finally{if(fd!==undefined){await close(fd);fd=undefined}}
 }
 return clips.sort((a,b)=>String(b.startedAt).localeCompare(String(a.startedAt))||a.id.localeCompare(b.id));
}
class ParkedRecordings{
 constructor(owner){
   this.owner=owner;this.cache={};this.text=Controls.text;this.rows=Controls.rows;this.property=Controls.property;
   this.previewDisplay=new QRDisplay({verified:true,report:()=>{},file:""});
   this.display=new QRDisplay({verified:true,report:()=>{},file:''});this.active=false;
   this.previewDisplay.onOutside=()=>{
     if(this.preview){this.preview.hidden=true;this.preview.down=null;}
   };
   this.previewDisplay.onTouch=(phase,x,y)=>{
     const entry=this.preview,box=this.previewDisplay.frameOverride;
     if(!entry||!entry.frame||entry.hidden||!box)return;
     const inside=x>=0&&x<box.w&&y>=0&&y<box.h;
     if(phase===1){entry.down=inside?{x,y}:null;return;}
     const down=entry.down;
     if(!down)return;
     if(!inside||Math.abs(x-down.x)>24||Math.abs(y-down.y)>24){entry.down=null;return;}
     if(phase!==3)return;
     entry.down=null;
     const desk=this.owner.desk(),st=desk.parkedPlayback||{};
     if(this.validPreview(entry,st,desk)&&st.file===entry.file)
       Promise.resolve(this.openClip(entry.clip)).catch(this.owner.report);
   };
   this.display.onDial=(seq,knob,press)=>{
     if(!this.active||!this.clip||!this.owner.visible||this.owner.nativePage!=='PARKED_VIDEO')return;
     const last=this.dial;
     this.dial={seq:seq,knob:knob,press:press};
     if(last&&last.knob!==65535&&knob!==65535){
       const delta=((knob-last.knob+98304)%65536)-32768;
       if(delta&&Math.abs(delta)<=16){
         const st=this.owner.desk().parkedPlayback||{};
         const at=Number.isFinite(this.dialTarget)?this.dialTarget:st.key===this.key?st.position:this.seek;
         this.dialTarget=this.clamp((at||0)+delta*5);
         this.drawControls(this.dialTarget,true);
         clearTimeout(this.dialTimer);
         this.dialTimer=setTimeout(()=>{const target=this.dialTarget;this.dialTarget=null;
           if(this.active&&this.clip&&this.owner.visible&&this.owner.nativePage==='PARKED_VIDEO')this.play(target,this.paused);
         },180);
       }
     }
     if(press===1&&(!last||last.press!==1))this.toggle();
   };
   this.display.onTouch=(phase,x,y)=>{
     if(phase!==3||!this.active||!this.clip||!this.owner.visible||this.owner.nativePage!=='PARKED_VIDEO')return;
     const box=this.display.embed;
     if(!box||x<0||x>box.w||y<0||y>box.h)return;
     if(y<box.h-96){
       if((this.owner.desk().parkedPlayback||{}).quad!==true)return;
       const tile=require('./embedded-playback').tileAt(box,x,y);
       if(this.tile!==null)this.tile=null;
       else if(tile!==null)this.tile=tile;
       this.owner.render().catch(this.owner.report);return;
     }
     const bar=video.transport(box.w);
     if(x>=bar.lock-8&&x<=bar.lock+84){
       if(!this.clip.locked)this.chooseAction(this.clip,'PROTECT').catch(this.owner.report);
       return;
     }
     clearTimeout(this.dialTimer);
     this.dialTarget=null;
     if(x<135){
       this.toggle()
     }else if(x>=bar.start-15&&x<=bar.end+15&&bar.end>bar.start)this.play(this.clamp((x-bar.start)/(bar.end-bar.start)*this.clip.duration),this.paused);
     this.owner.render().catch(this.owner.report);
   };
 }
 visibleClips(){return this.lockedOnly?this.clips.filter(c=>c.locked):this.clips}
 selectFolder(locked){
   if(this.clip||this.pending||this.confirming)return;
   this.clearPreview();this.highlight=null;this.note='';
   if(locked)this.allPage=this.page;
   this.lockedOnly=locked;this.page=locked?0:Math.min(this.allPage||0,Math.max(0,Math.ceil(this.clips.length/PAGE)-1));
   this.beat();return this.owner.render();
 }
 clearPreview(){
   clearTimeout(this.focusTimer);this.focusTimer=null;
   if(this.preview)clearTimeout(this.preview.poll);
   this.preview=null;
   if(this.previewDisplay.sock||this.previewDisplay.loading)this.previewDisplay.hideHead();
 }
 focusClip(clip){
   if(this.highlight===clip&&(this.preview||this.focusTimer))return;
   this.clearPreview();this.highlight=clip;this.previewFailed=null;
   const state=this.owner.desk().parkedPlayback||{};
   if(!clip||this.clip||this.confirming||!(state.ready||state.preview)||!this.owner.component("PLAY_DETAIL"))return;
   this.focusTimer=setTimeout(()=>{
     this.focusTimer=null;
     if(!this.active||this.highlight!==clip||this.clip||this.confirming||this.pending||
       !this.owner.visible||this.owner.nativePage!=="PARKED_RECORDINGS")return;
     const entry=this.preview={clip,key:crypto.randomBytes(12).toString("hex")};
     this.beat();
     // Check just the small local status file during startup. No extra USB reads.
     const poll=()=>{
       if(entry!==this.preview||entry.shown||!this.active||!this.owner.visible)return;
       const desk=this.owner.desk();
       this.showPreview(desk.parkedPlayback||{},desk).catch(this.owner.report);
       if(!entry.shown&&++tries<20)entry.poll=setTimeout(poll,75);
     };
     let tries=0;
     entry.poll=setTimeout(poll,75);
   },100);
 }
 validPreview(entry,st,desk){
   const age=now()-desk.heartbeatMonotonicUs;
   return this.preview===entry&&this.active&&this.owner.visible&&this.owner.nativePage==="PARKED_RECORDINGS"&&
     !this.clip&&!this.pending&&!this.confirming&&this.highlight===entry.clip&&
     st.preview===true&&st.key===entry.key&&!st.message&&age>=0&&age<1800000&&
     desk.drive&&desk.recordingEnabled===false&&desk.volumeToken===this.volume;
 }
 async showPreview(st,desk){
   const entry=this.preview, display=this.previewDisplay;
   if(!entry||entry.shown||!this.validPreview(entry,st,desk)||!st.file||
     !/^\/dev\/shm\/mgu-video-bv-[0-9a-f]{24}\.frame$/.test(st.file))return;
   entry.shown=true;
   clearTimeout(entry.poll);
   try{
     await display.connect();
     const latest=this.owner.desk(),live=latest.parkedPlayback||{};
     if(!this.validPreview(entry,live,latest)||live.file!==st.file){entry.shown=false;return;}
     if((display.caps&272)!==272)return;
     entry.file=st.file;
     entry.frame=video.preview(display,st.file);
   }catch(e){if(this.preview===entry)this.clearPreview()}
 }
 openClip(clip){
   if(!this.active||!this.owner.visible||this.owner.nativePage!=="PARKED_RECORDINGS"||
      this.clip||this.confirming||this.pending||!clip||!this.visibleClips().includes(clip))return;
   const desk=this.owner.desk();
   if((desk.parkedPlayback||{}).ready||desk.recordingsAvailable){
     this.clearPreview();this.note="";this.highlight=clip;this.clip=clip;this.play(0);
   }
   return this.owner.render();
 }
 bind(){
   const o=this.owner;
   const on=(name,event,cb)=>o.listen(o.component(name),event,e=>{
     if(this.active&&o.visible&&o.nativePage==='PARKED_RECORDINGS')Promise.resolve(cb(e)).catch(o.report);
   });
   for(let row=0;row<PAGE;row++)on('PLAY_CLIP_'+row,'focus',e=>{
     if(focused(e)&&!this.confirming){
       this.focusClip(this.visibleClips()[this.page*PAGE+row]||null);
       return o.render();
     }
   });
   for(const name of ['PLAY_OLDER','PLAY_NEWER','PLAY_BACK','PLAY_LOCKED'])on(name,'focus',e=>{
     if(focused(e)){this.clearPreview();this.highlight=null;return o.render()}
   });
   for(const prefix of ['LIST','VIDEO'])for(const action of ['LOCK','DELETE']){
     o.listen(o.component(prefix+'_'+action),'action',()=>{
       if(!this.active||!o.visible||this.pending||this.confirming)return;
       if(o.nativePage!==(prefix==='VIDEO'?'PARKED_VIDEO':'PARKED_RECORDINGS'))return;
       const target=prefix==='VIDEO'?this.clip:this.clip||this.highlight;
       if(target)this.chooseAction(target,action).catch(o.report);
     });
   }
   on('CLIP_CANCEL','action',()=>{this.confirming=null;return o.render()});
   on('CLIP_CONFIRM','action',()=>{
     const target=this.confirming;
     if(target&&!this.pending){this.confirming=null;this.submit(target,'deleteClip');}
     return o.render();
   });
   on('PLAY_LOCKED','action',()=>this.selectFolder(!this.lockedOnly));
   for(let row=0;row<PAGE;row++)on('PLAY_CLIP_'+row,'action',()=>
     this.openClip(this.visibleClips()[this.page*PAGE+row]));
   on('PLAY_OLDER','action',()=>{this.clearPreview();this.highlight=null;if((this.page+1)*PAGE<this.visibleClips().length)this.page++;return o.render()});
   on('PLAY_NEWER','action',()=>{this.clearPreview();this.highlight=null;this.page=Math.max(0,this.page-1);return o.render()});
   on('PLAY_TOGGLE','action',()=>{if(!this.clip)return;const st=o.desk().parkedPlayback||{};
     if(st.ended||st.message)this.play(0);else{this.paused=!this.paused;this.beat()}return o.render()});
   on('PLAY_SEEK','changed',step=>{if(this.clip&&Number.isInteger(step)&&step>=0&&step<=100&&this.step!==step){
     this.play(Math.min(this.clip.duration-.1,step*this.clip.duration/100));return o.render()}});
   on('PLAY_BACK','action',()=>{if(!this.clip)return this.lockedOnly?this.selectFolder(false):o.back();this.resetClip();this.beat();return o.render()});
   on('PARKED_RECORDINGS','visible',e=>{if(e&&!e.visible){this.leave();o.visible=false;o.nativePage=null;o.page='home';o.cache={}}});
 }
 displayedClip(desk){
   const st=desk.parkedPlayback||{},age=now()-desk.heartbeatMonotonicUs;
   return !!(this.clip&&desk.drive&&age>=0&&age<1800000&&desk.recordingsAvailable===true&&desk.recordingEnabled===false&&
     this.volume===desk.volumeToken&&st.key===this.key&&st.file&&st.file===(this.fallback?this.shown:this.display.boundFile));
 }
 async chooseAction(target,action){
   const o=this.owner;
   const desk=o.desk();
   if(!this.active||this.pending||this.confirming||!this.clips.includes(target)||desk.volumeToken!==this.volume)return;
   if(action!=='DELETE'&&target===this.clip&&(o.nativePage==='PARKED_VIDEO'||this.fallback)){
     if(!this.displayedClip(desk))return;
     this.submit(target,'lockClip',this.key);
     await o.render();return;
   }
   if(action==='DELETE'&&target.locked)return;
   this.clearPreview();
   if(action==='DELETE')this.confirming=target;
   this.highlight=target;this.note='';
   if(this.clip){
     this.resetClip();this.beat();
     if(o.nativePage==='PARKED_VIDEO')await o.openNativePage('recordings','PARKED_RECORDINGS');
   }
   if(action==='LOCK')this.submit(target,'lockClip');
   await o.render();
 }
 submit(target,action,playbackKey){
   if(this.pending||!this.active||this.owner.desk().volumeToken!==this.volume)return;
   const command={id:crypto.randomBytes(16).toString('hex'),volumeToken:this.volume,clipId:target.id,action:action,locked:!target.locked};
   if(playbackKey)command.playbackKey=playbackKey;
   this.pending=command;this.note=action==='deleteClip'?'Deleting recording…':'Updating recording…';
   this.owner.update({driveCommand:command});
 }
 finishAction(result){
   const cmd=this.pending;
   if(!cmd||!result||result.id!==cmd.id)return;
   this.pending=null;
   if(this.volume!==cmd.volumeToken||this.owner.desk().volumeToken!==cmd.volumeToken)return;
   if(!result.ok){this.note=result.message||'Recording could not be updated.';return}
   if(cmd.action==='deleteClip'){
     this.clips=this.clips.filter(c=>c.id!==cmd.clipId);
     this.page=Math.min(this.page,Math.max(0,Math.ceil(this.clips.length/PAGE)-1));
     this.highlight=null;this.note='Recording deleted.';
   }else{
     const clip=this.clips.find(c=>c.id===cmd.clipId);
     if(clip)clip.locked=cmd.locked;
     if(this.lockedOnly&&!cmd.locked){
       this.highlight=null;
       this.page=Math.min(this.page,Math.max(0,Math.ceil(this.visibleClips().length/PAGE)-1));
     }
     this.note=cmd.locked?'Recording locked.':'Recording unlocked.';
   }
 }
 resetClip(){this.clearPreview();clearTimeout(this.dialTimer);this.dialTarget=null;this.dial=null;this.fallback=false;this.tile=null;this.clip=null;this.key=null;this.paused=false;this.step=null;this.hide()}
 hide(){if(this.display.sock||this.display.loading)this.display.hideHead();this.display.boundFile=null;this.shown=null}
 leave(){if(!this.active)return;this.active=false;this.resetClip();this.owner.update({playback:null})}
 async enter(){
   this.leave();const o=this.owner,desk=o.desk();this.volume=desk.volumeToken;this.pending=null;this.confirming=null;this.highlight=null;this.clips=[];this.lockedOnly=false;this.page=0;this.cache={};this.resetClip();
   await o.openNativePage('recordings','PARKED_RECORDINGS');this.active=true;this.loading=true;this.note='';
   this.beat();await o.render();const token=this.volume;
   try{if(desk.drive&&desk.drive.mount)this.clips=await list(path.join(desk.drive.mount,'BimmerVision'),()=>this.active&&this.volume===token)}
   catch(e){this.note='USB recordings unavailable.'}finally{this.loading=false}
   if(this.active)await o.render();
 }
 lockState(){
   if(this.pending&&this.pending.clipId===this.clip.id&&this.pending.action==='lockClip')return 'pending';
   return this.clip.locked?'locked':'open';
 }
 drawControls(position,seekFocus){
   video.redraw(this.display,position/this.clip.duration,this.paused,false,this.tile,seekFocus,this.lockState());
 }
 clamp(position){return Math.max(0,Math.min(this.clip.duration-.1,position))}
 toggle(){const st=this.owner.desk().parkedPlayback||{};
   if(st.ended&&st.key===this.key&&!Number.isFinite(this.dialTarget))this.play(0);
   else{this.paused=!this.paused;this.beat()}
   const seeking=Number.isFinite(this.dialTarget);
   this.drawControls(seeking?this.dialTarget:st.key===this.key?st.position||0:this.seek,seeking);
 }
 play(position,paused){this.seek=Math.max(0,position);this.paused=!!paused;this.key=crypto.randomBytes(12).toString('hex');this.beat()}
 beat(){
   if(!this.active)return;
   const desk=this.owner.desk(),age=now()-desk.heartbeatMonotonicUs,st=desk.parkedPlayback||{};
   if(this.volume!==desk.volumeToken||!desk.drive){this.resetClip();this.confirming=null;this.pending=null;this.highlight=null;this.clips=[];this.note='USB drive disconnected.'}
   if(this.clip&&(st.message||!(age>=0&&age<1800000)||desk.recordingEnabled!==false)){this.hide()}
   if(this.preview&&st.message)this.previewFailed=this.preview.clip;
   if(this.preview&&(desk.recordingEnabled!==false||!(age>=0&&age<1800000)||st.message))this.clearPreview();
   const entry=this.preview;
   // The layer renderer hides an idle client after 3 s. Repeat the same
   // draw command on the existing heartbeat without restarting the decoder.
   if(entry&&entry.frame&&this.validPreview(entry,st,desk)&&st.file===entry.file){
     const display=this.previewDisplay;
     if(!display.sock||display.sock.destroyed){entry.frame=null;entry.shown=false;entry.down=null;}
     else{
       if(entry.hidden){entry.hidden=false;display.send(3,Buffer.from([1,0,0,0]));}
       display.send(7,entry.frame);
     }
   }
   this.owner.update({playback:{volume:this.volume,id:entry?entry.clip.id:this.clip&&this.clip.id,
     key:entry?entry.key:this.key,preview:!!entry,seek:entry?0:this.seek||0,paused:entry?false:this.paused,beat:now()}});
 }
 async render(){
   const desk=this.owner.desk(),st=desk.parkedPlayback||{},clip=this.clip;
   this.finishAction(desk.clipResult);
   const clips=this.visibleClips();
   const videoPage=this.owner.nativePage==='PARKED_VIDEO';
   const target=videoPage?clip:clip||this.highlight;
   const actionable=!!target&&!this.pending&&!this.confirming&&desk.recordingsAvailable===true&&this.volume===desk.volumeToken;
   const prefix=videoPage?'VIDEO':'LIST';
   const playing=clip&&(videoPage||this.fallback);
   await this.text(prefix+'_LOCK',target&&target.locked?'Unlock recording':'Lock recording');
   await this.property(prefix+'_LOCK','Enabled',actionable&&(!playing||this.displayedClip(desk)));
   await this.property(prefix+'_DELETE','Enabled',actionable&&!target.locked);
   await this.property('CLIP_CANCEL','Visible',!!this.confirming);
   await this.property('CLIP_CONFIRM','Visible',!!this.confirming);
   const names=['PLAY_OLDER','PLAY_NEWER','PLAY_TOGGLE','PLAY_SEEK','PLAY_STATUS','PLAY_BACK'];
   const message=this.confirming?("Delete "+date(this.confirming,this.owner.displayTimeZone,desk.dashboardOffsetMinutes)+" ("+time(this.confirming.duration)+")?"):this.note||(!desk.drive?'Connect a USB drive.':this.loading?'Loading recordings…':!clip?
     !clips.length?(this.lockedOnly?'No locked recordings.':'No recordings on this drive.'):!st.ready&&!desk.recordingsAvailable?'Stop the car and pause recording to play.':'':st.message||'');
   const browsing=!this.confirming&&(!clip||(!this.fallback&&this.owner.nativePage==='PARKED_RECORDINGS'));
   await this.property('PLAY_LOCKED','Visible',browsing&&!this.loading);
   await this.text('PLAY_LOCKED',this.lockedOnly?'All recordings':'Locked recordings ('+this.clips.filter(c=>c.locked).length+')');
   const vis=[browsing&&(this.page+1)*PAGE<clips.length,browsing&&this.page>0,!!clip&&this.fallback,!!clip&&this.fallback,!!message,!this.confirming];
   for(let i=0;i<names.length;i++)await this.property(names[i],'Visible',vis[i]);
   await this.text('PLAY_TITLE',clip&&this.fallback?date(clip,this.owner.displayTimeZone,desk.dashboardOffsetMinutes):this.lockedOnly?'Locked recordings':'Recordings');
   await this.text('PLAY_STATUS',message);await this.text('PLAY_BACK',clip&&this.fallback?'Recordings':'Back');
   for(let row=0;row<PAGE;row++){
     const item=browsing&&clips[this.page*PAGE+row],name='PLAY_CLIP_'+row;
     if(item)await this.text(name,date(item,this.owner.displayTimeZone,desk.dashboardOffsetMinutes)+'   ·   '+time(item.duration)+(item.locked?'   ·   Locked':''));
     await this.property(name,'Visible',!!item);
   }
   if(!clip){
     if(this.preview&&st.message){this.previewFailed=target;this.clearPreview();}
     if(this.preview&&this.preview.shown&&this.preview.key!==st.key)this.clearPreview();
     if(browsing&&target&&target!==this.previewFailed&&!this.preview&&!this.focusTimer&&st.ready&&!this.pending)this.focusClip(target);
     await this.text("PLAY_DETAIL",target?(target.locked?"Locked   ·   ":"")+time(target.duration)+"   ·   Tap or select to play":"",0,"Description");
     if(browsing&&target)await this.showPreview(st,desk);
     await this.text('PLAY_NEWER','Newer recordings');await this.text('PLAY_OLDER','Older recordings');return}
   const preview=Number.isFinite(this.dialTarget);
   const pos=preview?this.dialTarget:st.key===this.key?st.position||0:this.seek;
   await this.text('PLAY_TOGGLE',st.ended?'Replay':st.message?'Retry':this.paused?'Play':'Pause');
   const slider=this.owner.component('PLAY_SEEK'),step=Math.min(100,Math.round(pos*100/clip.duration));
   if(slider&&this.step!==step){this.step=step;await slider.setStepValue(step)}
   const elapsed=time(pos)+' / '+time(clip.duration);
   if(slider&&elapsed!==this.elapsed){this.elapsed=elapsed;await slider.setValue(0,'TextDescription',elapsed,'Text')}
   if(st.message||!desk.drive){
     this.resetClip();this.beat();if(videoPage)await this.owner.openNativePage('recordings','PARKED_RECORDINGS');this.note=st.message||message;return;
   }
   if(this.owner.nativePage==='PARKED_VIDEO'&&this.display.boundFile&&(st.key!==this.key||!st.file)){
     await this.text('VIDEO_TITLE','Seeking   '+elapsed);
     if(this.clip===clip&&this.owner.nativePage==='PARKED_VIDEO')this.drawControls(pos,true);
     return;
   }
   if(!this.active||!this.clip||st.key!==this.key||!st.file||!/^\/dev\/shm\/mgu-video-bv-[0-9a-f]{24}\.frame$/.test(st.file))return;
   const epoch=this.key,age=now()-desk.heartbeatMonotonicUs;
   if(!(age>=0&&age<1800000)||desk.recordingEnabled!==false)return;
   try{
     await this.display.connect();
     if(!this.active||this.key!==epoch||!this.owner.visible)return;
     if(this.display.offerEmbed){
       if(this.owner.nativePage==='PARKED_RECORDINGS'){
         await this.owner.openNativePage('recordings','PARKED_VIDEO');
         if(!this.active||this.key!==epoch)return;
       }
       if(this.owner.nativePage!=='PARKED_VIDEO')return;
       if(!st.quad)this.tile=null;
       const hint=st.quad?(this.tile===null?'Tap a camera':'Tap for all cameras'):'';
       await this.text('VIDEO_TITLE',(this.note||date(clip,this.owner.displayTimeZone,desk.dashboardOffsetMinutes))+'   '+elapsed+(hint?'   ·   '+hint:''));
       if(this.key!==epoch||this.owner.nativePage!=='PARKED_VIDEO'||!this.owner.visible)return;
       video.present(this.display,st.file,pos/clip.duration,this.paused,st.ended,this.tile,preview,this.lockState());
       return;
     }
     if((this.display.caps&272)!==272)throw Error('Renderer needs NV12 video support');
     this.fallback=true;const b=this.display.box,w=Math.floor(Math.min(b.w*.48,b.h*4/3)/2)*2,h=Math.floor(w*.75/2)*2;
     this.display.frameOverride={x:b.x+b.w-w-12,y:b.y+Math.floor((b.h-h)/2),w:w,h:h};
     this.display.file=st.file;this.display.layout();this.shown=st.file;
   }catch(e){this.resetClip();this.note='Video renderer unavailable.';this.beat()}
 }
}
module.exports={ParkedRecordings,date,list};
