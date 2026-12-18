/// <reference types="vite/client" />

import type { TestStandApi } from '../../preload/index.js';

declare global {
  interface Window {
    testStand: TestStandApi;
  }
}

export {};
