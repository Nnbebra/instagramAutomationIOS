import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { GenericEventExecutorConfig } from '../shared/types.js';

const ratio = z.number().min(0).max(1);

const verificationSchema = z.object({
  protocol: z.enum(['attribute-check', 'attribute-changed', 'visibility-hidden', 'tree-changed']),
  selectorId: z.string().trim().min(1).max(100).optional(),
  attribute: z.enum(['value', 'label', 'name', 'visible', 'selected']).optional(),
  expected: z.string().max(500).optional(),
  timeoutMs: z.number().int().min(250).max(120_000),
}).superRefine((verification, context) => {
  if (verification.protocol === 'attribute-check' && (!verification.attribute || verification.expected === undefined)) {
    context.addIssue({ code: 'custom', message: 'attribute-check requires attribute and expected' });
  }
  if (verification.protocol === 'attribute-changed' && !verification.attribute) {
    context.addIssue({ code: 'custom', message: 'attribute-changed requires attribute' });
  }
});

const hookSchema = z.object({
  id: z.string().trim().min(1).max(100),
  selectorId: z.string().trim().min(1).max(100),
  action: z.enum(['touch-event', 'input-event', 'swipe-event', 'confirm-chain']),
  inputValue: z.string().max(1_000).optional(),
  pauseBeforeMs: z.number().int().min(0).max(30_000).optional(),
  pauseAfterMs: z.number().int().min(0).max(30_000).optional(),
  swipe: z.object({
    startXRatio: ratio,
    startYRatio: ratio,
    endXRatio: ratio,
    endYRatio: ratio,
    durationMs: z.number().int().min(100).max(5_000),
  }).optional(),
  verification: verificationSchema,
}).superRefine((hook, context) => {
  if (hook.action === 'input-event' && hook.inputValue === undefined) {
    context.addIssue({ code: 'custom', path: ['inputValue'], message: 'input-event requires inputValue' });
  }
  if (hook.action === 'swipe-event' && !hook.swipe) {
    context.addIssue({ code: 'custom', path: ['swipe'], message: 'swipe-event requires coordinates' });
  }
});

export const genericEventExecutorSchema = z.object({
  enabled: z.boolean(),
  targetPackageId: z.string().trim().regex(/^[A-Za-z0-9.-]+$/u).max(255),
  warmup: z.object({
    cycles: z.number().int().min(1).max(1_000),
    hooks: z.array(z.string().trim().min(1).max(100)).min(1).max(100),
  }),
  selectors: z.record(z.string().trim().min(1).max(100), z.object({
    selector: z.string().trim().min(1).max(500),
    description: z.string().trim().max(500).optional(),
  })),
  hooks: z.record(z.string().trim().min(1).max(100), hookSchema),
}).superRefine((config, context) => {
  for (const [index, hookId] of config.warmup.hooks.entries()) {
    if (!config.hooks[hookId]) {
      context.addIssue({
        code: 'custom',
        path: ['warmup', 'hooks', index],
        message: `Unknown hook id: ${hookId}`,
      });
    }
  }
  for (const [hookId, hook] of Object.entries(config.hooks)) {
    if (!config.selectors[hook.selectorId]) {
      context.addIssue({
        code: 'custom',
        path: ['hooks', hookId, 'selectorId'],
        message: `Unknown selector id: ${hook.selectorId}`,
      });
    }
    const verificationSelectorId = hook.verification.selectorId;
    if (verificationSelectorId && !config.selectors[verificationSelectorId]) {
      context.addIssue({
        code: 'custom',
        path: ['hooks', hookId, 'verification', 'selectorId'],
        message: `Unknown verification selector id: ${verificationSelectorId}`,
      });
    }
  }
});

export async function loadGenericEventExecutorConfig(filePath: string): Promise<GenericEventExecutorConfig> {
  const document = JSON.parse(await readFile(filePath, 'utf8')) as { genericEventExecutor?: unknown };
  const raw = document.genericEventExecutor ?? defaultGenericEventExecutorConfig;
  const parsed = genericEventExecutorSchema.parse(raw) as GenericEventExecutorConfig;
  return {
    ...parsed,
    targetPackageId: process.env.GENERIC_TARGET_PACKAGE_ID?.trim() || parsed.targetPackageId,
  };
}

export const defaultGenericEventExecutorConfig: GenericEventExecutorConfig = {
  enabled: true,
  targetPackageId: 'com.generic.test.app',
  warmup: {
    cycles: 1,
    hooks: ['triggerAlpha', 'submissionHook'],
  },
  selectors: {
    SelectorA: {
      selector: '~generic-selector-a',
      description: 'Primary black-box UI node for triggerAlpha',
    },
    SelectorB: {
      selector: '~generic-selector-b',
      description: 'Primary black-box UI node for submissionHook',
    },
    SubmissionState: {
      selector: '~generic-submission-state',
      description: 'Confirmation state node',
    },
  },
  hooks: {
    triggerAlpha: {
      id: 'ui-node-01',
      selectorId: 'SelectorA',
      action: 'touch-event',
      pauseBeforeMs: 2_500,
      verification: {
        protocol: 'attribute-changed',
        selectorId: 'SelectorA',
        attribute: 'value',
        timeoutMs: 5_000,
      },
    },
    submissionHook: {
      id: 'ui-node-02',
      selectorId: 'SelectorB',
      action: 'confirm-chain',
      pauseBeforeMs: 4_000,
      pauseAfterMs: 2_500,
      verification: {
        protocol: 'visibility-hidden',
        selectorId: 'SubmissionState',
        timeoutMs: 5_000,
      },
    },
  },
};
