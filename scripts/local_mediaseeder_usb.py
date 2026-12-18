#!/usr/bin/env python3
"""One-device, app-Documents-only USB bridge for the local iPhone edition."""
import asyncio
import time
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.house_arrest import HouseArrestService
from pymobiledevice3.services.installation_proxy import InstallationProxyService
from pymobiledevice3.exceptions import AppNotInstalledError, PyMobileDevice3Exception

MAX_BYTES = 512 * 1024 * 1024
NAME = re.compile(r'^[A-Za-z0-9._-]{1,160}$')

def check_name(name):
    if not isinstance(name, str) or not NAME.fullmatch(name) or name in ('.', '..'):
        raise ValueError('Invalid MediaSeeder document name')
    return '/Documents/' + name

def check_request(q):
    if not isinstance(q, dict) or not re.fullmatch(r'[0-9a-f]{64}', q.get('sha256', '')):
        raise ValueError('Invalid import digest')
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', q.get('requestId', '')):
        raise ValueError('Invalid import request ID')
    if not re.fullmatch(r'e2e-[0-9a-f]{32}\.(mp4|mov|m4v)', q.get('fileName', '')):
        raise ValueError('Invalid import filename')
    check_name(q['fileName'])

DEFAULT_LOCAL_DEVICES = {
    '28524b0cfd99874281c1f9cc998870c9f4137c2c': (
        'com.himaksim.MediaSeeder.N78P6TQSJA',
        'com.himaksim.MediaSeeder',
    ),
}

def resolve_configured_target(config, req_udid, req_bundle):
    candidates = []
    if config.get('udid'):
        candidates.append((config.get('udid'), config.get('mediaSeederBundleId')))
    devices = config.get('devices')
    if isinstance(devices, dict):
        for entry in devices.values():
            if isinstance(entry, dict) and entry.get('udid'):
                candidates.append((entry.get('udid'), entry.get('mediaSeederBundleId')))
    if req_udid in DEFAULT_LOCAL_DEVICES:
        for default_bundle in DEFAULT_LOCAL_DEVICES[req_udid]:
            candidates.append((req_udid, default_bundle))
    for udid, bundle in candidates:
        if req_udid == udid and req_bundle == bundle:
            return udid, bundle
    raise ValueError('Device or MediaSeeder does not match local configuration')

def select_seeder(apps, configured):
    # Only the two supported app families, including re-signed builds with a team suffix.
    matches = [
        bid for bid, meta in apps.items()
        if re.fullmatch(r'com\.(?:himaksim|iphone11local)\.mediaseeder(?:[a-f0-9]{32})?(?:\.[a-z0-9]+)?', bid, re.I)
        and isinstance(meta, dict)
        and any(str(meta.get(k, '')).casefold() == 'mediaseeder'
                for k in ('CFBundleExecutable', 'CFBundleName', 'CFBundleDisplayName'))
    ]
    if configured in apps:
        raise ValueError('MediaSeeder установлен, но iOS не открыла Documents. Проверьте доступ к файлам приложения и разблокировку iPhone.')
    if len(matches) > 1:
        raise ValueError('Найдено несколько MediaSeeder. Укажите точный bundle ID выбранного iPhone.')
    if not matches:
        raise ValueError('На выбранном iPhone не найден MediaSeeder. Установите подписанное приложение с доступом к Documents.')
    return matches[0]

async def probe_documents(lockdown, bundle):
    async with await HouseArrestService.create(lockdown, bundle, documents_only=True) as afc:
        await afc.listdir('/Documents')

async def probe_seeder(lockdown, configured):
    try:
        await probe_documents(lockdown, configured)
        return configured
    except PyMobileDevice3Exception as exc:
        if not isinstance(exc, AppNotInstalledError) and 'InstallationLookupFailed' not in str(exc):
            raise
        async with InstallationProxyService(lockdown) as proxy:
            apps = await proxy.get_apps(application_type='Any')
        # System-installed builds can launch but iOS does not vend their Documents.
        canonical = 'com.himaksim.MediaSeeder'
        meta = apps.get(canonical, {})
        if (meta.get('ApplicationType') == 'System' and meta.get('CFBundleName') == 'MediaSeeder'
                and (configured == canonical or configured not in apps)):
            if configured != canonical:
                select_seeder(apps, configured)  # Reject ambiguous installations.
            return canonical, 'lan'
        selected = select_seeder(apps, configured)
        await probe_documents(lockdown, selected)
        return selected

async def archive_stale_request(afc, prior, names):
    # Keep both the old manifest and its video. Never displace a recent or unknown writer.
    try:
        check_request(prior)
    except ValueError as exc:
        raise ValueError('Another import request exists in MediaSeeder') from exc
    path = '/Documents/import-request.json'
    archive = 'interrupted-import-' + prior['requestId'] + '.json'
    if (archive in names or not prior['fileName'].startswith('e2e-' + prior['sha256'][:32] + '.')
            or prior['fileName'] not in names):
        raise ValueError('Another import request exists in MediaSeeder')
    modified = (await afc.stat(path))['st_mtime']
    if time.time() - modified.timestamp() < 7200:
        raise ValueError('Another import request exists in MediaSeeder')
    if json.loads(await afc.get_file_contents(path)) != prior or (await afc.stat(path))['st_mtime'] != modified:
        raise ValueError('MediaSeeder request changed during recovery')
    await afc.rename(path, check_name(archive))

async def check_seeder_launch(lockdown, bundle):
    # iOS 15 can expose Documents even when the app cannot be launched.
    from pymobiledevice3.services.dvt.instruments.dvt_provider import DvtProvider
    from pymobiledevice3.services.dvt.instruments.process_control import ProcessControl
    async with DvtProvider(lockdown) as dvt, ProcessControl(dvt) as control:
        pid = await control.launch(bundle_id=bundle, kill_existing=False)
        if not pid or pid <= 0:
            raise RuntimeError('No MediaSeeder process')


FILES_FOLDER = 'com.google.chrome.ios'

async def files_video(lockdown, req):
    q = req['request']
    check_request(q)
    ext = Path(q['fileName']).suffix
    name = 'Flow' + q['sha256'][:16] + ext
    path = check_name(name)
    async with await HouseArrestService.create(lockdown, FILES_FOLDER, documents_only=True) as afc:
        if req['operation'] == 'files_stage':
            source = Path(req['sourcePath'])
            if not source.is_file() or not 0 < source.stat().st_size <= MAX_BYTES or hashlib.sha256(source.read_bytes()).hexdigest() != q['sha256']:
                raise ValueError('Source checksum changed')
            if name in await afc.listdir('/Documents'):
                raise ValueError('Temporary file already exists')
            await afc.push(str(source), path)
        if hashlib.sha256(await afc.get_file_contents(path)).hexdigest() != q['sha256']:
            raise ValueError('Files video checksum mismatch')
        if req['operation'] == 'files_cleanup':
            await afc.rm_single(path)
        return {'name': name}

async def main(req):
    root = Path(os.environ['LOCALAPPDATA']) / 'Instagram Flow iPhone 11'
    config = json.loads((root / 'device-configuration.json').read_text(encoding='utf-8-sig'))
    target_udid, target_bundle = resolve_configured_target(config, req.get('udid'), req.get('bundleId'))
    lockdown = await create_using_usbmux(serial=target_udid)
    try:
        if req.get('operation') in ('files_stage', 'files_cleanup'):
            return await files_video(lockdown, req)
        if req.get('operation') == 'probe':
            bundle = await probe_seeder(lockdown, target_bundle)
            lan = isinstance(bundle, tuple)
            if lan:
                bundle = bundle[0]
            if req.get('checkLaunch') is True:
                try:
                    await asyncio.wait_for(check_seeder_launch(lockdown, bundle), timeout=12)
                except Exception as exc:
                    raise RuntimeError('MediaSeeder не запустился на iPhone. Откройте его вручную, проверьте подпись приложения и подключение USB. ' + str(exc)[:180]) from exc
            result = {'bundleId': bundle, 'udid': target_udid}
            if lan:
                result['transport'] = 'lan'
                if req.get('allowFiles') is True:
                    try:
                        await probe_documents(lockdown, FILES_FOLDER)
                        result['transport'] = 'files'
                    except PyMobileDevice3Exception:
                        pass
            return result
        async with await HouseArrestService.create(lockdown, target_bundle, documents_only=True) as afc:
            operation = req.get('operation')
            if operation == 'stage':
                q = req['request']; check_request(q)
                source = Path(req['sourcePath'])
                if not source.is_file() or not 0 < source.stat().st_size <= MAX_BYTES:
                    raise ValueError('Invalid video size')
                digest = hashlib.sha256()
                with source.open('rb') as stream:
                    for chunk in iter(lambda: stream.read(1024 * 1024), b''): digest.update(chunk)
                if digest.hexdigest() != q['sha256']: raise ValueError('Source checksum changed')
                names = await afc.listdir('/Documents')
                if 'import-request.json' in names:
                    prior = json.loads(await afc.get_file_contents('/Documents/import-request.json'))
                    if prior != q: await archive_stale_request(afc, prior, names)
                remote = check_name(q['fileName'])
                if q['fileName'] in names:
                    existing = await afc.get_file_contents(remote)
                    if hashlib.sha256(existing).hexdigest() != q['sha256']: raise ValueError('MediaSeeder video path already belongs to different content')
                else:
                    await afc.push(str(source), remote)
                if 'import-request.json' in await afc.listdir('/Documents'):
                    if json.loads(await afc.get_file_contents('/Documents/import-request.json')) != q:
                        raise ValueError('Another import request exists in MediaSeeder')
                await afc.set_file_contents('/Documents/import-request.json', json.dumps(q).encode('utf-8'))
                return {'staged': True}
            if operation == 'cleanup_import':
                q = req['request']; check_request(q)
                names = await afc.listdir('/Documents')
                if 'import-request.json' in names:
                    prior = json.loads(await afc.get_file_contents('/Documents/import-request.json'))
                    if prior != q: raise ValueError('Import request changed before cleanup')
                    await afc.rm_single('/Documents/import-request.json')
                    if q['fileName'] in names: await afc.rm_single(check_name(q['fileName']))
                return {'cleaned': True}
            name = req.get('name'); remote = check_name(name)
            if operation == 'read':
                data = await afc.get_file_contents(remote)
                if len(data) > MAX_BYTES: raise ValueError('MediaSeeder document too large')
                return {'data': base64.b64encode(data).decode('ascii')}
            if operation == 'write':
                data = base64.b64decode(req['data'], validate=True)
                if len(data) > MAX_BYTES: raise ValueError('MediaSeeder document too large')
                if name == 'export-request.json' and name in await afc.listdir('/Documents'):
                    old = await afc.get_file_contents(remote)
                    if old != data: raise ValueError('Another export request exists in MediaSeeder')
                await afc.set_file_contents(remote, data)
                return {'written': True}
            if operation == 'remove':
                names = await afc.listdir('/Documents')
                if name in names:
                    if name == 'export-request.json':
                        expected = base64.b64decode(req['expected'], validate=True)
                        if await afc.get_file_contents(remote) != expected: raise ValueError('Export request changed before cleanup')
                    await afc.rm_single(remote)
                return {'removed': True}
            raise ValueError('Invalid operation')
    finally:
        await lockdown.close()

if __name__ == '__main__':
    try:
        request = json.load(sys.stdin)
        result = asyncio.run(main(request))
        print(json.dumps(result, separators=(',', ':')))
    except Exception as exc:
        print(json.dumps({'error': str(exc)}, separators=(',', ':')))
        sys.exit(1)
