"""Build local iDrive 8 USB bundles from a clean staging directory."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ARM = 'bimmervision-id8-arm64-check'
TITLE = 'BimmerVision ARM64 Check'
DESCRIPTION = 'iDrive 8 ARM64 compatibility beta. Tests BMW menu and controller input only. No recording or playback.'


def read(p):
    return json.loads(p.read_text())


def write(p, obj):
    p.write_text(json.dumps(obj, indent=2) + '\n')


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def arm_package(stage):
    folder = stage / 'idrive'
    package = read(folder / 'package.json')
    package.update(name=ARM, description=DESCRIPTION)
    package['oapAppSettings']['loggingId'] = 'BV8A'
    write(folder / 'package.json', package)
    lock = read(folder / 'npm-shrinkwrap.json')
    lock['name'] = ARM
    write(folder / 'npm-shrinkwrap.json', lock)
    manifest = read(folder / 'manifest.json')
    for key in list(manifest['proxies']):
        if key.endswith(('.VehicleInformation', '.MediaPlayer', '.CommandControl')):
            del manifest['proxies'][key]
    write(folder / 'manifest.json', manifest)
    for name in ('src', 'config', 'rhmiDataStartWidget'):
        shutil.rmtree(folder / name)
        (folder / name).mkdir()
    shutil.copy(ROOT / 'arm64/app.js', folder / 'src/app.js')
    rhmi = folder / 'rhmiData'
    meta = read(rhmi / 'application.json')
    app = meta['application']
    app['name'] = ARM
    # Separate stable resource IDs allow this probe to coexist with the full app.
    def uid(key):
        return str(uuid.uuid5(uuid.NAMESPACE_URL, ARM + '/' + key))
    for key in app:
        if key.lower().endswith('uuid'):
            app[key] = uid(key)
    app['bookmarkUuidPool'] = [uid('bookmark%d' % i) for i in range(len(app['bookmarkUuidPool']))]
    app['entryPoints'][0].update(uuid=uid('entry'), name='ARM_CHECK_ENTRY')
    write(rhmi / 'application.json', meta)
    common = rhmi / 'variantGroups/Common'
    for image in (common / 'images').iterdir():
        if image.name != 'bimmervision2.png':
            image.unlink()
    for lang in (common / 'texts').glob('*.json'):
        write(lang, dict(SID_CAMERAS_TITLE=TITLE, SID_HOME_TITLE=TITLE,
                         SID_HOME_STATUS='Checking runtime…', SID_HOME_ALL='Test input'))
    ui = rhmi / 'uiDescriptions/ID8'
    desc = read(ui / 'uiDescription.json')
    state = desc['containers']['1']
    desc['containers'] = {'1': state}
    state['components'] = {k: state['components'][k] for k in ('3', '4', '12')}
    write(ui / 'uiDescription.json', desc)
    xml = ET.parse(ui / 'application.xml')
    for container in list(xml.getroot()):
        if container.get('id') != '1':
            xml.getroot().remove(container)
    for group in xml.iter('layoutGroup'):
        for item in group.findall('component'):
            if item.get('id') not in state['components']:
                group.remove(item)
    xml.write(ui / 'application.xml', encoding='utf-8', xml_declaration=True)
    artifact = stage / (ARM + '@' + package['version'] + '.tgz')
    with artifact.open('wb') as stream:
        subprocess.run(['node','-e',"process.stdout.write(require('./idrive/build-store').readPackage())"],
                       cwd=stage, stdout=stream, check=True)
    return {'schema':2, 'components':[dict(id=ARM, kind='app', title=TITLE,
            version=package['version'], description=DESCRIPTION, mguHmi=['ID8'],
            requires={}, artifact=dict(name=artifact.name, size=artifact.stat().st_size,
            sha256=sha(artifact)), icon='store-icon.png', iconSha256=sha(stage / 'store-icon.png'))]}


def build(out, release=False):
    out.mkdir(parents=True, exist_ok=True)
    if release and any(out.iterdir()):
        raise SystemExit('Release directory must be empty')
    components = []
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp)
        for name in ('idrive','scripts','recorder'):
            shutil.copytree(ROOT / name, stage / name, symlinks=True)
        for name in ('mgu-repo.json','package.json','store-icon.png'):
            shutil.copy(ROOT / name, stage / name)
        subprocess.run(['node','scripts/build-release.js'], cwd=stage, check=True)
        for arch in ('x86_64','arm64-check'):
            catalog = read(stage / 'catalog.json') if arch == 'x86_64' else arm_package(stage)
            app = catalog['components'][0]
            if arch == 'x86_64':
                app['title'] += ' (x86-64)'
            app['icon'] = 'store-icon.png'
            files = ['store-icon.png']
            for component in catalog['components']:
                artifact = component['artifact']
                artifact['url'] = artifact['name']
                files.append(artifact['name'])
            base = 'BimmerVision-ID8-' + arch + '-' + app['version']
            target = out / (base + '-USB.zip')
            prefix = 'mgu-repo/bv-id8-' + arch.replace('_','-') + '/'
            with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as bundle:
                def add(name, data):
                    bundle.writestr(zipfile.ZipInfo(name, (2026,12,15,0,0,0)), data)
                add('README.txt', (app['title'] + '\n' + app['description'] +
                    '\nRequires a compatible MGU Store and BMW OAP runtime. Untested on hardware.\n'
                    'Copy mgu-repo to the USB root. Select USB in MGU Store.\n' +
                    ('Install the matching recorder and restart iDrive. Google device sign-in is not provisioned.\n'
                     if arch == 'x86_64' else 'No recorder or camera access. Use Test input to check button events.\n')).encode())
                add(prefix + 'catalog.json', (json.dumps(catalog,indent=2)+'\n').encode())
                for name in files:
                    add(prefix + name, (stage / name).read_bytes())
            print(sha(target), target.name)
            if release:
                prefix = 'https://github.com/Hexphase/BimmerVision/releases/download/id8-v' + app['version'] + '/'
                app['icon'] = prefix + 'store-icon.png'
                for component in catalog['components']:
                    artifact = component['artifact']
                    artifact['url'] = prefix + artifact['name']
                    shutil.copy(stage / artifact['name'], out / artifact['name'])
                    components.append(component)
        if release:
            shutil.copy(stage / 'store-icon.png', out / 'store-icon.png')
            write(out / 'catalog.json', dict(schema=2, components=components))
            sums = ''.join(sha(f) + '  ' + f.name + '\n' for f in sorted(out.iterdir()))
            (out / 'SHA256SUMS').write_text(sums)


if __name__ == '__main__':
    if len(sys.argv) != 2 and not (len(sys.argv) == 3 and sys.argv[2] == '--release'):
        raise SystemExit('Usage: python3 scripts/build-id8-usb.py OUTPUT_DIRECTORY [--release]')
    build(Path(sys.argv[1]).resolve(), len(sys.argv) == 3)
