"use strict";
const crypto=require("crypto");
const Controls=require("./remote-backup-ui").RemoteBackupUI.prototype;

class SavedPhonesUI {
  constructor(owner,state="ABOUT",prefix="ABOUT"){
    this.state=state;this.prefix=prefix;
    this.owner=owner;
    this.text=Controls.text;this.rows=Controls.rows;this.property=Controls.property;
    this.reset();
  }
  reset(){
    this.cache={};this.displayed=[];this.selected=null;this.all=null;this.pending=null;
  }
  bind(){
    const owner=this.owner;
    const on=(name,fn)=>owner.listen(owner.component(name),"action",event=>{
      if(owner.closed||!owner.visible||owner.nativePage!==this.state||this.pending)return;
      fn(event);owner.render().catch(owner.report);
    });
    on(this.prefix+"_PHONE_LIST",e=>{
      const row=e&&Number.isInteger(e.row)&&this.displayed[e.row];
      if(row){this.selected=row;this.all=null;owner.message="";}
    });
    on(this.prefix+"_REMOVE_PHONE",()=>{
      if(this.selected)this.submit([this.selected]);
    });
    on(this.prefix+"_FORGET",()=>{
      if(this.all)this.submit(this.all);
      else if(this.displayed.length){this.all=this.displayed.slice();this.selected=null;owner.message="";}
    });
  }
  submit(rows){
    const current=this.owner.desk().savedPhones;
    if(!Array.isArray(current)||rows.some(row=>!current.some(entry=>entry.id===row.id))){
      this.owner.message="Saved phones changed. Select the phone again.";this.selected=null;this.all=null;return;
    }
    const command={id:crypto.randomBytes(16).toString("hex"),targets:rows.map(row=>row.id)};
    try{
      this.owner.update({forgetPhone:command});
      this.pending={id:command.id,label:rows.length===1?rows[0].label:"Saved phones",at:Date.now()};
      this.owner.message="Removing saved phone access…";
    }catch(e){this.owner.message="Could not send the removal request.";}
    this.selected=null;this.all=null;
  }
  async paint(desk){
    const list=Array.isArray(desk.savedPhones)?desk.savedPhones.map(row=>Object.assign({},row,{
      label:row.label.replace(/^iPhone( · )/,"Phone$1")
    })):[],result=desk.forgetPhoneResult;
    if(this.pending&&result&&this.pending.id===result.id){
      this.owner.message=result.ok?this.pending.label+" removed.":(result.message||"Could not remove the saved phone.").replace(/iPhone/g,"phone");
      this.pending=null;
    }else if(this.pending&&Date.now()-this.pending.at>15000){
      this.pending=null;this.owner.message="Removal unconfirmed. Check the saved phones list.";
    }
    if(this.selected&&!list.some(row=>row.id===this.selected.id))this.selected=null;
    if(this.all&&this.all.some(row=>!list.some(entry=>entry.id===row.id)))this.all=null;
    this.displayed=[];
    await this.rows(this.prefix+"_PHONE_LIST",list.length?list.map(row=>row.label+(row.connected?" · Connected":"")):
      [Array.isArray(desk.savedPhones)?"No saved phones":"Saved phones unavailable"]);
    this.displayed=list.slice();
    await this.property(this.prefix+"_PHONE_LIST","Enabled",!!list.length&&!this.pending);
    if(this.selected)await this.text(this.prefix+"_REMOVE_PHONE","Confirm removal · "+this.selected.label);
    await this.property(this.prefix+"_REMOVE_PHONE","Visible",!!this.selected&&!this.pending);
    if(list.length&&!this.pending)return this.all?"Confirm removal of "+this.all.length+" saved phone"+(this.all.length===1?"":"s"):"Remove all saved phones";
  }
}
module.exports={SavedPhonesUI};
