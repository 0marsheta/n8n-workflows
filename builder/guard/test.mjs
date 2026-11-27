#!/usr/bin/env node
/**
 * Contact form + Abuse Guard end-to-end tests (Test Runner must be ON).
 *   node builder/guard/test.mjs
 * Part C runs the REAL Vercel function (../api/contact.ts) against n8n over HTTPS, using the
 * Test Runner's test secret, so the whole path (validation → secret header → n8n → Sheets → Gmail)
 * is exercised exactly like production, without the production secret.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runner, run, readTab, check, section, summary } from '../testkit.mjs';
import { INSTANCE, ROOT } from '../instance.mjs';
import { GUARD_CONFIG, securitySheetSpec } from './build.mjs';

const SHEET = GUARD_CONFIG.sheetId;
const [u, d] = INSTANCE.ownerEmail.split('@');
const a = (t) => `${u}+${t}@${d}`;
const reset = () => runner('sheets_prepare', { spreadsheetId: SHEET, tabs: securitySheetSpec.tabs, reset: ['RateLog', 'Submissions'] });
const contact = (o) => ({ name: 'Jane Smith', email: a('contact-1'), company: 'Acme Inc.', budget: '1k-3k', description: 'We want to automate our client onboarding emails and CRM updates.', page: '/', ipHash: 'test-ip-1', ...o });

section('Abuse Guard: sliding-window limits');
await reset();
const g = async (key, ip = '') => (await run('guard', [{ scope: 'contact', key, ip }]))[0];
const seq = [];
for (let i = 0; i < 4; i++) seq.push((await g(a('guard-a'), 'ip-1')).allowed);
check('same email: 3 allowed, 4th blocked (3/hour)', seq.join() === 'true,true,true,false', seq.join());
const blocked = await g(a('guard-a'), 'ip-9');
check('blocked response explains the limit and when to retry', blocked.allowed === false && /per key/.test(blocked.reason) && blocked.retryAfterSec > 0, `${blocked.reason}, retry in ${blocked.retryAfterSec}s`);
check('a different email is not affected', (await g(a('guard-b'), 'ip-2')).allowed === true);
const ipSeq = [];
for (let i = 0; i < 6; i++) ipSeq.push((await g(a(`rot-${i}`), 'ip-rotating')).allowed);
check('rotating emails from one IP: 5 allowed, 6th blocked (5/hour per IP)', ipSeq.join() === 'true,true,true,true,true,false', ipSeq.join());
const log = await readTab(SHEET, 'RateLog');
check('rate log stores only hashes (no raw emails or IPs)', log.length > 0 && !log.some((r) => /@|ip-1|ip-rotating/.test(r.key)), `${log.length} rows`);
let unknownScope = false;
try { const [r] = await run('guard', [{ scope: 'nope', key: 'x' }]); unknownScope = Boolean(r?.error); } catch { unknownScope = true; }
check('unknown scope is rejected (fails closed)', unknownScope);

section('Contact · Core (n8n side)');
await reset();
const [ok] = await run('contact_core', [contact({ isTest: true })]);
check('valid submission → 200, saved, owner notified', ok.status === 200 && ok.ok && ok.id && ok.notified === true, JSON.stringify(ok));
const [dup] = await run('contact_core', [contact({ isTest: true })]);
check('same message again → 200 duplicate, no second email', dup.status === 200 && dup.duplicate === true);
const [bad] = await run('contact_core', [contact({ name: 'J', email: 'nope', budget: 'lots', description: 'short', isTest: true })]);
check('invalid fields → 400 with per-field errors', bad.status === 400 && ['name', 'email', 'budget', 'description'].every((k) => bad.fields?.[k]));
const [spam] = await run('contact_core', [contact({ email: a('contact-spam'), description: 'Cheap backlinks and SEO services http://a.example http://b.example http://c.example', isTest: true })]);
check('spam → 200 (bots learn nothing), logged as spam, no email', spam.status === 200 && spam.filtered === 'spam');
const [html] = await run('contact_core', [contact({ email: a('contact-html'), description: 'Hello <script>alert(1)</script> we need automation help please', isTest: true })]);
check('HTML/script injection → treated as spam', html.filtered === 'spam');
const r2 = (await run('contact_core', [contact({ description: 'Second, different message about invoice reminders.', isTest: true })]))[0];
const r3 = (await run('contact_core', [contact({ description: 'Third, different message about lead follow-up.', isTest: true })]))[0];
check('3 requests from one email in an hour → the 3rd different message is rate-limited (429)', r2.status === 200 && r3.status === 429, `${r2.status}, ${r3.status}`);
const subs = await readTab(SHEET, 'Submissions');
const st = (s) => subs.filter((r) => r.status === s).length;
check('Submissions log: accepted / spam / rate_limited rows recorded', st('accepted') === 2 && st('spam') === 2 && st('rate_limited') === 1, `accepted ${st('accepted')}, spam ${st('spam')}, rate_limited ${st('rate_limited')}`);

section('Vercel function → n8n over HTTPS (real api/contact.ts, test secret)');
await reset();
const env = Object.fromEntries(fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
process.env.CONTACT_WEBHOOK_URL = `${env.N8N_URL.replace(/\/$/, '')}/webhook/${INSTANCE.testPath}?action=contact`;
process.env.CONTACT_WEBHOOK_SECRET = INSTANCE.testToken;
const { POST } = await import(pathToFileURL(path.resolve(ROOT, '..', 'api', 'contact.ts')).href);
const post = async (body, ip = '203.0.113.7', extra = {}) => {
  await new Promise((r) => setTimeout(r, 2500)); // pace for the Google Sheets API quota
  const res = await POST(new Request('https://omar-sheta.vercel.app/api/contact', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://omar-sheta.vercel.app', host: 'omar-sheta.vercel.app', 'x-forwarded-for': ip, ...extra }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
};
const form = (o) => ({ name: 'Vercel Tester', email: a('contact-vercel'), company: '', budget: 'not-sure', description: 'End-to-end test from the real Vercel function code.', website: '', page: '/', ...o });
const v1 = await post(form({}));
check('valid form → 200 end to end', v1.status === 200 && v1.body.ok, JSON.stringify(v1.body));
const row = (await readTab(SHEET, 'Submissions')).find((r) => r.email === a('contact-vercel'));
check('n8n received a salted IP hash, never the raw IP', row && row.ip_hash.length >= 16 && !row.ip_hash.includes('203.0.113.7'), row?.ip_hash);
const v2 = await post(form({ website: 'http://bot.example' }));
check('honeypot filled → 200 but never forwarded', v2.status === 200 && !(await readTab(SHEET, 'Submissions')).some((r) => r.name === 'Vercel Tester' && r.status !== 'accepted'));
// v1 counted 1 (honeypot v2 never reached n8n) → v3 = 2nd, v4 = 3rd (allowed), v4b = 4th → 429
const v3 = await post(form({ description: 'Second message about payroll automation.' }));
const v4 = await post(form({ description: 'Third message about inventory sync.' }));
const v4b = await post(form({ description: 'Fourth message about reporting dashboards.' }));
check('4th message in an hour: n8n 429 passed through to the visitor as rate_limited', v3.status === 200 && v4.status === 200 && v4b.status === 429 && v4b.body.error === 'rate_limited', `${v3.status}, ${v4.status}, ${v4b.status}`);
const v5 = await post(form({}), '203.0.113.7', { origin: 'https://evil.example' });
check('cross-site request rejected before reaching n8n (403)', v5.status === 403);
process.env.CONTACT_WEBHOOK_SECRET = 'wrong-secret';
const v6 = await post(form({ email: a('contact-wrongsecret'), description: 'Wrong shared secret should be refused.' }));
check('wrong shared secret → n8n refuses, visitor sees a safe error (502)', v6.status === 502 && v6.body.error === 'upstream');
check('wrong-secret request left no trace in Sheets', !(await readTab(SHEET, 'Submissions')).some((r) => r.email === a('contact-wrongsecret')));

summary();
