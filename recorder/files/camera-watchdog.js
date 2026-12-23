'use strict';
const {fresh:recent,validSpeed}=require('./recording-sleep');

// G42 PDC/Top View maxima, https://bimmercode.app/vehicles/g42/
// These limits prompt a recheck. Only the camera controller may change views.
const SPEED_KMH=50, DISTANCE_M=250;
const knownParking=hex=>['010000','010001','010100','020500'].includes(hex);

// The reader owns no video sockets. All times use the recorder monotonic clock.
class Watchdog {
  constructor(){
    this.polls=0;this.notifications=0;this.requests=0;this.parkingChecks=0;this.events=[]; this.seq=0; this.restarts=0; this.failures=0;
    this.resetDrive();
    this.source=null; this.mode='inactive'; this.since=0;
  }
  resetDrive(){
    this.distance=0; this.previous=null; this.limit=null; this.episode=null; this.action=null;
  }
  takeAction(){const action=this.action;this.action=null;return action;}
  checkDrive(now,hex,kmh,selector){
    // Preserve the one-recovery latch across a camera-state episode.
    // A new parking perspective or leaving Drive begins a new episode.
    const valid=selector&&selector.valid===true&&recent(selector.atUs,now);
    if(!knownParking(hex)||(valid&&selector.value!=='D')){
      this.resetDrive();
      return false;
    }
    if(this.episode!==hex)this.resetDrive();
    this.episode=hex;
    if(!valid||kmh==null){
      this.previous=null; this.distance=0;
      return false;
    }
    const prev=this.previous;
    if(prev&&now>=prev.now&&now-prev.now<=2000000){
      this.distance+=(prev.kmh+kmh)*(now-prev.now)/7200000;
    }else this.distance=0;
    this.previous={now,kmh};
    if(this.limit||now<(this.nextRefresh||0))return false;
    if(kmh>SPEED_KMH)this.limit='speed';
    else if(this.distance>DISTANCE_M)this.limit='distance';
    else return false;
    this.event(now,'limit-'+this.limit,hex);
    this.parkingChecks++;
    this.nextRefresh=now+30000000;
    this.refreshPending=true;this.refreshAt=now;
    this.action={type:'parking-recheck'};
    return true;
  }
  observe(source){
    this.source=source;
    if(source==='poll')this.polls++;else this.notifications++;
  }
  event(atUs,kind,hex){
    this.events.push({seq:++this.seq,atUs,kind,hex:hex||null});
    if(this.events.length>16)this.events.shift();
  }
  change(now,mode,hex){
    if(this.mode!==mode){
      this.mode=mode; this.since=now; this.event(now,mode,hex);
    }
  }
  start(now){
    this.resetDrive();this.refreshPending=false;
    this.speedKmh=null; this.started=now; this.motion=null; this.healthy=null; this.source=null;
    this.change(now,'waiting');
  }
  stop(now){
    this.resetDrive();
    this.refreshPending=false; this.nextRefresh=0;
    this.started=null; this.motion=null; this.change(now,'inactive');
  }
  tick(now,c,speed,selector){
    if(this.started==null)return false;
    const age=c.observedAtUs==null?Infinity:now-c.observedAtUs;
    const fresh=c.current&&!c.stateUnavailable&&age>=0&&age<=2500000;
    const kmh=validSpeed(speed,now)?speed.value*(speed.unit==='mph'?1.609344:1):null;
    this.speedKmh=kmh==null?null:Math.round(kmh);
    if(!fresh){
      this.previous=null; this.distance=0;
      this.healthy=null; this.motion=null;
      const elapsed=now-Math.max(this.started,c.observedAtUs||0);
      if(elapsed>=2500000)this.change(now,'stale');
      if(elapsed<12000000 || now<(this.retryAt||0))return false;
      this.retryAt=now+Math.min(300,30*Math.pow(2,Math.min(4,this.failures++)))*1000000;
      this.restarts++; this.action={type:'reader-restart'}; this.change(now,'reconnecting');
      return true;
    }
    if(this.healthy==null)this.healthy=now;
    if(now-this.healthy>=30000000){this.failures=0;this.retryAt=0;}
    const hex=c.current, parking=/^0[123]/.test(hex);
    if(this.refreshPending && c.observedAtUs>this.refreshAt){
      this.event(now,parking?'still-parking':hex.startsWith('00')?'release-confirmed':'other-view',hex);
      this.refreshPending=false;
    }
    if(!parking||this.speedKmh<15||now-this.lastTick>2000000)this.motion=null;
    this.lastTick=now;
    if(parking&&this.speedKmh>=15&&this.motion==null)this.motion=now;
    const warning=this.motion!=null&&now-this.motion>=10000000;
    this.change(now,parking?(warning?'parking-moving':'parking'):
      /^00/.test(hex)?'idle':/^(32|33|34)32(07|09|0a)$/.test(hex)?'mosaic':'other',hex);
    return this.checkDrive(now,hex,kmh,selector);
  }
  status(now,c){
    const age=c.observedAtUs==null?null:Math.round((now-c.observedAtUs)/1000);
    return {forwardMeters:Math.floor(this.distance),limit:this.limit,parkingUiActive:null,
      polls:this.polls,notifications:this.notifications,requests:this.requests,parkingChecks:this.parkingChecks,activation:typeof c.status==='function'?c.status():null,mode:this.mode,sinceUs:this.since,ageMs:age,source:this.source,
      hex:age!=null&&age>=0&&age<=2500&&!c.stateUnavailable&&this.started!=null?c.current:null,
      speedKmh:this.started==null?null:this.speedKmh,restarts:this.restarts,events:this.events.slice()};
  }
}
module.exports={Watchdog};
