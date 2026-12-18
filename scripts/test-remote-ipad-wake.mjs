import { execSync } from 'node:child_process';

const script = `
async function dismissPicker() {
  const wda = 'http://127.0.0.1:8101';
  const sess = await fetch(wda + '/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ capabilities: { alwaysMatch: { platformName: 'iOS', udid: 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a' } } })
  }).then(r => r.json());
  const sid = sess.sessionId || sess.value?.sessionId;
  if (!sid) return;

  const closeEl = await fetch(wda + '/session/' + sid + '/element', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: 'accessibility id', value: 'gallery-close-button' })
  }).then(r => r.json());
  const elId = closeEl.value?.ELEMENT || closeEl.value?.['element-6066-11e4-a52e-4f735466cecf'];
  if (elId) {
    console.log('Clicking gallery-close-button...');
    await fetch(wda + '/session/' + sid + '/element/' + elId + '/click', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  } else {
    console.log('gallery-close-button not found by ID, trying close button label...');
    const closeBtn2 = await fetch(wda + '/session/' + sid + '/element', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ using: 'predicate string', value: 'label == "Закрыть галерею" OR label == "Закрыть"' })
    }).then(r => r.json());
    const elId2 = closeBtn2.value?.ELEMENT || closeBtn2.value?.['element-6066-11e4-a52e-4f735466cecf'];
    if (elId2) {
      await fetch(wda + '/session/' + sid + '/element/' + elId2 + '/click', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    }
  }

  await new Promise(r => setTimeout(r, 1200));

  // Check where we are
  const src = await fetch(wda + '/session/' + sid + '/source').then(r => r.json());
  const xml = src.value || '';
  const isProfile = xml.includes('user-switch-title-button') || xml.includes('gloomycod13166');
  console.log('After dismiss, isProfile visible:', isProfile);

  await fetch(wda + '/session/' + sid, { method: 'DELETE' });
}
dismissPicker().catch(e => console.error(e));
`;

const b64 = Buffer.from(script).toString('base64');
const cmd = `ssh -p 2222 manavoid228@goldenhand.cc.cd "echo ${b64} | base64 -d | node"`;
try {
  const out = execSync(cmd, { encoding: 'utf8', timeout: 30000 });
  console.log('OUTPUT:\n', out);
} catch (e) {
  console.error('EXEC ERROR:\n', e.stdout || e.message);
}
