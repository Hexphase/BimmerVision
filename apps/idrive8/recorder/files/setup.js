'use strict';
var fs=require('fs'),path=require('path'),cp=require('child_process'),util=require('util'),crypto=require('crypto'),net=require('net'),os=require('os'),rtp=require('./rtp');
var exec=util.promisify(cp.execFile);
function safe(file,missing){var p=path.resolve(file),parts=p.split(path.sep),at=path.parse(p).root,st;for(var i=1;i<parts.length;i++){at=path.join(at,parts[i]);try{st=fs.lstatSync(at);}catch(e){if(missing&&e.code==='ENOENT')return null;throw e;}if(st.isSymbolicLink())throw Error('Symlink rejected: '+at);if(i<parts.length-1&&!st.isDirectory())throw Error('Non-directory setup path');}return st;}
function json(file,missing){var st=safe(file,missing);if(!st)return null;if(!st.isFile()||st.size>65536)throw Error('Invalid setup JSON');var v=JSON.parse(fs.readFileSync(file,'utf8'));if(!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid setup JSON');return v;}
function privateDir(p){if(!safe(p,true)){var parent=path.dirname(p);if(!safe(parent,true))privateDir(parent);fs.mkdirSync(p,448);}var st=safe(p);if(!st.isDirectory())throw Error('Setup data is not a directory');if(process.getuid&&st.uid!==process.getuid())throw Error('Setup data has another owner');fs.chmodSync(p,448);}
function atLeast(v,min){var a=/^(\d+)\.(\d+)\.(\d+)$/.exec(v||''),b=min.split('.').map(Number);if(!a)return false;for(var i=0;i<3;i++){if(+a[i+1]!==b[i])return +a[i+1]>b[i];}return true;}
function findApp(options) {
 var o=options||{}, root=o.oapRoot||'/var/opt/public/oap', registry=o.registry||path.join(root,'oap_12201','data','apps');
 var id='bimmervision-id8-beta', entry=json(path.join(registry,id+'.json'),true);
 function installed(uid) {
  if(!Number.isInteger(uid)||uid<12203||uid>65535)return null;
  var home=path.join(root,'oap_'+uid),pkg=json(path.join(home,'source','package.json'),true);
  if(!pkg||pkg.name!==id||!atLeast(pkg.version,o.minimumVersion||'0.2.105'))return null;
  return {uid:uid,home:home,version:pkg.version};
 }
 if(entry)return installed(entry.userId);
 if(!safe(root,true))return null;
 var apps=fs.readdirSync(root).filter(function(name){return /^oap_[0-9]+$/.test(name);});
 var matches=apps.map(function(name){return installed(Number(name.slice(4)));}).filter(Boolean);
 if(matches.length>1)throw Error('Multiple installed beta app identities');
 return matches[0]||null;
}
function platform(options) {
 var o=options||{};
 var id8=o.id8===undefined?fs.existsSync('/usr/lib/oap-mainapp21'):o.id8;
 if(!id8||(o.platform||process.platform)!=='linux'||(o.arch||process.arch)!=='x64')
  throw Error('BimmerVision iDrive 8 Beta requires an iDrive 8 Linux x86-64 head unit');
}
function digest(file){var st=safe(file);if(!st.isFile()||st.size>4*1024*1024)throw Error('Invalid receiver executable');return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function wifiHosts(){var out=['127.0.0.1'],all=os.networkInterfaces();Object.keys(all).forEach(function(n){if(!/wlan|wifi|bridge|ap\d/i.test(n))return;(all[n]||[]).forEach(function(a){if(a.family==='IPv4'&&!a.internal&&net.isIP(a.address)===4&&out.indexOf(a.address)<0)out.push(a.address);});});return out;}
async function ensureTLS(data,o){o=o||{};privateDir(data);var dir=path.join(data,'tls'),key=path.join(dir,'key.pem'),cert=path.join(dir,'cert.pem'),hosts=o.hosts||wifiHosts(),run=o.exec||exec,openssl=o.openssl||'/usr/bin/openssl';if(!Array.isArray(hosts)||!hosts.length||hosts.some(function(h){return net.isIP(h)!==4;}))throw Error('Invalid local certificate address');var meta=path.join(dir,'hosts.json');
 if(safe(dir,true)){if(!safe(dir).isDirectory())throw Error('TLS data is not a directory');var k=safe(key,true),c=safe(cert,true),h=json(meta,true);if(k&&c&&k.isFile()&&c.isFile()&&k.size<65536&&c.size<65536&&h&&hosts.every(function(a){return h.hosts&&h.hosts.indexOf(a)>=0;})){if(process.getuid&&(k.uid!==process.getuid()||c.uid!==process.getuid()))throw Error('TLS files have another owner');fs.chmodSync(key,384);fs.chmodSync(cert,384);try{await run(openssl,['x509','-checkend','2592000','-noout','-in',cert],{timeout:10000,maxBuffer:65536});return {key:key,cert:cert};}catch(ignore){}}}
 var temp=path.join(data,'.tls-new-'+process.pid+'-'+crypto.randomBytes(6).toString('hex'));privateDir(temp);var conf=path.join(temp,'openssl.cnf');fs.writeFileSync(conf,'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=BimmerVision local recorder\n[ext]\nsubjectAltName='+hosts.map(function(h){return 'IP:'+h;}).join(',')+'\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n',{mode:384});
 try{await run(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','397','-config',conf,'-keyout',path.join(temp,'key.pem'),'-out',path.join(temp,'cert.pem')],{timeout:30000,maxBuffer:65536});fs.chmodSync(path.join(temp,'key.pem'),384);fs.chmodSync(path.join(temp,'cert.pem'),384);fs.writeFileSync(path.join(temp,'hosts.json'),JSON.stringify({hosts:hosts})+'\n',{mode:384});fs.unlinkSync(conf);if(safe(dir,true)){var previous=path.join(data,'.tls-previous-'+process.pid+'-'+crypto.randomBytes(6).toString('hex'));fs.renameSync(dir,previous);fs.renameSync(temp,dir);removePrivate(previous);}else fs.renameSync(temp,dir);return {key:key,cert:cert};}catch(e){removePrivate(temp);throw Error('Could not create local phone certificates: '+e.message);}}
function removePrivate(p){var s=safe(p,true);if(!s)return;if(s.isDirectory()){fs.readdirSync(p).forEach(function(n){removePrivate(path.join(p,n));});fs.rmdirSync(p);}else fs.unlinkSync(p);}
function probeReceiver(binary,o){o=o||{};var child=null,exited=false,stopping=false,done=false,timer,forceTimer,deadline,resolve,reject,finalError=null,answer=null,bytes=0,streams={},packets=0;var promise=new Promise(function(a,b){resolve=a;reject=b;});
 function settle(){if(done)return;done=true;clearTimeout(timer);clearTimeout(forceTimer);clearTimeout(deadline);if(finalError)reject(finalError);else resolve(answer);}
 function finish(error,value){if(stopping)return;stopping=true;finalError=error;if(error)error.probe={bytes:bytes,packets:packets,streams:streams};answer=value;clearTimeout(timer);if(!child||exited||!child.pid){settle();return;}deadline=setTimeout(function(){finalError=finalError||Error('Camera receiver did not stop');settle();},o.stopTimeoutMs||3000);forceTimer=setTimeout(function(){try{child.kill('SIGKILL');}catch(ignore){}},o.killTimeoutMs||1000);try{child.kill('SIGTERM');}catch(e){finalError=finalError||e;settle();}}
 promise.cancel=function(){finish(Error('Camera setup cancelled'));};
 try{if(!o.sha256||digest(binary)!==o.sha256)throw Error('Camera receiver checksum mismatch');child=(o.spawn||cp.spawn)(binary,[],{stdio:['ignore','pipe','pipe']});var camp=new rtp.Camp(function(raw){if(stopping)return;try{var p=rtp.parsePacket(raw),id=String(p.ssrc),v=streams[id]||(streams[id]={count:0,sps:false,pps:false});v.count++;packets++;var payload=p.payload,t=payload[0]&31;if(t===7)v.sps=true;if(t===8)v.pps=true;if(t===24){for(var off=1;off+2<=payload.length;){var n=payload.readUInt16BE(off);off+=2;if(!n||off+n>payload.length)break;var nt=payload[off]&31;if(nt===7)v.sps=true;if(nt===8)v.pps=true;off+=n;}}var ready=Object.keys(streams).filter(function(k){var s=streams[k];return s.count>=4&&s.sps&&s.pps;});if(ready.length>=(o.requiredStreams||1))finish(null,{streams:ready.length,packets:packets});}catch(ignore){}});child.stdout.on('data',function(b){if(stopping)return;bytes+=b.length;if(bytes>(o.maxBytes||64*1024*1024))return finish(Error('Camera stream validation exceeded its limit'));camp.push(b,0);});child.stdout.on('error',function(e){finish(e);});child.stderr.on('data',function(){});child.on('error',function(e){if(!child.pid)exited=true;finish(e);});child.on('exit',function(){exited=true;if(stopping)settle();else finish(Error('Camera stream unavailable'));});child.on('close',function(){exited=true;if(stopping)settle();});timer=setTimeout(function(){finish(Error('Waiting for supported camera streams'));},o.timeoutMs||15000);}catch(e){finish(e);}return promise;}
module.exports={safe:safe,json:json,privateDir:privateDir,findApp:findApp,platform:platform,digest:digest,wifiHosts:wifiHosts,ensureTLS:ensureTLS,probeReceiver:probeReceiver,atLeast:atLeast};
