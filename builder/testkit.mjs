/**
 * Tiny test kit for the [Portfolio] Test Runner.
 * Calls the runner webhook with the secret header and collects PASS/FAIL results.
 */
import fs from 'node:fs';
import { INSTANCE, ROOT } from './instance.mjs';
import path from 'node:path';

const env = Object.fromEntries(
  fs
    .readFileSync(path.join(ROOT, '.env'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);

/** Retry only when the TCP connection itself failed (the request never reached n8n), so nothing runs twice. */
async function fetchConnectRetry(url, init, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      const code = e?.cause?.code ?? e?.cause?.errors?.[0]?.code;
      if (i >= tries || !['ETIMEDOUT', 'ENETUNREACH', 'ECONNREFUSED', 'EAI_AGAIN'].includes(code)) throw e;
      console.log(`  (network: ${code}, retrying ${i}/${tries - 1}…)`);
      await new Promise((r) => setTimeout(r, 3000 * i));
    }
  }
}

// Pace calls: Google Sheets allows ~60 requests/min per user, and each test step uses several.
let lastCall = 0;
const PACE_MS = 2500;

export async function runner(action, body = {}) {
  const wait = lastCall + PACE_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const res = await fetchConnectRetry(`${env.N8N_URL.replace(/\/$/, '')}/webhook/${INSTANCE.testPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-token': INSTANCE.testToken },
    body: JSON.stringify({ action, ...body }),
    signal: AbortSignal.timeout(900_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`runner ${action} → HTTP ${res.status}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

export const run = (workflow, items) => runner('run', { workflow, items });
export const readTab = async (spreadsheetId, tab) => (await runner('sheets_read', { spreadsheetId, tab })).filter((r) => !r.empty);

const results = [];
export function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok) });
  console.log(`  ${ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m'}  ${name}${detail ? `  \x1b[2m${detail}\x1b[0m` : ''}`);
}
export const section = (t) => console.log(`\n\x1b[1m${t}\x1b[0m`);
export function summary() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed${failed.length ? `, FAILED: ${failed.map((f) => f.name).join('; ')}` : ''}`);
  process.exitCode = failed.length ? 1 : 0;
}
export const daysFromNow = (d) => {
  const t = new Date();
  t.setUTCDate(t.getUTCDate() + d);
  return t.toISOString();
};
