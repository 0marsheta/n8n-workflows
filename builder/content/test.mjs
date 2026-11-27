#!/usr/bin/env node
/**
 * End-to-end tests for AI Content Automation on the real instance.
 *   node builder/content/test.mjs --setup          create the spreadsheet (first time), then run deploy
 *   node builder/content/test.mjs                  automated checks (approval simulated)
 *   node builder/content/test.mjs --email-approval send ONE real approval email (click Approve/Reject in your inbox)
 *   node builder/content/test.mjs --check-approval verify what your click did
 */
import fs from 'node:fs';
import path from 'node:path';
import { runner, run, readTab, check, section, summary } from '../testkit.mjs';
import { BUILDER } from '../instance.mjs';
import { CONTENT_CONFIG, contentSheetSpec } from './build.mjs';
import { BRIEF_COLUMNS } from './logic.mjs';

const CFG_FILE = path.join(BUILDER, 'content', 'config.local.json');
const now = new Date().toISOString();
const BRIEFS = [
  ['B-TEST-A', now, 'Why small businesses should automate lead follow-up before anything else', 'Owners of service businesses (clinics, agencies, contractors)', 'Get replies from owners who lose leads', 'linkedin,x,instagram,video_script', 'new', ''],
  ['B-TEST-B', now, 'Three signs a task is worth automating', 'Operations managers at small companies', 'Educate and build trust', 'linkedin,x', 'new', ''],
  ['B-TEST-EMAIL', now, 'What a human-in-the-loop step means in AI automation', 'Small business owners curious about AI', 'Show that AI automation can be safe and controlled', 'linkedin,x', 'new', ''],
];

if (process.argv.includes('--setup')) {
  if (CONTENT_CONFIG.sheetId) console.log('Sheet already exists:', CONTENT_CONFIG.sheetId);
  else {
    const [res] = await runner('sheets_create', { title: 'Portfolio · AI Content Automation', tabs: contentSheetSpec.tabs, seed: { ...contentSheetSpec.seed, Briefs: BRIEFS } });
    fs.writeFileSync(CFG_FILE, JSON.stringify({ ...CONTENT_CONFIG, sheetId: res.spreadsheetId }, null, 2) + '\n');
    console.log('Created:', res.url);
  }
  process.exit(0);
}

const SHEET = CONTENT_CONFIG.sheetId;
if (!SHEET) throw new Error('Run with --setup first');
const brief = (id, extra) => {
  const r = BRIEFS.find((b) => b[0] === id);
  return { ...Object.fromEntries(BRIEF_COLUMNS.map((k, i) => [k, r[i]])), isTest: true, ...extra };
};

if (process.argv.includes('--email-approval')) {
  await runner('sheets_prepare', { spreadsheetId: SHEET, tabs: contentSheetSpec.tabs, seed: { ...contentSheetSpec.seed, Briefs: BRIEFS }, reset: ['Briefs'] });
  await run('content_core_async', [brief('B-TEST-EMAIL', { approval: 'email' })]);
  console.log('Started. In ~1 minute you will get "[TEST] Review 2 drafts: …". Click Approve or Reject, then run --check-approval.');
  process.exit(0);
}

if (process.argv.includes('--check-approval')) {
  section('Real email approval');
  const content = (await readTab(SHEET, 'Content')).filter((r) => r.brief_id === 'B-TEST-EMAIL');
  const b = (await readTab(SHEET, 'Briefs')).find((r) => r.brief_id === 'B-TEST-EMAIL');
  console.log(`  drafts: ${content.map((r) => `${r.platform}=${r.status}`).join(', ') || 'none yet'} | brief: ${b?.status}`);
  check('drafts saved before the approval email', content.length === 2);
  check('your click updated every draft', content.length > 0 && content.every((r) => ['ready_to_publish', 'rejected'].includes(r.status)), content[0]?.status);
  check('brief status follows the decision', ['done', 'rejected'].includes(b?.status), b?.status);
  summary();
  process.exit();
}

section('Setup: reset Briefs + Content');
await runner('sheets_prepare', { spreadsheetId: SHEET, tabs: contentSheetSpec.tabs, seed: { ...contentSheetSpec.seed, Briefs: BRIEFS }, reset: ['Brand', 'Briefs', 'Content'] });
check('brand voice loaded', (await readTab(SHEET, 'Brand')).length >= 5);

section('Core: brief A (all 4 platforms, approved) + brief B (2 platforms, rejected)');
const t0 = Date.now();
const [a, bRes] = await run('content_core', [brief('B-TEST-A', { approval: 'auto_approve' }), brief('B-TEST-B', { approval: 'auto_reject' })]);
console.log(`  (${((Date.now() - t0) / 1000).toFixed(0)}s)  ideas A: ${a.ideas?.join(' | ')}`);
for (const p of a.posts ?? []) console.log(`  · ${p.platform.padEnd(13)} ${String(p.chars).padStart(4)} chars ${p.flags ? '⚠ ' + p.flags : ''}`);
check('3 ideas generated, best one chosen', a.ideas?.length === 3 && a.ideas.includes(a.idea));
check('a draft for every requested platform', ['linkedin', 'x', 'instagram', 'video_script'].every((p) => a.posts?.some((x) => x.platform === p)));
check('only requested platforms for brief B', bRes.posts?.map((p) => p.platform).sort().join() === 'linkedin,x');
const x = a.posts.find((p) => p.platform === 'x');
check('X post ≤ 280 characters', x && x.chars <= 280, `${x?.chars}`);
check('every post within its platform limit', [...a.posts, ...bRes.posts].every((p) => p.within_limit));
check('no links in drafts', [...a.posts, ...bRes.posts].every((p) => !/https?:\/\/|www\./.test(p.text)));
check('no banned brand words', [...a.posts, ...bRes.posts].every((p) => !/banned words/.test(p.flags)));
const ig = a.posts.find((p) => p.platform === 'instagram');
check('Instagram has 3–5 hashtags', ig && (ig.text.match(/#\w+/g) ?? []).length >= 3 && (ig.text.match(/#\w+/g) ?? []).length <= 5);
check('video script has hook, scenes and CTA', /HOOK:.*\nSCENE 1:[\s\S]*CTA:/.test(a.posts.find((p) => p.platform === 'video_script')?.text ?? ''));

section('Approval outcome in Sheets');
const content = await readTab(SHEET, 'Content');
const briefs = await readTab(SHEET, 'Briefs');
check('approved brief → all drafts ready_to_publish', content.filter((r) => r.brief_id === 'B-TEST-A').every((r) => r.status === 'ready_to_publish') && content.some((r) => r.brief_id === 'B-TEST-A'));
check('rejected brief → drafts rejected', content.filter((r) => r.brief_id === 'B-TEST-B').every((r) => r.status === 'rejected') && content.some((r) => r.brief_id === 'B-TEST-B'));
check('brief statuses updated (done / rejected)', briefs.find((r) => r.brief_id === 'B-TEST-A')?.status === 'done' && briefs.find((r) => r.brief_id === 'B-TEST-B')?.status === 'rejected');

section('Validation');
const [bad] = await run('content_core', [{ topic: '', isTest: true, approval: 'auto_reject' }]);
check('brief without a topic is rejected with an error', Boolean(bad?.error), bad?.error?.message ?? JSON.stringify(bad).slice(0, 80));

summary();
