'use strict';
// Poll RAM controls independently of storage scans and HTTP startup. The lease
// still expires after three seconds without a fresh visible Connect Phone beat.
function Lease(o){this.read=o.read;this.now=o.nowMs||function(){var t=process.hrtime();return t[0]*1000+t[1]/1e6;};this.onRevoke=o.onRevoke||function(){};this.value=null;this.busy=null;this.timer=null;this.closed=false;this.error=null;}
Lease.prototype.get=function(){var v=this.value,now=this.now();if(this.closed||!v||!v.visible||!v.visit||!Number.isFinite(v.atMs)||v.atMs>now||now-v.atMs>=3000)return null;
 var result={visit:v.visit,atMs:v.atMs};if(v.continuous){result.continuous=true;result.screenVisit=v.screenVisit;result.background=!v.screenVisit;result.localWifi=v.localWifi===true;}return result;};
Lease.prototype.replace=function(v){var old=this.value;this.value=v;if(old&&(!v||old.visit!==v.visit)){try{var p=this.onRevoke();if(p&&p.catch)p.catch(function(){});}catch(ignore){}}};
Lease.prototype.poll=function(){if(this.closed)return Promise.resolve();if(this.busy)return this.busy;var self=this;this.busy=Promise.resolve().then(function(){return self.read();}).then(function(v){if(self.closed)return;self.error=null;var now=self.now(),good=v&&v.visible===true&&typeof v.visit==='string'&&v.visit&&v.visit.length<=128&&Number.isFinite(v.atMs)&&v.atMs<=now&&now-v.atMs<3000;self.replace(good?v:null);},function(e){if(self.closed)return;self.error=String(e.message||e);self.replace(null);}).then(function(){self.busy=null;});return this.busy;};
Lease.prototype.start=function(){if(this.closed)return Promise.resolve();var self=this;if(!this.timer){this.timer=setInterval(function(){self.poll();},250);if(this.timer.unref)this.timer.unref();}return this.poll();};
Lease.prototype.stop=function(){this.closed=true;clearInterval(this.timer);this.timer=null;this.value=null;return this.busy||Promise.resolve();};
// The UI's QR visit has a shorter lifetime than a saved phone's connection.
function ContinuousAccess(){this.visit=null;this.screen='';this.localWifi=false;this.retained=false;}
ContinuousAccess.prototype.select=function(raw,now,enabled,saved,untrusted,enrolled,localOptIn){
 var fresh=raw && raw.visible && raw.visit && Number.isFinite(raw.atMs) && raw.atMs<=now && now-raw.atMs<3000;
 var screen=fresh?raw.visit:'';
 if(!enabled || (!screen && enrolled===false && !saved)){this.visit=screen||null;this.screen=screen;this.localWifi=false;this.retained=false;return raw;}
 if(!this.visit || (screen!==this.screen && !saved) || (!screen && (this.retained || untrusted) && !saved))
  this.visit=screen||require('crypto').randomBytes(16).toString('hex');
 if(screen)this.localWifi=raw.localWifi===true;
 else if(localOptIn!==undefined)this.localWifi=localOptIn===true;
 else if(!saved)this.localWifi=false;
 this.screen=screen;this.retained=saved;
 return {visible:true,visit:this.visit,atMs:now,continuous:true,screenVisit:screen,localWifi:this.localWifi};
};
module.exports={Lease:Lease,ContinuousAccess:ContinuousAccess};
