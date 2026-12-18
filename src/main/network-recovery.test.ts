import { describe, expect, it, vi } from 'vitest';
import { isDeadSessionError, isRecoverableAutomationError, waitForServiceRecovery } from './network-recovery.js';

describe('network recovery', () => {
  it('polls until a disconnected service becomes ready', async () => {
    const states = [false, false, true];
    const probe = vi.fn(async () => states.shift() ?? true);
    const sleep = vi.fn(async () => undefined);
    await expect(waitForServiceRecovery(probe, { timeoutMs: 1_000, intervalMs: 10 }, sleep))
      .resolves.toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('classifies only transport/session failures as recoverable', () => {
    expect(isRecoverableAutomationError(new Error('socket hang up'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('invalid session id'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('Session does not exist when running "actions" with method "POST"'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('Could not proxy command to remote server'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('WDA завис'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('Request timed out'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('WebDriverAgent is not running'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('502 Bad Gateway'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('device disconnected'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('connect ECONNREFUSED 127.0.0.1:8100'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('устройство не найдено'))).toBe(true);
    expect(isRecoverableAutomationError(new Error('Like selector was not found'))).toBe(false);
    expect(isRecoverableAutomationError(new Error('element ("~next") still not displayed after 5000ms: waitUntil condition timed out'))).toBe(false);
    expect(isRecoverableAutomationError(new Error('element ("~cell") still not existing after 3000ms'))).toBe(false);
  });

  it('classifies dead/terminated sessions specifically with isDeadSessionError', () => {
    expect(isDeadSessionError(new Error('WebDriverError: Session does not exist when running "actions" with method "POST"'))).toBe(true);
    expect(isDeadSessionError(new Error('invalid session id'))).toBe(true);
    expect(isDeadSessionError(new Error('A session is either terminated or not started'))).toBe(true);
    expect(isDeadSessionError(new Error('NoSuchDriverError: A session is either terminated or not started'))).toBe(true);
    expect(isDeadSessionError(new Error('UND_ERR_CLOSED'))).toBe(true);
    expect(isDeadSessionError(new Error('зомби-сессия'))).toBe(true);
    expect(isDeadSessionError(new Error('connect ECONNREFUSED 127.0.0.1:8100'))).toBe(false);
    expect(isDeadSessionError(new Error('Request timed out'))).toBe(false);
    expect(isDeadSessionError(new Error('element not visible'))).toBe(false);
  });
});
