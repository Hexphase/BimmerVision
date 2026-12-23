/* Map downloads are opt-in and scoped to the selected recording. */
class DrivingContext {
 constructor(view){
   this.view=view;
   const panel=view.panel,root=panel.ownerDocument;
   this.roadBox=root.querySelector('#bv-road-map');
   this.roadCredit=this.roadBox.querySelector('.bv-map-credit');
   this.advanced=panel.querySelector('.bv-advanced');
   this.standard=panel.querySelector('.bv-standard');
   this.credit=panel.querySelector('.bv-map-credit');
   this.info=panel.querySelector('.bv-mode-info');
   this.tools=root.querySelector('#bv-layers');
   this.layer=this.tools.querySelector('select');
   this.drive=this.tools.querySelector('[name=drive]');
   this.gps=this.tools.querySelector('[name=gps]');
   this.tools.addEventListener('keydown',e=>{
    if(e.key==='Escape'){this.tools.open=false;this.tools.querySelector('summary').focus()}
   });
   root.addEventListener('pointerdown',e=>{
    if(this.tools.open&&!this.tools.contains(e.target))this.tools.open=false;
   });
   this.advanced.onclick=()=>this.activate();
   this.standard.onclick=()=>this.stop();
   this.layer.onchange=()=>this.paintLayer();
   for(const input of [this.drive,this.gps])input.onchange=()=>{
    if(!this.drive.checked&&!this.gps.checked){
      const other=input===this.drive?this.gps:this.drive;
      (other.disabled?input:other).checked=true;
    }
    this.map.drive=this.drive.checked;this.map.gps=this.gps.checked;
    this.view.scene?.showRoadMap(true,this.map);
   };
 }
 mark(active,message=''){
   this.advanced.setAttribute('aria-pressed',active);
   this.standard.setAttribute('aria-pressed',!active);
   this.info.textContent=message;this.info.hidden=!message;
   if(!active&&this.help)this.advanced.title=this.help;
   this.active=active;this.credit.hidden=!active||!this.geo?.area?.vector;
 }
 stop(refresh=true){
   this.abort?.abort();this.layerAbort?.abort();
   if(refresh)this.view.scene?.setAdvanced?.(false);
   this.tools.open=false;
   if(!refresh)this.roadBox.hidden=this.tools.hidden=true;
   this.mark(false);
   if(refresh&&this.view.scene){
     this.layer.value='roads';
     this.paintLayer();this.view.setTime(this.view.time);
   }
 }
 reset(){
   this.stop(false);this.map={drive:true,gps:true,images:[],layer:"roads"};this.geo=null;this.coverage=null;this.layers={};
   this.advanced.disabled=true;
   this.layer.value='roads';this.drive.checked=this.gps.checked=true;
 }
 ready(){
   const ok=!!this.view.data?.mapOrigin&&this.view.data.gps.length>1;
   this.advanced.disabled=!ok;
   this.drive.disabled=!(this.view.scene?.overview?.span>=.25);
   this.gps.disabled=!ok;
   this.drive.checked=!this.drive.disabled;
   this.gps.checked=ok;
   this.advanced.title=this.help=ok?'Use GPS to request public map tiles for this area. Providers can see the area and your IP address.':'Advanced needs valid recorded GPS.';
   this.paintLayer();
 }
 async activate(){
   if(this.advanced.disabled||this.active||!this.view.scene)return;
   const scene=this.view.scene,controller=this.abort=new AbortController();
   this.mark(true,'Loading nearby streets and buildings…');
   try{
    const api=await import('./advanced-map.mjs?v=drive-map-21');
    if(controller.signal.aborted)return;
    this.api=api;
    const geo=this.geo||await api.prepareContext(this.view.data,scene.overview,controller.signal);
    if(controller.signal.aborted||this.view.scene!==scene)return;
    this.geo=geo;scene.setContext(geo);

    this.layer.querySelector('[value=aerial]').disabled=!geo.us;
    this.mark(true,geo.lanes.length||geo.area?.lines.length?'':!geo.roads.length?'GPS only · estimated road':'No aligned lane map');
    this.coverage=new Map();
    for(const row of geo.navigation?.lanes||geo.lanes)if(row.ink==='asphalt'){
      if(!this.coverage.has(row.run))this.coverage.set(row.run,[]);
      this.coverage.get(row.run).push(row);
    }
    this.view.setTime(this.view.time);this.paintLayer();
   }catch(err){
    if(controller.signal.aborted)return;
    this.stop();this.mark(false,'Map unavailable · retry Advanced');
   }
 }
 async paintLayer(){
   this.layerAbort?.abort();
   const available=this.active&&!!this.geo;
   const visible=!this.drive.disabled||!this.gps.disabled;
   this.tools.hidden=this.roadBox.hidden=!visible;
   this.layer.hidden=!available;
   const layer=available?this.layer.value:'roads',map=this.map;
   map.drive=this.drive.checked;map.gps=this.gps.checked;
   map.layer=layer;
   map.images=this.layers[layer]||[];
   map.loading=layer!=='roads'&&!this.layers[layer];
   const vector=available&&!!this.geo.area?.vector;
   const credits={vector,osm:vector||(!this.gps.disabled&&layer==='roads'),inventory:available&&this.geo.us,
     aerial:layer==='aerial',satellite:layer==='satellite'};
   this.roadCredit.hidden=!Object.values(credits).some(Boolean);
   for(const el of this.roadCredit.querySelectorAll('[data-credit]'))el.hidden=!credits[el.dataset.credit];
   this.view.scene?.showRoadMap(visible,map);
   if(!map.loading)return;
   const controller=this.layerAbort=new AbortController();
   try{
    const tiles=await this.api.getImagery(this.view.data,layer,controller.signal);
    if(controller.signal.aborted||this.map!==map)return;
    if(layer==='aerial')tiles.push(...(this.geo.detail||[]));
    if(tiles.length)this.layers[layer]=tiles;
    map.images=tiles;
   }catch{ /* Keep the GPS trace visible on provider failure. */ }
   finally{if(!controller.signal.aborted){map.loading=false;this.view.scene?.showRoadMap(true,map)}}
 }
 draw(t){
   // Advanced is selected before the map request finishes. Playback and
   // seeks still render Standard until the new context is ready.
   if(!this.active||!this.geo?.lanes.length)return;
   const point=this.geo.at(t);
   const span=point&&this.coverage?.get(point.run)?.find(q=>q.path[0][2]<=point.localS&&q.path.at(-1)[2]>=point.localS);
   const change=point&&this.geo.fusion?.changes.find(c=>c.run===point.run&&point.localS>=c.from-18&&point.localS<=c.to+2);
   const label=change?.kind==='opening'?'Mapped side road':change?'KAFAS + map · '+(change.kind==='correction'?'adjusted line':'estimated continuation'):!span?(this.geo.area?.lines.length?'Estimated road':'No local lane match'):span.uncertain?
     (span.uncertain==='edges'?'BMW edges · lane count unclear':'Parallel roads · lane count unclear'):span.through?'Estimated · '+span.through+' through lanes this way':span.count?
     (span.reported?'Mapped':'Estimated')+' · '+span.count+(span.count===1?' lane':' lanes')+' · estimated edges':'Mapped road · estimated lanes and edges';
   // Keep reconstruction details available on demand without covering the road.
   if(this.advanced.title!==label)this.advanced.title=label;
 }
}
