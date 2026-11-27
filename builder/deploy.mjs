#!/usr/bin/env node
/**
 * Build every [Portfolio] workflow and push it to n8n in dependency order.
 *
 *   node builder/deploy.mjs                 build + push + publish sub-workflows (add --runner to publish the Test Runner)
 *   node builder/deploy.mjs --build-only    only write builder/out/*.json
 *   node builder/deploy.mjs --export        write sanitized copies into the project folders (for GitHub)
 *
 * Publishing rules (n8n 2.x requires published sub-workflows):
 *   - Published automatically: Error Alerts, CRM, every "Core"/"Follow-ups" sub-workflow (NO external trigger).
 *   - Test Runner: published only with --runner (token-protected webhook for tests and demo recordings).
 *   - NEVER published automatically: Intake, Schedule and Weekly Briefs (real triggers) → go-live step.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { write } from './lib.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');
const OUT = path.join(ROOT, 'builder', 'out');
const args = process.argv.slice(2);
const exportMode = args.includes('--export');

// Order matters: each step may reference workflows created by earlier steps.
const PLAN = [
  { file: 'errors.json', name: '[Portfolio] Error Alerts', publish: true },
  { file: 'crm.json', name: '[Portfolio] CRM · Upsert Contact', publish: true },
  { file: 'guard.json', name: '[Portfolio] Abuse Guard', publish: true },
  { file: 'contact-core.json', name: '[Portfolio] Contact · Core', publish: true },
  { file: 'contact-webhook.json', name: '[Portfolio] Contact · Webhook', publish: false },
  { file: 'lead-core.json', name: '[Portfolio] Lead Mgmt · Core', publish: true },
  { file: 'lead-followups.json', name: '[Portfolio] Lead Mgmt · Follow-ups', publish: true },
  { file: 'lead-intake.json', name: '[Portfolio] Lead Mgmt · Intake', publish: false },
  { file: 'lead-schedule.json', name: '[Portfolio] Lead Mgmt · Follow-up Schedule', publish: false },
  { file: 'store-core.json', name: '[Portfolio] Store Assistant · Core', publish: true, optional: true },
  { file: 'store-intake.json', name: '[Portfolio] Store Assistant · Intake', publish: false, optional: true },
  { file: 'content-core.json', name: '[Portfolio] Content · Core', publish: true, optional: true },
  { file: 'content-intake.json', name: '[Portfolio] Content · Weekly Briefs', publish: false, optional: true },
  // The Test Runner is only published with --runner (testing / demo recording), never by default.
  { file: 'test-runner.json', name: '[Portfolio] Test Runner', publish: process.argv.includes('--runner') },
];

/** Build in a fresh process each time so newly created workflow IDs are picked up. */
function build(mode) {
  execFileSync(process.execPath, [path.join(ROOT, 'builder', 'build-all.mjs'), ...(mode === 'export' ? ['--export'] : [])], { stdio: 'inherit' });
}

const api = (...a) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'n8n-api.mjs'), ...a], { encoding: 'utf8' }).trim();

if (exportMode) {
  build('export');
  process.exit(0);
}
build('live');
if (args.includes('--build-only')) process.exit(0);

const manifest = () => (fs.existsSync(path.join(ROOT, '.portfolio-ids.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, '.portfolio-ids.json'), 'utf8')) : {});
let created = false;
for (const step of PLAN) {
  const f = path.join(OUT, step.file);
  if (!fs.existsSync(f)) {
    if (!step.optional) throw new Error(`missing ${step.file}`);
    continue;
  }
  const isNew = !manifest()[step.name];
  if (isNew) {
    console.log(api('push', f));
    created = true;
    build('live'); // rebuild so later workflows reference the new id
  } else {
    console.log(api('push', f));
  }
  if (step.publish) console.log(api('activate', step.name));
}
if (created) {
  console.log('\nNew workflows were created: re-pushing once so every cross-reference is current…');
  build('live');
  for (const step of PLAN) {
    const f = path.join(OUT, step.file);
    if (!fs.existsSync(f)) continue;
    console.log(api('push', f));
    if (step.publish) console.log(api('activate', step.name));
  }
}
console.log('\nDone. Intake / Schedule / Weekly Briefs stay OFF until go-live.');
