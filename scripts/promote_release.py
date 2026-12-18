import paramiko, pathlib

host = 'goldenhand.cc.cd'
user = 'manavoid228'
key = str(pathlib.Path.home() / '.ssh' / 'id_ed25519')

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(hostname=host, port=2222, username=user, key_filename=key, timeout=10)

cmd = """set -eu
printf '=== STOPPING PROJECT SERVICE ===\\n'
sudo -n systemctl stop instagram-automation.service

printf '=== VERIFYING PREVIOUS PROCESS GONE ===\\n'
sleep 1
pgrep -f "tsx src/main/server.ts" || echo "No old server process running."

printf '=== ATOMICALLY SWITCHING SYMLINKS ===\\n'
ln -sfn /home/manavoid228/releases/video-identity-20261112-candidate/src /home/manavoid228/traficAutomationSoftware/src
ln -sfn /home/manavoid228/releases/video-identity-20261112-candidate/scripts /home/manavoid228/traficAutomationSoftware/scripts

printf '=== CURRENT SYMLINKS ===\\n'
ls -la /home/manavoid228/traficAutomationSoftware | grep -E ' -> '

printf '=== STARTING PROJECT SERVICE WITH NEW RELEASE ===\\n'
sudo -n systemctl start instagram-automation.service

printf '=== WAITING FOR STARTUP AND VERIFYING SERVICE STATUS ===\\n'
sleep 4
systemctl status instagram-automation.service --no-pager | head -n 25

printf '=== HEALTH CHECK ===\\n'
curl -s --max-time 5 http://127.0.0.1:8180/health || echo "Health check failed!"
printf '\\n'
"""

stdin, stdout, stderr = client.exec_command(cmd, timeout=60)
print(stdout.read().decode('utf-8', errors='replace'))
err = stderr.read().decode('utf-8', errors='replace')
if err: print('STDERR:', err)
print("Exit code:", stdout.channel.recv_exit_status())
client.close()
