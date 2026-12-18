import fs from 'node:fs';
import path from 'node:path';

const cjsCode = `'use strict';

function pLimit(concurrency) {
  if (typeof concurrency === 'object' && concurrency !== null) {
    concurrency = concurrency.concurrency;
  }
  if (!((Number.isInteger(concurrency) || concurrency === Infinity) && concurrency > 0)) {
    throw new TypeError('Expected \`concurrency\` to be a number from 1 and up');
  }

  const queue = [];
  let activeCount = 0;

  const next = () => {
    activeCount--;
    if (queue.length > 0) {
      const item = queue.shift();
      item();
    }
  };

  const run = async (fn, resolve, reject, args) => {
    activeCount++;
    try {
      const result = await fn(...args);
      resolve(result);
    } catch (err) {
      reject(err);
    } finally {
      next();
    }
  };

  const generator = (fn, ...args) =>
    new Promise((resolve, reject) => {
      const task = () => run(fn, resolve, reject, args);
      if (activeCount < concurrency) {
        task();
      } else {
        queue.push(task);
      }
    });

  Object.defineProperties(generator, {
    activeCount: { get: () => activeCount },
    pendingCount: { get: () => queue.length },
    clearQueue: {
      value: () => {
        queue.length = 0;
      },
    },
  });

  return generator;
}

function limitFunction(fn, options) {
  const concurrency = typeof options === 'number' ? options : options?.concurrency ?? 1;
  const limit = pLimit(concurrency);
  return (...args) => limit(() => fn(...args));
}

pLimit.default = pLimit;
pLimit.pLimit = pLimit;
pLimit.limitFunction = limitFunction;

module.exports = pLimit;
`;

const dirs = [
  path.resolve('node_modules/p-limit'),
  path.resolve('node_modules/appium-xcuitest-driver/node_modules/p-limit'),
];

for (const dir of dirs) {
  if (!fs.existsSync(dir)) continue;

  const cjsPath = path.join(dir, 'index.cjs');
  fs.writeFileSync(cjsPath, cjsCode, 'utf8');

  const pkgPath = path.join(dir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.main = './index.cjs';
  pkg.exports = {
    import: './index.js',
    require: './index.cjs',
    default: './index.js',
  };
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');
  console.log(`[Patched] ${dir}`);
}

console.log('Testing Appium driver list...');
