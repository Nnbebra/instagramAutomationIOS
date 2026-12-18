"""Package the locally built Theos executable for installation by TrollStore."""

from hashlib import sha256
from pathlib import Path
import plistlib
import zipfile


root = Path(__file__).resolve().parent
binary = root / '.theos/obj/MediaSeeder.app/MediaSeeder'
if not binary.is_file():
    raise SystemExit(f'Theos executable is missing: {binary}')
with (root / 'Info.plist').open('rb') as file:
    info = plistlib.load(file)
info.update({
    'CFBundleIdentifier': 'com.himaksim.MediaSeeder',
    'CFBundleExecutable': 'MediaSeeder',
    'CFBundleName': 'MediaSeeder',
    'CFBundlePackageType': 'APPL',
    'CFBundleVersion': '10',
    'CFBundleShortVersionString': '1.10',
    'MinimumOSVersion': '15.0',
    'UIDeviceFamily': [1, 2],
    'UILaunchScreen': {},
})
output = root / 'build/MediaSeeder.ipa'
output.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    archive.write(binary, 'Payload/MediaSeeder.app/MediaSeeder')
    archive.writestr('Payload/MediaSeeder.app/Info.plist', plistlib.dumps(info))
print(f'{output} SHA256={sha256(output.read_bytes()).hexdigest()}')
