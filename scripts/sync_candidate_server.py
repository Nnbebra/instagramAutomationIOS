import paramiko, pathlib, os, hashlib, json

host = 'goldenhand.cc.cd'
user = 'manavoid228'
key = str(pathlib.Path.home() / '.ssh' / 'id_ed25519')

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(hostname=host, port=2222, username=user, key_filename=key, timeout=10)

candidate_dir = "/home/manavoid228/releases/video-identity-20261112-candidate"
base_val = "/home/manavoid228/releases/video-identity-20261108-validation-03"

cmd_prep = f"""set -eu
if [ ! -d "{candidate_dir}" ]; then
    echo "Creating candidate directory from validation-03..."
    cp -a "{base_val}" "{candidate_dir}"
else
    echo "Candidate directory already exists."
fi
"""

stdin, stdout, stderr = client.exec_command(cmd_prep, timeout=120)
print(stdout.read().decode())
err = stderr.read().decode()
if err: print('STDERR:', err)

sftp = client.open_sftp()

def sync_dir(local_dir, remote_dir):
    print(f"Syncing {local_dir} -> {remote_dir}...")
    for root, dirs, files in os.walk(local_dir):
        rel_root = os.path.relpath(root, local_dir).replace('\\', '/')
        cur_remote_dir = remote_dir if rel_root == '.' else f"{remote_dir}/{rel_root}"
        try:
            sftp.stat(cur_remote_dir)
        except IOError:
            sftp.mkdir(cur_remote_dir)
        for f in files:
            local_path = os.path.join(root, f)
            remote_path = f"{cur_remote_dir}/{f}"
            
            # Check sha256 before uploading
            need_upload = True
            try:
                rstat = sftp.stat(remote_path)
                if rstat.st_size == os.path.getsize(local_path):
                    # quick compare size first, if same size let's upload only if content differs
                    with sftp.open(remote_path, 'rb') as rfp:
                        rdata = rfp.read()
                    with open(local_path, 'rb') as lfp:
                        ldata = lfp.read()
                    if rdata == ldata:
                        need_upload = False
            except Exception:
                need_upload = True
            
            if need_upload:
                sftp.put(local_path, remote_path)
                print(f"  Uploaded {rel_root}/{f}")

sync_dir("src", f"{candidate_dir}/src")
# Also sync package.json, package-lock.json, vitest.config.ts, tsconfig*.json
for root_file in ["package.json", "vitest.config.ts", "electron.vite.config.ts", "tsconfig.json", "tsconfig.node.json", "tsconfig.web.json"]:
    if os.path.exists(root_file):
        sftp.put(root_file, f"{candidate_dir}/{root_file}")
        print(f"Uploaded root file {root_file}")

sftp.close()
print("Candidate sync complete!")
client.close()
