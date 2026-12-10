"""Build both ID7 packages and a self-contained, offline MGU Store USB catalog."""
from pathlib import Path
import gzip
import hashlib
import io
import json
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'release'
APP = 'bimmervision-diagnostics'
TOOL = APP + '-collector'
VERSION = '0.2.12'
COLLECTOR_VERSION = '0.2.12'
USB = Path('mgu-repo/bv-camera-diagnostics')

def as_json(obj):
    return (json.dumps(obj, indent=2) + '\n').encode()

def digest(data):
    return hashlib.sha256(data).hexdigest()

def package(name, files, version=VERSION):
    dest = OUT / (name + '@' + version + '.tgz')
    with dest.open('wb') as out, gzip.GzipFile(filename='', fileobj=out, mode='wb', mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as tar:
            for path, data in sorted(files.items()):
                info = tarfile.TarInfo(path)
                info.mode = 0o644
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    return dest

def archive(dest, members):
    with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED) as z:
        for name,data in sorted(members.items()):
            item = zipfile.ZipInfo(str(name))
            item.external_attr = 0o100644 << 16
            item.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(item, data)

OUT.mkdir(exist_ok=True)
app = ROOT / 'idrive'
asset_names = {'icon.png','LICENSE','package.json','manifest.json','permissions.json','npm-shrinkwrap.json'}
app_files = {'package/' + f.relative_to(app).as_posix(): f.read_bytes() for f in app.rglob('*')
             if f.is_file() and (f.relative_to(app).parts[0] in ('config','rhmiData','src') or f.name in asset_names)}
app_package = package(APP, app_files)
data = app_package.read_bytes()
(app/'store-package.tgz').write_bytes(data)
(app/'build-store.js').write_text("""'use strict';
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const data=fs.readFileSync(path.join(__dirname,'store-package.tgz'));
if(crypto.createHash('sha256').update(data).digest('hex')!=='%s') throw Error('Package checksum mismatch');
fs.writeFileSync(path.join(__dirname,'store-output.tgz'),data);
""" % digest(data))
collector = ROOT/'collector'
unit = TOOL + '.service'
component_files = {f.name:f.read_bytes() for f in (collector/'files').iterdir() if f.is_file()}
component_files['previews.js'] = (app/'src/lib/previews.js').read_bytes()
(collector/'files/previews.js').write_bytes(component_files['previews.js'])
metadata = dict(id=TOOL, kind='tool', version=COLLECTOR_VERSION, title='BimmerVision Diagnostics Collector',
                description='Parked camera capture with USB reports', optional=True, uninstallable=True,
                mguHmi=['ID7'], requires={'mgu-deploy':'0.8.18','mgu-updater':'0.8.45'})
component = dict(metadata, files=[dict(path=k, mode='0644', sha256=digest(v)) for k,v in sorted(component_files.items())],
                 units=[dict(name=unit)], enable=[dict(unit=unit, target='multi-user.target')], restart=[unit])
tool_files = {'files/'+k:v for k,v in component_files.items()}
tool_files.update({'component.json':as_json(component), 'units/'+unit:(collector/'units'/unit).read_bytes()})
tool_package = package(TOOL, tool_files, COLLECTOR_VERSION)
for file in component['files']:
    file['from'] = 'files/'+file['path']
component['units'][0]['from'] = 'units/'+unit
(collector/'component.json').write_bytes(as_json(component))

app_meta = json.loads((app/'mgu-app.json').read_text())
del app_meta['schema']
app_meta.update(kind='app', icon='store-icon.png', iconSha256=digest((app/'store-icon.png').read_bytes()))
catalog = {'schema':2,'components':[]}
members = {}
for artifact, entry in [(app_package,app_meta), (tool_package,metadata)]:
    data = artifact.read_bytes()
    entry['artifact'] = dict(name=artifact.name, url=artifact.name, size=len(data), sha256=digest(data))
    catalog['components'].append(entry)
    members[USB/artifact.name] = data
members[USB/'catalog.json'] = as_json(catalog)
members[USB/'store-icon.png'] = (app/'store-icon.png').read_bytes()
desktop = ROOT/'desktop'
html = (desktop/'layout.html').read_text().replace('/* INSPECTOR */',(desktop/'inspector.js').read_text()).replace('/* UI */',(desktop/'ui.js').read_text())
(OUT/'Camera-Clip-Inspector.html').write_text(html)
members[Path('Camera-Clip-Inspector.html')] = html.encode()
members[Path('README.md')] = (ROOT/'README.md').read_bytes()
archive(OUT/('BimmerVision-Camera-Diagnostics-'+VERSION+'.zip'),members)
archive(OUT/'BimmerVision-Camera-Diagnostics-source.zip',
        {f.relative_to(ROOT):f.read_bytes() for f in ROOT.rglob('*') if f.is_file() and OUT not in f.parents and f.name!='store-output.tgz'})
