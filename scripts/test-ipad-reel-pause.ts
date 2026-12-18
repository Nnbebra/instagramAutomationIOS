import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DirectWdaDriver } from './live-ipad-profile-inventory-direct.js';
import { readInstagramReelPlayer, fingerprintInstagramReelFrame } from '../src/main/instagram-reel-player.js';
import { computeHammingDistance } from '../src/main/video-visual-fingerprint.js';

async function main() {
  const driver = await DirectWdaDriver.create('http://192.168.1.39:8100', 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a');
  try {
    const src = await driver.getPageSource();
    let player = readInstagramReelPlayer(src);
    if (!player) {
      console.log('Not in Reel player, tapping thumbnail...');
      const cell = await driver.$('~media-thumbnail-cell');
      if (await cell.isDisplayed()) {
        await cell.click();
        await driver.pause(2000);
      }
      player = readInstagramReelPlayer(await driver.getPageSource());
    }
    if (!player) {
      console.log('Could not find Reel player!');
      return;
    }
    console.log('Found Reel player:', JSON.stringify(player));
    const pauseX = player.video.x + Math.floor(player.video.width / 2);
    const pauseY = player.video.y + Math.floor(player.video.height / 2);
    console.log(`Tapping at pause coordinate: x=${pauseX}, y=${pauseY}`);

    const shot1 = Buffer.from(await driver.takeScreenshot(), 'base64');
    const player1 = readInstagramReelPlayer(await driver.getPageSource());
    console.log(`Before tap playbackPercent: ${player1?.playbackPercent}%`);

    await driver.execute('mobile: tap', { x: pauseX, y: pauseY, duration: 0.15 });
    await driver.pause(1000);

    const shot2 = Buffer.from(await driver.takeScreenshot(), 'base64');
    const player2 = readInstagramReelPlayer(await driver.getPageSource());
    console.log(`After tap playbackPercent: ${player2?.playbackPercent}%`);

    await driver.pause(1000);
    const shot3 = Buffer.from(await driver.takeScreenshot(), 'base64');
    const player3 = readInstagramReelPlayer(await driver.getPageSource());
    console.log(`After 1s playbackPercent: ${player3?.playbackPercent}%`);

    if (player2 && player3) {
      const f2 = fingerprintInstagramReelFrame(player2, shot2, 0);
      const f3 = fingerprintInstagramReelFrame(player3, shot3, 0);
      const d = computeHammingDistance(f2.pHash!, f3.pHash!);
      const dsq = computeHammingDistance(f2.squarePHash!, f3.squarePHash!);
      console.log(`Hamming distance between shot2 and shot3: pHash=${d}, squarePHash=${dsq}`);
    }
  } finally {
    await driver.deleteSession();
  }
}

main().catch(console.error);
