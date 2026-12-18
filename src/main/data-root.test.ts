import { afterEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { resolveProjectDataDirectory } from './data-root.js';

const originalDataDirectory = process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY;

afterEach(() => {
  if (originalDataDirectory === undefined) delete process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY;
  else process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY = originalDataDirectory;
});

describe('shared project data directory', () => {
  it('uses the configured persistent root for all default SQLite services', () => {
    process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY = path.join('custom', 'persistent-data');
    expect(resolveProjectDataDirectory()).toBe(path.resolve('custom', 'persistent-data'));
  });

  it('retains the cwd data directory fallback outside the desktop app', () => {
    delete process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY;
    expect(resolveProjectDataDirectory()).toBe(path.resolve(process.cwd(), 'data'));
  });
});
