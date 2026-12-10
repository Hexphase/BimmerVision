'use strict';
// Build the shared Releases-channel catalog from the exact files being uploaded.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const components = require('../mgu-repo.json').components;
const [stable, diagnostics, beta] = process.argv.slice(2);
if (!stable || !diagnostics || !beta || process.argv.length !== 5) {
  throw Error('Supply the stable, Diagnostics and iDrive 8 release asset directories.');
}
const channels = [
  {directory: stable, app: 'bimmervision', prefix: 'v'},
  {directory: diagnostics, app: 'bimmervision-diagnostics', prefix: 'diagnostics-v'},
  {directory: beta, app: 'bimmervision-id8-beta', prefix: 'id8-v'}
];
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
function metadata(component) {
  const manifest = path.join(root, component.path, component.manifest || 'component.json');
  const entry = JSON.parse(fs.readFileSync(manifest));
  if (entry.id !== component.id || !Array.isArray(entry.mguHmi) || entry.mguHmi.length !== 1 ||
      JSON.stringify(entry.mguHmi) !== JSON.stringify(component.mguHmi)) {
    throw Error('Platform or component ID mismatch in ' + manifest);
  }
  return entry;
}
const rows = [];
for (const channel of channels) {
  const app = components.find(c => c.id === channel.app);
  const meta = metadata(app);
  const ids = [app.id, ...Object.keys(app.requires)];
  const base = 'https://github.com/Hexphase/BimmerVision/releases/download/' + channel.prefix + meta.version + '/';
  for (const id of ids) {
    const source = components.find(c => c.id === id);
    const manifest = metadata(source);
    if (id !== app.id && (manifest.version !== app.requires[id] ||
        manifest.version !== meta.requires[id] || manifest.mguHmi[0] !== meta.mguHmi[0])) {
      throw Error('Companion version or platform mismatch for ' + id);
    }
    const row = {id, kind: source.kind, title: manifest.title, version: manifest.version,
      description: manifest.description, mguHmi: manifest.mguHmi, requires: manifest.requires};
    const name = id + '@' + manifest.version + '.tgz';
    const data = fs.readFileSync(path.join(channel.directory, name));
    row.artifact = {name, size: data.length, sha256: hash(data), url: base + name};
    if (source.kind === 'app') {
      const icon = fs.readFileSync(path.join(channel.directory, 'store-icon.png'));
      if (!icon.equals(fs.readFileSync(path.join(root, source.path, source.icon)))) {
        throw Error('Store icon mismatch for ' + id);
      }
      row.icon = base + 'store-icon.png';
      row.iconSha256 = hash(icon);
    } else {
      row.optional = manifest.optional;
      row.uninstallable = manifest.uninstallable;
    }
    rows.push(row);
  }
}
if (new Set(rows.map(c => c.id)).size !== components.length) throw Error('Unmapped or duplicate Store components');
process.stdout.write(JSON.stringify({schema: 2, components: rows}, null, 2) + '\n');
