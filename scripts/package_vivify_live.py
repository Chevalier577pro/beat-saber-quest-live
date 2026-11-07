"""Package the minimal Vivify spectator patch using the official numbered QMOD."""
import argparse
import json
from pathlib import Path
import zipfile


def package(source, library, output):
    root = Path(__file__).resolve().parents[1]
    with zipfile.ZipFile(source) as original:
        manifest = json.loads(original.read('mod.json'))
        if manifest['id'] != 'vivify' or manifest['version'] != '0.15.3' or manifest['packageVersion'] != '1.40.8_7379':
            raise ValueError('Expected the official Vivify 0.15.3 QMOD for Beat Saber 1.40.8')
        manifest['version'] = '0.15.3-live.1'
        manifest['description'] += ' Quest Live patch: prepare single-view shader companions for native Android maps.'
        with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as patched:
            for entry in original.infolist():
                if entry.filename == 'mod.json':
                    data = json.dumps(manifest, indent=2).encode()
                elif entry.filename == 'libVivify.so':
                    data = library.read_bytes()
                else:
                    data = original.read(entry)
                patched.writestr(entry.filename, data)
            patched.writestr('questlive-native-camera.patch', (root / 'assets/patches/vivify-native-spectator.patch').read_bytes())
            patched.writestr('questlive-Vivify-LICENSE.txt', (root / 'assets/licenses/Vivify-MIT.txt').read_bytes())
            patched.writestr('questlive-README.md', (root / 'assets/patches/README.md').read_bytes())
    with zipfile.ZipFile(output) as result:
        assert result.testzip() is None
    print(f'{output}: {output.stat().st_size} bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('source', 'library', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    package(args.source, args.library, args.output)
