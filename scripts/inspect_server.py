import paramiko, pathlib

host = 'goldenhand.cc.cd'
user = 'manavoid228'
key = str(pathlib.Path.home() / '.ssh' / 'id_ed25519')

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(hostname=host, port=2222, username=user, key_filename=key, timeout=10)

remote_script = """import os, hashlib

def get_hashes(directory):
    hashes = {}
    for root, dirs, files in os.walk(directory):
        for f in files:
            p = os.path.join(root, f)
            rel = os.path.relpath(p, directory).replace('\\\\', '/')
            h = hashlib.sha256()
            with open(p, 'rb') as fp:
                for chunk in iter(lambda: fp.read(65536), b''):
                    h.update(chunk)
            hashes[rel] = h.hexdigest()
    return hashes

h_val3 = get_hashes("/home/manavoid228/releases/video-identity-20261108-validation-03/src")
import json
print("SERVER_SRC_HASHES_JSON:" + json.dumps(h_val3))
"""

remote_script = """import sqlite3

conn = sqlite3.connect('/home/manavoid228/traficAutomationSoftware/data/recap_analytics.sqlite')
print('quick_check:', conn.execute('PRAGMA quick_check').fetchall())
tables = [r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
print('Has publication_projection_outbox:', 'publication_projection_outbox' in tables)
print('Has video_vault_schema_migrations:', 'video_vault_schema_migrations' in tables)
if 'video_vault_schema_migrations' in tables:
    print('migrations:', conn.execute('SELECT version, name FROM video_vault_schema_migrations ORDER BY version').fetchall())
"""

import base64
b64 = base64.b64encode(remote_script.encode()).decode()
cmd = f'python3 -c "import base64; exec(base64.b64decode(\'{b64}\').decode())"'


stdin, stdout, stderr = client.exec_command(cmd, timeout=180)
out = stdout.read().decode('utf-8', errors='replace')
err = stderr.read().decode('utf-8', errors='replace')
print(out)
if err: print('STDERR:', err)
print("Exit code:", stdout.channel.recv_exit_status())
client.close()
