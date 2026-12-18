import fs from 'node:fs';

const sid = fs.readFileSync('/tmp/wda-session.txt', 'utf8').trim();
const res = await (await fetch(`http://127.0.0.1:8100/session/${sid}/wda/touch/perform`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    actions: [
      { action: 'tap', options: { x: 207, y: 265 } },
    ],
  }),
})).json();
console.log('/wda/touch/perform tap ->', res);
