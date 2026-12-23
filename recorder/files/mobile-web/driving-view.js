const DrivingSigns=typeof BVTrafficSigns!=='undefined'?BVTrafficSigns:(typeof module!=='undefined'&&module.exports?require('./traffic-signs'):null);
/* The player owns time. The view owns only rendering and may fail independently. */
function leadLabel(lead,metric){
  if(!lead)return '';
  const gap=metric?Math.round(lead[1])+' m':Math.round(lead[1]/.3048)+' ft';
  const speed=Number.isFinite(lead[11])&&Number.isFinite(lead[12])?Math.hypot(lead[11],lead[12]):null;
  return gap+' ahead'+(speed!==null?' · '+Math.round(speed*(metric?3.6:2.23694))+(metric?' km/h':' mph'):'');
}
// The web player can use a different palette from the device. Prefer an
// explicit app theme, then the actual surface behind the playback cards.
function playbackAppearance(panel){
  const theme=panel.closest?.('[data-theme="light"],[data-theme="dark"]')?.dataset.theme;
  if(theme)return theme;
  const win=panel.ownerDocument?.defaultView;
  const style=win?.getComputedStyle?.(panel);
  if(!style)return 'dark';
  const scheme=style.colorScheme?.replace(/^only /,'');
  if(scheme==='light'||scheme==='dark')return scheme;
  const rgb=style.backgroundColor?.match(/[\d.]+/g)?.map(Number);
  if(!rgb||rgb.length<3||rgb[3]===0)return 'dark';
  return (rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722)>128?'light':'dark';
}
class BVDrivingView {
  constructor(panel,sceneLoader=()=>import('./driving-scene.js?v=garage-44')) {
    this.panel=panel;this.stage=panel.querySelector('.driving-stage');this.message=panel.querySelector('.driving-message');this.distance=panel.querySelector('.driving-distance');this.status=panel.querySelector('.driving-status');this.signCanvas=panel.querySelector('.driving-signs');this.loader=sceneLoader;this.epoch=0;this.time=0;
    this.smooth=true;this.paint='graphite';
    this.angle='perspective';
    panel.querySelector('.driving-angle')?.addEventListener('click',event=>{
      this.angle=this.angle==='overhead'?'perspective':'overhead';
      event.currentTarget.setAttribute('aria-pressed',String(this.angle==='overhead'));
      this.scene?.setView(this.angle);
    });
    this.context=typeof DrivingContext==='function'?new DrivingContext(this):null;
    const win=panel.ownerDocument?.defaultView;
    const syncAppearance=()=>{
      const theme=playbackAppearance(panel);
      if(theme===this.theme)return;
      this.theme=theme;
      panel.dataset.appearance=theme;
      if(this.context)this.context.roadBox.dataset.appearance=theme;
      this.streetMap?.setTheme(theme);
      this.scene?.setTheme?.(theme);
    };
    syncAppearance();
    // One view lives for the lifetime of the player, across recording changes.
    if(win?.MutationObserver){
      const observer=new win.MutationObserver(syncAppearance);
      for(let el=panel;el;el=el.parentElement){
        observer.observe(el,{attributes:true,attributeFilter:['data-theme','class','style','data-screen']});
      }
    }
    // A system change can restyle the app. Only its resolved palette matters.
    win?.matchMedia?.('(prefers-color-scheme: light)')?.addEventListener('change',syncAppearance);
  }
  reset(message='Open a recording to build its driving view.') {
    this.context?.reset();
    ++this.epoch;this.abort?.abort();this.abort=null;this.scene?.dispose();this.scene=null;this.data=null;this.time=0;this.message.hidden=false;this.message.textContent=message;this.status.textContent='RECORDED';this.distance.textContent='';this.signKey=null;this.panel.dataset.state='empty';this.updateSigns();
  }
  // Native previews contain telemetry only. Read raw events independently while
  // the MP4 plays; no video packets are retained or decoded a second time.
  async loadSource(url,manifest) {
    const token=++this.epoch,controller=new AbortController();this.abort=controller;
    this.message.hidden=false;this.message.textContent='Reading driving metadata…';this.panel.dataset.state='loading';
    let reader,timer;
    const deadline=()=>{clearTimeout(timer);timer=setTimeout(()=>controller.abort(),45000);};
    try {
      deadline();const response=await bvFetch(url,{signal:controller.signal});if(!response.ok)throw Error('Metadata unavailable');
      const parser=new StreamingBvrParser({});reader=response.body.getReader();
      while(true){deadline();const {done,value}=await reader.read();if(controller.signal.aborted)throw Error('Cancelled');if(done)break;parser.append(value);}
      if(token===this.epoch)await this.load(parser,manifest);
    } catch(e) {if(token===this.epoch){this.message.textContent='Driving metadata could not be read. Video playback is still available.';this.status.textContent='UNAVAILABLE';this.panel.dataset.state='unavailable';}}
    finally {clearTimeout(timer);if(reader){if(controller.signal.aborted)await reader.cancel().catch(()=>{});reader.releaseLock();}if(this.abort===controller)this.abort=null;}
  }
  async load(parser,manifest) {
    this.context?.reset();
    const token=++this.epoch;this.scene?.dispose();this.scene=null;this.message.hidden=false;this.message.textContent='Preparing the full drive on this device…';this.panel.dataset.state='loading';
    try {
      const data=parser.perception?.finish(parser.telemetryRecords,manifest.startMonotonicUs,manifest.durationSeconds||0,[]) || {frames:[],gps:[]};
      if(parser.speedLimitEvents?.length){
        const start=manifest.startMonotonicUs??parser.startMonotonicUs??0;
        data.speedLimits=parser.speedLimitEvents.map(({atUs,...value})=>({...value,t:(atUs-start)/1e6})).sort((a,b)=>a.t-b.t);
      }
      this.data=data;this.updateSigns();
      if(!DrivingSigns.hasData(data)&&!(this.allowGPSOnly&&!data.limited&&data.gps?.length>1)){this.message.textContent=data.limited?'This recording exceeds the driving-view metadata limit. Video playback is still available.':'This recording has no supported lane or traffic metadata.';this.panel.dataset.state='unavailable';this.status.textContent='UNAVAILABLE';return;}
      if (globalThis.location?.protocol === 'file:') {
        this.message.textContent = '3D Driving View needs a web address. Open BimmerVision.app or use the local web preview.';
        this.panel.dataset.state = 'unavailable';
        this.status.textContent = 'UNAVAILABLE';
        return;
      }
      const module=await this.loader();if(token!==this.epoch)return;
      const scene=await module.createDrivingScene(this.stage,data,message=>{if(token===this.epoch){this.message.hidden=false;this.message.textContent=message;this.panel.dataset.state='unavailable';}},{
        speedUnit:()=>this.speedUnit?.(),mapStage:this.context?.roadBox,streetMap:this.streetMap,seek:t=>this.seekReplay?.(t),progress:p=>{if(token===this.epoch)this.message.textContent='Preparing drive map  ·  '+Math.round(100*p)+'%'}
      });
      if(token!==this.epoch){scene.dispose();return;}
      this.scene=scene;scene.setSmoothing?.(this.smooth);scene.setPaint?.(this.paint);scene.setTheme?.(this.theme);this.scene.setView?.(this.angle);this.message.hidden=true;this.panel.dataset.state='ready';this.status.textContent='';this.context?.ready();this.setTime(this.time);
    } catch(e) {if(token!==this.epoch)return;this.message.hidden=false;this.message.textContent='The 3D view could not load. Video playback is still available.';this.panel.dataset.state='unavailable';this.status.textContent='UNAVAILABLE';}
  }
  setTime(t) {
    this.time=t;this.updateSigns();if(!this.scene)return;
    try {
      const f=this.scene.setTime(t),lead=f?.o?.find(o=>o[0]===f.lead&&o[1]>0);
      this.distance.textContent=leadLabel(lead,this.speedUnit?.()==='km/h');
      this.context?.draw(t);
    } catch(e) {this.reset('The 3D view is unavailable. Video playback is still available.');}
  }
  updateSigns(){
    if(!this.signCanvas?.getContext)return;
    const signs=this.data?DrivingSigns.at(this.data,this.time,this.speedUnit?.()).display:[],canvas=this.signCanvas;
    canvas.hidden=!signs.length;
    if(!signs.length){this.signKey=null;canvas.removeAttribute('aria-label');canvas.removeAttribute('title');return;}
    const key=JSON.stringify(signs.map(DrivingSigns.iconKey));if(key===this.signKey)return;this.signKey=key;
    if(canvas.dataset)canvas.dataset.count=String(signs.length);
    canvas.width=128*signs.length;canvas.height=128;const ctx=canvas.getContext('2d');
    for(let i=0;i<signs.length;i++)DrivingSigns.draw(ctx,signs[i],i*128,0,128);
    const description=signs.map(DrivingSigns.description).join(', ');
    canvas.setAttribute('aria-label',description);canvas.setAttribute('title',description);
  }
  async createExportRenderer() {
    if (globalThis.location?.protocol === 'file:') throw new Error('Open BimmerVision from a web address to export the 3D Driving View.');
    const data=this.data,token=this.epoch,geo=this.context?.active?this.context.geo:null;
    if(!DrivingSigns.hasData(data))throw new Error('Driving view metadata is unavailable for this recording.');
    const module=await this.loader();
    if(token!==this.epoch)throw new Error('Export cancelled because the recording changed.');
    const doc=this.panel.ownerDocument,stage=doc.createElement('div');
    stage.style.cssText='position:fixed;left:-10000px;top:0;width:640px;height:480px;pointer-events:none;';
    stage.className='driving-export-stage';stage.setAttribute('aria-hidden','true');doc.body.append(stage);
    let scene,disposed=false,failure;
    const dispose=()=>{if(disposed)return;disposed=true;scene?.dispose();stage.remove();};
    try {
      scene=await module.createDrivingScene(stage,data,message=>{failure=new Error(message);},{geo,speedUnit:()=>this.speedUnit?.()});
      if(token!==this.epoch)throw new Error('Export cancelled because the recording changed.');
      scene.setSmoothing?.(this.smooth);scene.setPaint?.(this.paint);scene.setTheme?.(this.theme);scene.setView?.(this.angle);
      const metric=this.speedUnit?.()==='km/h',day=this.theme==='light',detail=['front','quarter'].includes(this.angle);
      return {drawTo(ctx,x,y,w,h,t){
        if(disposed||failure)throw failure||new Error('Driving view export was closed.');
        scene.setSize(w,h);const f=scene.setTime(t);
        ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();ctx.drawImage(scene.canvas,x,y,w,h);
        if(geo?.area?.vector&&scene.inspect?.().surroundings?.length&&!detail){
          ctx.save();ctx.textAlign='left';ctx.textBaseline='bottom';ctx.font='10px system-ui';ctx.fillStyle=day?'#30445d':'#c5d6e6';
          ctx.fillText('OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors',x+6,y+h-5,w-12);ctx.restore();
        }
        ctx.fillStyle=day?'#223148':'#d6dfec';ctx.font='14px -apple-system, BlinkMacSystemFont, sans-serif';ctx.textAlign='left';ctx.fillText('DRIVING VIEW',x+16,y+24);
        const lead=f?.o?.find(o=>o[0]===f.lead&&o[1]>0);
        if(lead&&!detail){ctx.font='18px -apple-system, BlinkMacSystemFont, sans-serif';ctx.fillText(leadLabel(lead,metric),x+16,y+50);}
        const signs=DrivingSigns.at(data,t,metric?'km/h':'mph').display;for(let i=0;i<signs.length;i++)DrivingSigns.draw(ctx,signs[i],x+w-16-(signs.length-i)*48,y+12,46);
        ctx.restore();
      },dispose};
    } catch(error){dispose();throw error;}
  }
}
if(typeof module!=='undefined'&&module.exports)module.exports={BVDrivingView};
