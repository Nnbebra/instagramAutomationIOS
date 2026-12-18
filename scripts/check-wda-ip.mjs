async function check() {
  const ip = '192.168.137.165';
  console.log(`Checking http://${ip}:8100/status...`);
  try {
    const res = await fetch(`http://${ip}:8100/status`, { signal: AbortSignal.timeout(2000) });
    const json = await res.json();
    console.log('Status response:', json);
  } catch (e) {
    console.log(`Failed to reach ${ip}:8100: ${e.message}`);
  }
}
check();
