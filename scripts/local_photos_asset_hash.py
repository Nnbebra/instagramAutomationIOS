#!/usr/bin/env python3
"""Hash the exact Photos asset through the configured iPhone's USB connection."""
import asyncio
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
from pathlib import Path
from pymobiledevice3.lockdown import create_using_usbmux
from pymobiledevice3.services.afc import AfcService


def signature(info):
    return (info.get('st_size'), info.get('st_mtime'))


ALLOWED_PRESET_UDIDS = {'28524b0cfd99874281c1f9cc998870c9f4137c2c'}

def resolve_configured_udid(config, req_udid):
    udids = set()
    if config.get('udid'):
        udids.add(config.get('udid'))
    devices = config.get('devices')
    if isinstance(devices, dict):
        for entry in devices.values():
            if isinstance(entry, dict) and entry.get('udid'):
                udids.add(entry.get('udid'))
    udids.update(ALLOWED_PRESET_UDIDS)
    if req_udid not in udids:
        raise ValueError('The connected iPhone does not match local configuration')
    return req_udid

async def main(request):
    root = Path(os.environ['LOCALAPPDATA']) / 'Instagram Flow iPhone 11'
    config = json.loads((root / 'device-configuration.json').read_text(encoding='utf-8-sig'))
    target_udid = resolve_configured_udid(config, request.get('udid'))
    asset_id = request.get('assetId', '')
    match = re.fullmatch(r'([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})/L0/001', asset_id)
    newest = request.get('operation') == 'newest_video'
    if not newest and not match:
        raise ValueError('Unsupported Photos asset identifier')
    lockdown = await create_using_usbmux(serial=target_udid)
    try:
        async with AfcService(lockdown) as afc:
            db_path = '/PhotoData/Photos.sqlite'
            wal_path = db_path + '-wal'
            with tempfile.TemporaryDirectory(prefix='instagram-flow-photo-index-') as tmp:
                local_db = Path(tmp) / 'Photos.sqlite'
                for _ in range(3):
                    before = (signature(await afc.stat(db_path)), signature(await afc.stat(wal_path)))
                    local_db.write_bytes(await afc.get_file_contents(db_path))
                    Path(str(local_db) + '-wal').write_bytes(await afc.get_file_contents(wal_path))
                    after = (signature(await afc.stat(db_path)), signature(await afc.stat(wal_path)))
                    if before == after:
                        break
                else:
                    raise ValueError('The Photos index changed while it was read')
                conn = sqlite3.connect(f'file:{local_db.as_posix()}?mode=ro', uri=True)
                try:
                    if newest:
                        row = conn.execute('SELECT Z_PK,ZUUID FROM ZASSET WHERE ZKIND=1 AND ZTRASHEDSTATE=0 ORDER BY Z_PK DESC LIMIT 1').fetchone()
                        return {'index': row[0], 'assetId': row[1] + '/L0/001'} if row else {'index': 0, 'assetId': ''}
                    rows = conn.execute('SELECT ZDIRECTORY, ZFILENAME FROM ZASSET WHERE ZUUID=?', (match.group(1).upper(),)).fetchall()
                finally:
                    conn.close()
            if len(rows) != 1:
                raise ValueError('The Photos asset does not have a unique original file')
            directory, filename = rows[0]
            if not isinstance(directory, str) or not re.fullmatch(r'DCIM/[A-Za-z0-9_-]+', directory):
                raise ValueError('The Photos asset directory is unsupported')
            if not isinstance(filename, str) or not re.fullmatch(r'[A-Za-z0-9_-]+\.(?:MOV|MP4|M4V|mov|mp4|m4v)', filename):
                raise ValueError('The Photos asset filename is unsupported')
            path = '/' + directory + '/' + filename
            file_before = signature(await afc.stat(path))
            handle = await afc.fopen(path, 'r')
            digest = hashlib.sha256()
            size = 0
            try:
                while True:
                    chunk = await afc.fread(handle, 1024 * 1024)
                    if not chunk:
                        break
                    size += len(chunk)
                    digest.update(chunk)
            finally:
                await afc.fclose(handle)
            if file_before != signature(await afc.stat(path)) or size != int(file_before[0]):
                raise ValueError('The Photos resource changed while it was read')
            return {'sha256': digest.hexdigest(), 'size': size}
    finally:
        await lockdown.close()


if __name__ == '__main__':
    try:
        print(json.dumps(asyncio.run(main(json.load(sys.stdin))), separators=(',', ':')))
    except Exception as error:
        print(json.dumps({'error': str(error)}, separators=(',', ':')))
        sys.exit(1)
