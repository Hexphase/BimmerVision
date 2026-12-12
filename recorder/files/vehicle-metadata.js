'use strict';
// Optional read-only fields. A drive experience (e.g. Sport) is independent
// of the gearbox program, so never infer S or M from the experience switch.
const sources=[
  ['selection','infrastructure.VehicleInformation',5430,'DataPowerTrain2',12203],
  ['lights','infotainment.vehicle.Vehicle2',46361,'statusLightStatus',12203],
  ['experience','infotainment.drivingexcitement.FES',46349,'statusFESVehicleDynamicSwitchHMI',12203],
  ['gearDisplay','powertrain.Powertrain',38192,'dataDisplayGearboxSecure',12213],
  ['gearProgram','infotainment.misc.MDrive',46367,'dataDisplayGearbox',12213],
  ['gearbox','infrastructure.VehicleInformation',5430,'statusGearboxDrive',12203]
].map(([kind,name,serviceId,field,uid])=>({kind,name:'de.bmw.'+name,serviceId,field,instance:'1',
  dir:'/var/opt/public/oap/oap_'+uid+'/someipInterfaces'}));
const modes={COMFORT:'Comfort',COMFORT_PLUS:'Comfort Plus',COMFORT_INDIVIDUAL:'Comfort Individual',
  SPORT_DYNAMIC:'Sport',SPORT_EXPERT:'Sport Plus',SPORT_INDIVIDUAL:'Sport Individual',
  ECO_PRO_EFFICIENT:'Eco Pro',ECO_PRO_PLUS:'Eco Pro Plus',ECO_PRO_INDIVIDUAL:'Eco Pro Individual',
  ADAPTIVE:'Adaptive',BOOST:'Boost',TRACTION_ASSIST:'Traction Assist'};
const programs={M_MINUS_PROGRAMM:'M',S_MINUS_PROGRAMM:'S',C_MINUS_PROGRAMM:'C',L_MINUS_PROGRAMM:'L',B_PROGRAMM:'B'};
const selectors=['P','R','N','D'];
function decode(kind,schema,v){
  if(!v||!schema||!Array.isArray(schema.e))return null;
  function read(key){
    const m=schema.e.find(x=>x.n===key);
    if(!m||m.t!=='Enum'||!m.e)return null;
    return Object.keys(m.e).find(k=>k===v[key]||m.e[k]===v[key])||null;
  }
  if(kind==='lights'){
    if(read('statusLightStatusError')!=='LAMPENZUSTANDS_MINUS_SIGNALE_SIND_IN_ORDNUNG')return null;
    function on(key){const x=read(key);return x==='EIN'?true:x==='AUS'?false:null;}
    const low=on('statusDippedBeam'),high=on('statusMainBeam_headlightFlasher');
    return {lowBeams:low,highBeams:high,headlights:low||high?true:low===false&&high===false?false:null};
  }
  if(kind==='experience'){
    const k=read('actualValueModeDrivingExperience');
    if(!k||!/^(ADAPTIVE$|BOOST$|COMFORT|SPORT_|ECO_PRO_|PHEV_|EASE_|OFFROAD_|TRACTION_)/.test(k))return null;
    return {driveMode:modes[k]||k,driveModeRaw:k};
  }
  if(kind==='gearDisplay'||kind==='gearProgram'){
    const program=read(kind==='gearDisplay'?'dummy2':'displayProgramGearbox');
    if(!program)return null;
    return {transmissionProgram:programs[program]||null};
  }
  const direct=kind==='selection';
  const pos=read(direct?'statusGearSelectionDrive':'statusActualStageDrive');
  const gear=direct?pos:read('statusActualGearDrive');
  const match=(direct?/^_([1-9])$/:/^G([1-9]|10)$/).exec(gear);
  const selector=direct&&match?'D':selectors.includes(pos)?pos:null;
  return selector?{selector,gear:selector==='D'&&match?Number(match[1]):null}:null;
}
const names=['selector','gear','transmissionProgram','driveMode','driveModeRaw','headlights','lowBeams','highBeams'];
const supported=kind=>sources.some(s=>s.kind===kind);
class VehicleMetadata{
  constructor(){this.samples={};}
  take(kind,row,atUs){
    const old=this.samples[kind];
    this.samples[kind]={row,atUs};
    return !old||atUs-old.atUs>2000000||JSON.stringify(old.row)!==JSON.stringify(row);
  }
  snapshot(now){
    const out={};
    for(const kind of ['selection','gearbox','gearProgram','gearDisplay','lights','experience']){
      const s=this.samples[kind];
      if(!s||!s.row||s.atUs>now||now-s.atUs>2000000)continue;
      for(const key of Object.keys(s.row)){
        const value=s.row[key];
        if(value==null||!names.includes(key))continue;
        out[key]={value,atUs:s.atUs,ageUs:now-s.atUs,valid:true,source:kind};
      }
    }
    if(out.selector&&out.gear&&out.selector.source!==out.gear.source)delete out.gear;
    if(!out.selector||out.selector.value!=='D'){
      delete out.gear;delete out.transmissionProgram;
    }
    return out;
  }
}
module.exports={sources,supported,decode,VehicleMetadata};
