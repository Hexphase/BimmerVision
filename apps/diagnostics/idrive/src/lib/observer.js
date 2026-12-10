'use strict';
const cp = require('child_process');
const views = ['parking', 'mosaic', 'off'];
const codes = ['010000', '323207', '000000'];
const streams = ['front', 'rear', 'left', 'right', 'composite'];
const callers = ['parking-ui', 'recorder', 'camera-service'];
function number(n) { return Number.isInteger(n) && n >= 1 && n <= 65535; }
function filters(profile) {
  const result = {};
  const icam = 'ip and udp and udp[8:2]=0x3003 and udp[20]=1';
  const request = icam + ' and udp[10:2]=20 and (udp[22]=0 or udp[22]=1)';
  result['view-request'] = request;
  const state = icam + ' and ((udp[10:2]=0x8009 and udp[22]=2) or (udp[10:2]=17 and udp[22]=128)) and udp[23]=0';
  views.forEach((view,i) => {
    const match = ' and udp[24:2]=0x'+codes[i].slice(0,4)+' and udp[26]=0x'+codes[i].slice(4);
    result['observed-'+view] = state + match;
    result['requested-'+view] = request + match;
  });
  result['observed-other'] = state + ' and not ('+codes.map(c => '(udp[24:2]=0x'+c.slice(0,4)+' and udp[26]=0x'+c.slice(4)+')').join(' or ')+')';
  result['requested-other'] = request + ' and not ('+codes.map(c => '(udp[24:2]=0x'+c.slice(0,4)+' and udp[26]=0x'+c.slice(4)+')').join(' or ')+')';
  const clients = profile.clients || {};
  const ports = profile.ports || {};
  for (const [mapping, allowed] of [[clients,callers],[ports,streams]]) {
    const values = Object.values(mapping);
    if (Object.keys(mapping).some(k => !allowed.includes(k)) || values.some(n => !number(n)) ||
        new Set(values).size !== values.length) throw Error('Invalid profile mapping');
  }
  for (const role of Object.keys(clients)) result['caller-'+role] = request+' and udp[16:2]='+clients[role];
  for (const role of Object.keys(ports)) result['stream-'+role] = 'ip and udp dst port '+ports[role]+' and udp[8] & 0xc0 = 0x80 and udp[9] & 0x80 != 0 and udp[4:2]>=20';
  return result;
}
class Observer {
  constructor(profile, record, spawn) {
    this.profile=profile; this.record=record; this.spawn=spawn || cp.spawn;
    this.children=[]; this.live=new Set(); this.closed=false;
  }
  start() {
    const iface=this.profile.interface || 'any';
    if (!/^[a-zA-Z0-9_.-]{1,15}$/.test(iface) || iface.startsWith('-')) throw Error('Invalid interface');
    for (const [name, filter] of Object.entries(filters(this.profile))) {
      // One captured link-layer byte per match. Never request the matched payload.
      const child=this.spawn('/usr/sbin/tcpdump',['-p','-n','-q','-t','-l','-s','1','-i',iface,filter],{stdio:['ignore','pipe','pipe']});
      this.children.push(child);
      child.stderr.on('data',b => { if (!this.closed && b.toString().includes('listening on')) this.live.add(name); });
      child.stdout.on('data',b => {
        if (this.closed) return;
        let count=0;
        for (const byte of b) if (byte===10) count++;
        if (count) { this.live.add(name); this.record(name,count); }
      });
      child.on('error',()=>this.live.delete(name));
      child.on('close',()=>this.live.delete(name));
    }
  }
  close() { this.closed=true; for(const child of this.children) child.kill(); this.live.clear(); }
}
module.exports={Observer,filters,streams,callers,views};
