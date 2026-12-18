import http from 'node:http';
import fs from 'node:fs';

const targetUrl = process.argv[2] || 'http://192.168.137.165:9100';
const outFile = process.argv[3] || 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/live_phone_screen_1.png';

console.log(`Connecting to MJPEG stream at ${targetUrl}...`);

const req = http.get(targetUrl, (res) => {
  let chunks = [];
  let totalLen = 0;

  res.on('data', (chunk) => {
    chunks.push(chunk);
    totalLen += chunk.length;

    const buffer = Buffer.concat(chunks, totalLen);
    const startIdx = buffer.indexOf(Buffer.from([0xff, 0xd8]));
    if (startIdx !== -1) {
      const endIdx = buffer.indexOf(Buffer.from([0xff, 0xd9]), startIdx);
      if (endIdx !== -1) {
        const jpegBuffer = buffer.slice(startIdx, endIdx + 2);
        fs.writeFileSync(outFile, jpegBuffer);
        console.log(`Successfully captured JPEG frame (${jpegBuffer.length} bytes) -> ${outFile}`);
        req.destroy();
        process.exit(0);
      }
    }
  });

  res.on('error', (err) => {
    console.error('Stream error:', err);
    process.exit(1);
  });
});

req.on('error', (err) => {
  console.error('Request error:', err);
  process.exit(1);
});

setTimeout(() => {
  console.error('Timeout waiting for JPEG frame');
  req.destroy();
  process.exit(1);
}, 8000);
