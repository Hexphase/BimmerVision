'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {EventEmitter} = require('node:events');
const {execFileSync} = require('node:child_process');
const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');

test('ARM64 check distinguishes Node architecture and reports only observed bridge visibility', () => {
  const {report} = require('../arm64/app');
  const linux = {platform:'linux', arch:'arm64', version:'v8.16.2', versions:{}};
  assert.match(report(linux, () => false)[0], /detected/);
  assert.match(report(linux, () => false)[2], /not visible/);
  assert.match(report(linux, () => true)[2], /untested/);
  for (const other of [{arch:'x64'}, {platform:'darwin'}])
    assert.match(report({...linux,...other}, () => false)[0], /Expected/);
});

test('USB catalogs match their payloads and the isolated ARM64 app handles entry and input', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bv-id8-usb-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  execFileSync('python3',['scripts/build-id8-usb.py',dir],{cwd:path.resolve(__dirname,'..')});
  const bundles = fs.readdirSync(dir).filter(f=>f.endsWith('.zip'));
  assert.equal(bundles.length,2);
  for (const file of bundles) {
    const zip = path.join(dir,file);
    const read = name => execFileSync('unzip',['-p',zip,name],{maxBuffer:32*1024*1024});
    const names = execFileSync('unzip',['-Z1',zip],{encoding:'utf8'}).trim().split('\n');
    const catalog = names.find(n=>n.endsWith('/catalog.json'));
    assert.match(catalog,/^mgu-repo\/[^/]+\/catalog.json$/);
    const base = path.dirname(catalog)+'/';
    const parts = JSON.parse(read(catalog)).components;
    const arm = file.includes('arm64');
    assert.equal(parts.length,arm?1:2);
    assert.equal(hash(read(base+parts[0].icon)),parts[0].iconSha256);
    for(const part of parts) {
      const a=part.artifact, bytes=read(base+a.name);
      assert.equal(a.url,a.name);
      assert.equal(hash(bytes),a.sha256);
      assert.equal(bytes.length,a.size);
      const dest=path.join(dir,part.id);
      fs.mkdirSync(dest);
      execFileSync('tar',['-xzf','-','-C',dest],{input:bytes});
      if(part.kind==='tool'){
        const component=JSON.parse(fs.readFileSync(path.join(dest,'component.json')));
        assert.equal(component.id,part.id);
        assert.equal(parts[0].requires[part.id],component.version);
        for(const f of component.files){
          const payload=fs.readFileSync(path.join(dest,'files',f.path));
          assert.equal(hash(payload),f.sha256);
          if(payload.readUInt32BE && payload.length>=20 && payload.readUInt32BE(0)===0x7f454c46)
            assert.equal(payload.readUInt16LE(18),62);
        }
        continue;
      }
      const root=path.join(dest,'package');
      const meta=require(root+'/package.json'), rhmi=require(root+'/rhmiData/application.json').application;
      assert.equal(meta.name,part.id);
      assert.equal(meta.version,part.version);
      assert.equal(rhmi.name,part.id);
      if(!arm) continue;
      assert.deepEqual(part.requires,{});
      assert.notEqual(rhmi.uuid,require('../idrive/rhmiData/application.json').application.uuid);
      assert.equal(fs.readFileSync(root+'/src/app.js','utf8'),fs.readFileSync(path.join(__dirname,'../arm64/app.js'),'utf8'));
      for(const f of fs.readdirSync(root,{recursive:true})){
        const p=path.join(root,f);
        if(fs.statSync(p).isFile()) assert.notEqual(fs.readFileSync(p).subarray(0,4).toString(),'\x7fELF');
      }
      const ui=require(root+'/rhmiData/uiDescriptions/ID8/uiDescription.json');
      const components={HOME:new EventEmitter()};
      const strings=require(root+'/rhmiData/variantGroups/Common/texts/en_GB.json');
      for(const c of Object.values(ui.containers[1].components)){
        assert.ok(strings[c.rows[0].Text.value]);
        components[c.name]=Object.assign(new EventEmitter(),{setValue(i,key,value){this.text=value;}});
      }
      const app=new EventEmitter();
      const entry=rhmi.entryPoints[0].uuid;
      let opened=false;
      app.start=async()=>app.emit('entryPointExecute',entry);
      app.rhmiApplication={getByName:n=>components[n],mapEntryState:id=>assert.equal(id,entry),
        openEntryState:id=>assert.equal(id,entry),openState:n=>{assert.equal(n,'HOME');opened=true;}};
      await require(root+'/src/app').start(app,{platform:'linux',arch:'arm64',version:'v8.16.2',versions:{}},()=>false);
      assert.ok(opened);
      assert.match(components.HOME_STATUS.text,/ARM64 Linux runtime detected/);
      components.HOME_ALL.emit('action');
      await new Promise(resolve=>setImmediate(resolve));
      assert.match(components.HOME_ALL.text,/Input received \(1\)/);
      app.emit('shutdown');
      assert.equal(components.HOME_ALL.listenerCount('action'),0);
    }
  }
});
