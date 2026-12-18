import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TARGET_PORT = 8100;
const LOCAL_PORT = 8100;

function getTargetHost() {
  try {
    const p = path.join(process.cwd(), 'data', 'device-network.json');
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (data.host) return data.host;
    }
  } catch {}
  return '192.168.137.165';
}

const targetHost = process.argv[2] || getTargetHost();

console.log(`[WDA-Proxy] Target Host: ${targetHost}:${TARGET_PORT}`);

// Free port 8100 first
try {
  execSync(
    `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${LOCAL_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { if ($_ -and $_ -ne ${process.pid}) { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue } }"`,
    { windowsHide: true }
  );
} catch {}

const server = net.createServer((clientSocket) => {
  clientSocket.setNoDelay(true);
  clientSocket.setKeepAlive(true, 3000);

  const targetSocket = net.createConnection({ host: targetHost, port: TARGET_PORT }, () => {});
  targetSocket.setNoDelay(true);
  targetSocket.setKeepAlive(true, 3000);

  clientSocket.pipe(targetSocket);
  targetSocket.pipe(clientSocket);

  clientSocket.on('error', () => {
    targetSocket.destroy();
  });
  targetSocket.on('error', () => {
    clientSocket.destroy();
  });

  clientSocket.on('close', () => {
    targetSocket.destroy();
  });
  targetSocket.on('close', () => {
    clientSocket.destroy();
  });
});

server.listen(LOCAL_PORT, '127.0.0.1', () => {
  console.log(`[WDA-Proxy] Listening on 127.0.0.1:${LOCAL_PORT} -> ${targetHost}:${TARGET_PORT}`);
});

server.on('error', (err) => {
  console.error('[WDA-Proxy] Server error:', err);
  process.exit(1);
});
