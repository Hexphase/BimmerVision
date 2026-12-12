'use strict';
const {validSpeed}=require('./recording-sleep');

// The reader owns no video sockets. Motion is evidence only, never permission
// to change a factory perspective. All times use the recorder monotonic clock.
class Watchdog {
  constructor(){
    this.polls=0;this.notifications=0;this.requests=0;this.events=[]; this.seq=0; this.restarts=0; this.failures=0;
    this.source=null; this.mode='inactive'; this.since=0;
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
    this.speedKmh=null; this.started=now; this.motion=null; this.healthy=null; this.source=null;
    this.change(now,'waiting');
  }
  stop(now){
    this.started=null; this.motion=null; this.change(now,'inactive');
  }
  tick(now,c,speed){
    if(this.started==null)return false;
    const age=c.observedAtUs==null?Infinity:now-c.observedAtUs;
    const fresh=c.current&&!c.stateUnavailable&&age>=0&&age<=2500000;
    this.speedKmh=validSpeed(speed,now)?Math.round(speed.value*(speed.unit==='mph'?1.609344:1)):null;
    if(!fresh){
      this.healthy=null; this.motion=null;
      const elapsed=now-Math.max(this.started,c.observedAtUs||0);
      if(elapsed>=2500000)this.change(now,'stale');
      if(elapsed<12000000 || now<(this.retryAt||0))return false;
      this.retryAt=now+Math.min(300,30*Math.pow(2,Math.min(4,this.failures++)))*1000000;
      this.restarts++; this.change(now,'reconnecting');
      return true;
    }
    if(this.healthy==null)this.healthy=now;
    if(now-this.healthy>=30000000){this.failures=0;this.retryAt=0;}
    const hex=c.current, parking=/^0[123]/.test(hex);
    if(!parking||this.speedKmh<15||now-this.lastTick>2000000)this.motion=null;
    this.lastTick=now;
    if(parking&&this.speedKmh>=15&&this.motion==null)this.motion=now;
    const warning=this.motion!=null&&now-this.motion>=10000000;
    this.change(now,parking?(warning?'parking-moving':'parking'):
      /^00/.test(hex)?'idle':/^(32|33|34)32(07|09|0a)$/.test(hex)?'mosaic':'other',hex);
    return false;
  }
  status(now,c){
    const age=c.observedAtUs==null?null:Math.round((now-c.observedAtUs)/1000);
    return {polls:this.polls,notifications:this.notifications,requests:this.requests,mode:this.mode,sinceUs:this.since,ageMs:age,source:this.source,
      hex:age!=null&&age>=0&&age<=2500&&!c.stateUnavailable&&this.started!=null?c.current:null,
      speedKmh:this.started==null?null:this.speedKmh,restarts:this.restarts,events:this.events.slice()};
  }
}
module.exports={Watchdog};
