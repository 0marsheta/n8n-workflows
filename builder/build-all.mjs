#!/usr/bin/env node
/**
 * Writes every workflow JSON.
 *   node builder/build-all.mjs            → builder/out/*.json (instance-specific, git-ignored)
 *   node builder/build-all.mjs --export   → sanitized copies in each project folder (published to GitHub)
 */
import fs from 'node:fs';
import path from 'node:path';
import { write } from './lib.mjs';
import { OUT, ROOT, BUILDER, projectConfig } from './instance.mjs';
import { buildLead, LEAD_CONFIG } from './lead/build.mjs';
import { buildCrm } from './crm/build.mjs';
import { buildErrors, buildRunner } from './shared/build.mjs';
import { buildGuardSet } from './guard/build.mjs';

const exportMode = process.argv.includes('--export');
const crmCfg = projectConfig(path.join(BUILDER, 'crm'), { sheetId: LEAD_CONFIG.sheetId, provider: 'sheets', hubspotCredential: null });

const optional = async (p) => (fs.existsSync(new URL(p, import.meta.url)) ? import(p) : null);
const store = await optional('./store/build.mjs');
const content = await optional('./content/build.mjs');

if (!exportMode) {
  const files = {
    'errors.json': buildErrors(),
    'crm.json': buildCrm(crmCfg),
    ...buildGuardSet(false),
    ...buildLead(false),
    ...(store ? store.buildStore(false) : {}),
    ...(content ? content.buildContent(false) : {}),
    'test-runner.json': buildRunner(),
  };
  for (const [f, wf] of Object.entries(files)) write(OUT, f, wf);
  console.log(`built ${Object.keys(files).length} workflows → builder/out/`);
} else {
  const sets = {
    'ai-lead-management': { ...buildLead(true), 'crm-upsert-contact.json': buildCrm(crmCfg, true), 'error-alerts.json': buildErrors(true) },
    'portfolio-contact-form': { 'abuse-guard.json': buildGuardSet(true)['guard.json'], 'contact-core.json': buildGuardSet(true)['contact-core.json'], 'contact-webhook.json': buildGuardSet(true)['contact-webhook.json'] },
    ...(store ? { 'ai-ecommerce-assistant': store.buildStore(true) } : {}),
    ...(content ? { 'ai-content-automation': content.buildContent(true) } : {}),
  };
  for (const [dir, files] of Object.entries(sets)) {
    for (const [f, wf] of Object.entries(files)) write(path.join(ROOT, dir), f.replace(/^(lead|store|content)-/, 'workflow-'), wf);
    console.log(`exported ${Object.keys(files).length} workflows → ${dir}/`);
  }
}
