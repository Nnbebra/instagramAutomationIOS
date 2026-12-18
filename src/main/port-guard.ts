import { execFileSync } from 'node:child_process';

/**
 * Safely kills processes listening on or holding a specific TCP port,
 * strictly excluding the current Node.js process and its parent process.
 * Prevents self-inflicted SIGKILL (exit code 137) when Node.js has open client sockets.
 */
export function safeFreePort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return;
  const excluded = new Set([process.pid, process.ppid]);
  let pids: number[] = [];

  if (process.platform === 'win32') {
    try {
      const output = execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], {
        windowsHide: true,
        timeout: 3_000,
        encoding: 'utf8',
      });
      pids = output.split(/\r?\n/u).flatMap(line => {
        const columns = line.trim().split(/\s+/u);
        if (columns[0]?.toUpperCase() !== 'TCP' || columns[3]?.toUpperCase() !== 'LISTENING') return [];
        const localPort = Number(columns[1]?.slice(columns[1]?.lastIndexOf(':') + 1));
        const pid = Number(columns[4]);
        return localPort === port && Number.isInteger(pid) && pid > 0 && !excluded.has(pid) ? [pid] : [];
      });
    } catch {
      return;
    }
    for (const pid of new Set(pids)) {
      try { execFileSync('taskkill.exe', ['/PID', String(pid), '/F'], { windowsHide: true, timeout: 2_000, stdio: 'ignore' }); } catch {}
    }
    return;
  }

  try {
    const output = execFileSync('lsof', ['-nP', '-tiTCP:' + String(port), '-sTCP:LISTEN'], {
      timeout: 3_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    pids = output.split(/\s+/u)
      .map(value => Number(value.trim()))
      .filter(pid => Number.isInteger(pid) && pid > 0 && !excluded.has(pid));
  } catch {
    return;
  }

  // Only signal processes that actually LISTEN on this exact port. Never use
  // command-line-wide pkill/pgrep patterns: another device's WDA relay or an
  // unrelated Appium instance may share the same process name.
  for (const pid of new Set(pids)) {
    try { execFileSync('kill', ['-TERM', String(pid)], { timeout: 1_000, stdio: 'ignore' }); } catch {}
  }
}
