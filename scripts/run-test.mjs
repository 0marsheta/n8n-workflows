// Calls the [Portfolio] Test Runner webhook with the secret header from builder/lead/config.local.json.
//   node scripts/run-test.mjs <action> [jsonBody]
import fs from 'node:fs';
const env = Object.fromEntries(fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split(/\r?\n/).map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
const cfg = JSON.parse(fs.readFileSync(new URL('../builder/lead/config.local.json', import.meta.url), 'utf8'));
const [action, body] = process.argv.slice(2);
const t0 = Date.now();
const res = await fetch(`${env.N8N_URL.replace(/\/$/, '')}/webhook/${cfg.testPath}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-test-token': cfg.testToken },
  body: JSON.stringify({ action, ...(body ? JSON.parse(body) : {}) }),
  signal: AbortSignal.timeout(600_000),
});
const text = await res.text();
console.log(`HTTP ${res.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
try { console.log(JSON.stringify(JSON.parse(text), null, 2)); } catch { console.log(text.slice(0, 2000)); }
