import { describe, expect, it } from 'vitest';
import { safeFreePort } from './port-guard.js';

describe('safeFreePort', () => {
  it('does not throw when freeing a random port', () => {
    expect(() => safeFreePort(59999)).not.toThrow();
  });
});
