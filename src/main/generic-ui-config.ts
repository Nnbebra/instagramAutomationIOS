import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { GenericUiDriverConfig } from '../shared/types.js';

const ratio = z.number().min(0).max(1);
const verificationSchema = z.object({
  mode: z.enum(['attribute-equals', 'attribute-changed', 'element-hidden', 'page-source-changed']),
  selector: z.string().trim().min(1).max(500).optional(),
  attribute: z.enum(['value', 'label', 'name', 'visible']).optional(),
  expected: z.string().max(500).optional(),
  timeoutMs: z.number().int().min(250).max(120_000),
}).superRefine((verification, context) => {
  if (verification.mode === 'attribute-equals' && (!verification.attribute || verification.expected === undefined)) {
    context.addIssue({ code: 'custom', message: 'attribute-equals requires attribute and expected' });
  }
  if (verification.mode === 'attribute-changed' && !verification.attribute) {
    context.addIssue({ code: 'custom', message: 'attribute-changed requires attribute' });
  }
});

const actionSchema = z.object({
  selector: z.string().trim().min(1).max(500),
  command: z.enum(['click', 'input', 'swipe']),
  inputValue: z.string().max(1_000).optional(),
  swipe: z.object({
    startXRatio: ratio,
    startYRatio: ratio,
    endXRatio: ratio,
    endYRatio: ratio,
    durationMs: z.number().int().min(100).max(5_000),
  }).optional(),
  verification: verificationSchema,
  counter: z.enum([
    'likesCount',
    'repostsCount',
    'commentsOpenedCount',
    'searchesDoneCount',
    'videosPublishedCount',
  ]).optional(),
}).superRefine((action, context) => {
  if (action.command === 'input' && action.inputValue === undefined) {
    context.addIssue({ code: 'custom', path: ['inputValue'], message: 'input command requires inputValue' });
  }
  if (action.command === 'swipe' && !action.swipe) {
    context.addIssue({ code: 'custom', path: ['swipe'], message: 'swipe command requires coordinates' });
  }
});

export const genericUiDriverSchema = z.object({
  enabled: z.boolean(),
  fixtureMode: z.literal(true),
  bundleId: z.string().trim().regex(/^[A-Za-z0-9.-]+$/u).max(255),
  actionSequence: z.array(z.string().trim().min(1).max(100)).min(1).max(100),
  actions: z.record(z.string().trim().min(1).max(100), actionSchema),
}).superRefine((config, context) => {
  for (const [index, actionId] of config.actionSequence.entries()) {
    if (!config.actions[actionId]) {
      context.addIssue({
        code: 'custom',
        path: ['actionSequence', index],
        message: `Unknown action id: ${actionId}`,
      });
    }
  }
});

export async function loadGenericUiDriverConfig(filePath: string): Promise<GenericUiDriverConfig> {
  const document = JSON.parse(await readFile(filePath, 'utf8')) as { genericUiDriver?: unknown };
  if (!document.genericUiDriver) throw new Error('runtime-config.json does not contain genericUiDriver');
  return genericUiDriverSchema.parse(document.genericUiDriver) as GenericUiDriverConfig;
}
