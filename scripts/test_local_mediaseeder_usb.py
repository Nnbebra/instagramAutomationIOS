import hashlib
from datetime import datetime, timedelta
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, AsyncMock

spec = importlib.util.spec_from_file_location('local_mediaseeder_usb', Path(__file__).with_name('local_mediaseeder_usb.py'))
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

class Device:
    async def close(self): pass

class FakeAfc:
    def __init__(self): self.files = {}
    async def __aenter__(self): return self
    async def __aexit__(self, *args): pass
    async def listdir(self, directory): return [x.removeprefix('/Documents/') for x in self.files]
    async def get_file_contents(self, path): return self.files[path]
    async def set_file_contents(self, path, data): self.files[path] = data
    async def push(self, source, destination): self.files[destination] = Path(source).read_bytes()
    async def rm_single(self, path): del self.files[path]

class BridgeSafety(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.base = Path(tempfile.mkdtemp(prefix='iphone11-usb-test-'))
        self.root = self.base / 'Instagram Flow iPhone 11'; self.root.mkdir()
        (self.root / 'device-configuration.json').write_text(json.dumps({'udid':'device-a','mediaSeederBundleId':'com.test'}))
        self.source = self.base / 'video.mp4'; self.source.write_bytes(b'synthetic-video')
        digest = hashlib.sha256(self.source.read_bytes()).hexdigest()
        self.request = {'requestId':'12345678-1234-5123-8123-123456789abc','fileName':'e2e-'+digest[:32]+'.mp4','sha256':digest}
        self.afc = FakeAfc(); self.env = patch.dict(os.environ, {'LOCALAPPDATA':str(self.base)}); self.env.start()
        self.lockdown = patch.object(bridge, 'create_using_usbmux', return_value=Device()); self.lockdown.start()
        self.house = patch.object(bridge.HouseArrestService, 'create', return_value=self.afc); self.house.start()
    async def asyncTearDown(self):
        self.house.stop(); self.lockdown.stop(); self.env.stop()
        self.source.unlink(); (self.root / 'device-configuration.json').unlink(); self.root.rmdir(); self.base.rmdir()
    def payload(self, operation, **kwargs): return {'operation':operation,'udid':'device-a','bundleId':'com.test',**kwargs}
    async def test_probe_resolves_resigned_app_only_after_access_check(self):
        new = 'com.himaksim.MediaSeeder.N78P6TQSJA'
        with patch.object(bridge, 'InstallationProxyService') as proxy, patch.object(
            bridge, 'probe_documents', new=AsyncMock(side_effect=[bridge.AppNotInstalledError('missing'), None])
        ) as probe:
            proxy.return_value.__aenter__.return_value.get_apps = AsyncMock(return_value={
                new: {'CFBundleDisplayName':'MediaSeeder'}, 'com.other.MediaSeeder': {'CFBundleDisplayName':'MediaSeeder'}
            })
            result = await bridge.main(self.payload('probe'))
            self.assertEqual(result, {'udid':'device-a', 'bundleId':new})
            self.assertEqual([call.args[1] for call in probe.await_args_list], ['com.test', new])
            self.assertEqual(self.afc.files, {})

    async def test_probe_avoids_guessing_or_switching_devices(self):
        meta = {'CFBundleName':'MediaSeeder'}
        for apps in [{}, {'com.himaksim.MediaSeeder.A':meta,'com.himaksim.MediaSeeder.B':meta},
                     {'com.test':meta}, {'com.himaksim.MediaSeeder.A':{'CFBundleName':'Other'}}]:
            with self.assertRaises(ValueError):
                bridge.select_seeder(apps, 'com.test')
        with self.assertRaises(ValueError):
            await bridge.main(self.payload('probe', udid='device-b'))

    async def test_stage_and_cleanup_only_own_files(self):
        self.afc.files['/Documents/unrelated.txt'] = b'keep'
        await bridge.main(self.payload('stage', sourcePath=str(self.source), request=self.request))
        self.assertEqual(self.afc.files['/Documents/'+self.request['fileName']], self.source.read_bytes())
        await bridge.main(self.payload('cleanup_import', request=self.request))
        self.assertEqual(self.afc.files, {'/Documents/unrelated.txt': b'keep'})
    async def test_files_copy_never_overwrites_or_removes_changed_bytes(self):
        stage = self.payload('files_stage', request=self.request, sourcePath=str(self.source))
        cleanup = self.payload('files_cleanup', request=self.request)
        name = (await bridge.main(stage))['name']
        path = '/Documents/' + name
        self.assertEqual(self.afc.files[path], self.source.read_bytes())
        with self.assertRaisesRegex(ValueError, 'already exists'):
            await bridge.main(stage)
        self.afc.files[path] = b'changed'
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
            await bridge.main(cleanup)
        self.assertEqual(self.afc.files[path], b'changed')
        self.afc.files[path] = self.source.read_bytes()
        await bridge.main(cleanup)
        self.assertNotIn(path, self.afc.files)

    async def test_system_seeder_after_bundle_update_can_use_files(self):
        bid = 'com.himaksim.MediaSeeder'
        with patch.object(bridge, 'InstallationProxyService') as proxy, patch.object(
            bridge, 'probe_documents', side_effect=[bridge.PyMobileDevice3Exception('InstallationLookupFailed'), None]
        ):
            proxy.return_value.__aenter__.return_value.get_apps = AsyncMock(return_value={
                bid: {'CFBundleName':'MediaSeeder', 'ApplicationType':'System'}
            })
            result = await bridge.main(self.payload('probe', allowFiles=True))
            self.assertEqual(result['transport'], 'files')

    async def test_system_seeder_without_documents_uses_lan(self):
        bid = 'com.himaksim.MediaSeeder'
        with patch.object(bridge, 'InstallationProxyService') as proxy, patch.object(
            bridge, 'probe_documents', side_effect=bridge.AppNotInstalledError('missing')
        ), patch.object(bridge, 'check_seeder_launch') as launch:
            proxy.return_value.__aenter__.return_value.get_apps = AsyncMock(return_value={
                bid: {'CFBundleName':'MediaSeeder', 'ApplicationType':'System'}
            })
            result = await bridge.main(self.payload('probe', checkLaunch=True))
            self.assertEqual(result, {'bundleId':bid, 'udid':'device-a', 'transport':'lan'})
            launch.assert_awaited_once()
            self.assertEqual(launch.await_args.args[1], bid)

    async def test_readable_documents_do_not_prove_a_valid_launch(self):
        with patch.object(bridge, 'check_seeder_launch', side_effect=RuntimeError('No PID')) as launch:
            await bridge.main(self.payload('probe'))
            launch.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, 'No PID'):
                await bridge.main(self.payload('probe', checkLaunch=True))
            launch.assert_awaited_once()
            self.assertEqual(self.afc.files, {})

    async def test_archive_only_stale_valid_request_and_preserve_video(self):
        manifest = '/Documents/import-request.json'
        old = dict(self.request, requestId='01234567-1234-5123-8123-123456789abc')
        self.afc.files[manifest] = json.dumps(old).encode()
        video = '/Documents/' + old['fileName']
        self.afc.files[video] = self.source.read_bytes()
        self.afc.stat = AsyncMock(return_value={'st_mtime': datetime.now()})
        self.afc.rename = AsyncMock(side_effect=lambda src, dst: self.afc.files.update({dst: self.afc.files.pop(src)}))
        payload = self.payload('stage', sourcePath=str(self.source), request=self.request)
        with self.assertRaisesRegex(ValueError, 'Another import'):
            await bridge.main(payload)
        self.afc.rename.assert_not_called()
        self.afc.stat.return_value = {'st_mtime': datetime.now() - timedelta(hours=3)}
        await bridge.main(payload)
        self.assertEqual(json.loads(self.afc.files[manifest]), self.request)
        self.assertEqual(json.loads(self.afc.files['/Documents/interrupted-import-' + old['requestId'] + '.json']), old)
        self.assertEqual(self.afc.files[video], self.source.read_bytes())

    async def test_refuses_other_request_and_changed_source(self):
        self.afc.files['/Documents/import-request.json'] = b'{"requestId":"other"}'
        with self.assertRaisesRegex(ValueError, 'Another import'):
            await bridge.main(self.payload('stage', sourcePath=str(self.source), request=self.request))
        self.assertEqual(self.afc.files['/Documents/import-request.json'], b'{"requestId":"other"}')
        self.afc.files.clear(); self.source.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'checksum'):
            await bridge.main(self.payload('stage', sourcePath=str(self.source), request=self.request))
        self.assertFalse(self.afc.files)
    async def test_refuses_wrong_device_and_path_traversal(self):
        with self.assertRaisesRegex(ValueError, 'does not match'):
            await bridge.main({'operation':'read','udid':'other','bundleId':'com.test','name':'x'})
        with self.assertRaisesRegex(ValueError, 'document name'):
            await bridge.main(self.payload('read',name='../other'))

    async def test_accepts_secondary_fleet_device(self):
        (self.root / 'device-configuration.json').write_text(json.dumps({
            'udid': 'device-a',
            'mediaSeederBundleId': 'com.test',
            'devices': {
                'iphone-7-plus': {'udid': 'device-b', 'mediaSeederBundleId': 'com.himaksim.MediaSeeder'},
            },
        }))
        self.afc.files['/Documents/ok.txt'] = b'hello'
        res = await bridge.main({'operation': 'read', 'udid': 'device-b', 'bundleId': 'com.himaksim.MediaSeeder', 'name': 'ok.txt'})
        self.assertEqual(res, {'data': 'aGVsbG8='})

if __name__ == '__main__': unittest.main()
