/**
 * Shared, instance-specific settings for every builder (git-ignored *.local.json files).
 *   builder/instance.local.json   owner email, sender name, model, Test Runner path/token
 *   .portfolio-ids.json           workflow name → id (written by scripts/n8n-api.mjs)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUILDER = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(BUILDER, '..');
export const OUT = path.join(BUILDER, 'out');
export const EXPORT = process.argv.includes('--export');

const read = (f, fallback) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fallback);

export const INSTANCE = read(path.join(BUILDER, 'instance.local.json'), {
  ownerEmail: 'you@example.com',
  senderName: 'Your Name',
  model: 'gpt-5-mini',
  testPath: 'portfolio-test-CHANGE-ME',
  testToken: 'CHANGE-ME',
});

export const IDS = read(path.join(ROOT, '.portfolio-ids.json'), {});

/** Workflow names: the single source of truth for every builder. */
export const NAMES = {
  errors: '[Portfolio] Error Alerts',
  runner: '[Portfolio] Test Runner',
  crm: '[Portfolio] CRM · Upsert Contact',
  guard: '[Portfolio] Abuse Guard',
  contactCore: '[Portfolio] Contact · Core',
  contactWebhook: '[Portfolio] Contact · Webhook',
  leadCore: '[Portfolio] Lead Mgmt · Core',
  leadIntake: '[Portfolio] Lead Mgmt · Intake',
  leadFollowups: '[Portfolio] Lead Mgmt · Follow-ups',
  leadSchedule: '[Portfolio] Lead Mgmt · Follow-up Schedule',
  storeCore: '[Portfolio] Store Assistant · Core',
  storeIntake: '[Portfolio] Store Assistant · Intake',
  contentCore: '[Portfolio] Content · Core',
  contentIntake: '[Portfolio] Content · Weekly Briefs',
};

/** Id of a workflow (placeholder in export mode, so nothing instance-specific is published). */
export const idOf = (key, exportMode = EXPORT) => (exportMode ? `YOUR_${key.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase()}_WORKFLOW_ID` : IDS[NAMES[key]] ?? '');

/** Project config file (created with defaults on first run). */
export function projectConfig(dir, defaults) {
  const f = path.join(dir, 'config.local.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(defaults, null, 2) + '\n');
  return { ...defaults, ...read(f, {}) };
}

export const errorSettings = (wf, exportMode = EXPORT) => {
  if (!exportMode && IDS[NAMES.errors]) wf.settings.errorWorkflow = IDS[NAMES.errors];
};
