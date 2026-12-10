"use strict";
// MainApp delivers queued placement events at creation, then forwards live user
// events. Older OAP SDKs create the widget but only handle the first command.
function install(app,log) {
  var original=app._createStartWidgetRhmiApplication;
  if (typeof original!=="function") return null;
  var handler=async function(raw) {
    var cfg;
    try { cfg=JSON.parse(raw.configData); } catch (_) { return original.call(this,raw); }
    if (!cfg) return original.call(this,raw);
    if (cfg.command==="SEND_EVENTS" && cfg.rhmiEvents) {
      var rhmi=this.startWidgetRhmiApplication;
      Object.keys(cfg.rhmiEvents).forEach(function(id) {
        var c=rhmi && rhmi.getById(Number(id));
        if (!c || !Array.isArray(cfg.rhmiEvents[id])) return;
        cfg.rhmiEvents[id].forEach(function(event){try {c.parseUserEvent(event);} catch(e){log(e);}});
      });
      return {};
    }
    if (!Array.isArray(cfg.events) || !cfg.events.length) return original.call(this,raw);
    var delivered=[], cleanup=[];
    // Some SDK versions already emit the queued events themselves.
    function observe(rhmi) {
      var c=rhmi && rhmi.getById(501);
      if (!c || cleanup.length) return;
      ["created","visible","resize","action","abort","destroyed"].forEach(function(type) {
        function record(e){delivered.push([type,e.spawnId]);}
        c.on(type,record);cleanup.push(function(){c.removeListener(type,record);});
      });
    }
    this.on("startWidgetInitialized",observe);
    var result;
    try { result=await original.call(this,raw); }
    finally {this.removeListener("startWidgetInitialized",observe);cleanup.forEach(function(fn){fn();});}
    var widget=this.startWidgetRhmiApplication, c=widget && widget.getById(501);
    if (!c) return result;
    cfg.events.forEach(function(e){
      if (Number(e.componentId)!==501 || !Number.isSafeInteger(Number(e.spawnId))) return;
      if (["created","resize","action","visible","abort","destroyed"].indexOf(e.type)<0) return;
      var sent=delivered.findIndex(function(pair){return pair[0]===e.type && Number(pair[1])===Number(e.spawnId);});
      if (sent>=0) {delivered.splice(sent,1);return;}
      var instances=c.spawnedInstances || {}, id=Number(e.spawnId);
      if (e.type==="created" || e.type==="resize") {
        var initial=cfg.components && cfg.components[501] && cfg.components[501][id];
        var spawn=instances[id] || (instances[id]=Object.assign({},initial));
        if (e.widgetSize!==undefined) spawn.widgetSize=e.widgetSize;
        if (e.context!==undefined) spawn.context=e.context;
      } else if (e.type==="abort" || e.type==="destroyed") delete instances[id];
      c.emit(e.type,e);
    });
    return result || {};
  };
  app._createStartWidgetRhmiApplication=handler;
  return function(){if(app._createStartWidgetRhmiApplication===handler) app._createStartWidgetRhmiApplication=original;};
}
module.exports = {install:install};
