#!/usr/bin/env node
/**
 * Guarded n8n API helper for the portfolio workflows.
 * ===================================================
 * Reads N8N_URL and N8N_API_KEY from n8n-workflows/.env (git-ignored).
 * The key is never printed.
 *
 * SAFETY GUARDS
 *  - Only workflows whose name starts with "[Portfolio]" can be created.
 *  - Only workflows created by THIS script (IDs stored in .portfolio-ids.json)
 *    can be updated, activated or deactivated.
 *  - There is NO delete command. Your other workflows are only ever listed by name.
 *
 * Usage
 *   node scripts/n8n-api.mjs whoami                 check the key works (lists workflow count + names)
 *   node scripts/n8n-api.mjs credentials            list credential names/types (no secrets; the API never returns them)
 *   node scripts/n8n-api.mjs push <file.json>       create or update a [Portfolio] workflow from a file
 *   node scripts/n8n-api.mjs get <name>             download a [Portfolio] workflow (as stored in n8n)
 *   node scripts/n8n-api.mjs activate <name>        activate a [Portfolio] workflow
 *   node scripts/n8n-api.mjs deactivate <name>      deactivate a [Portfolio] workflow
 *   node scripts/n8n-api.mjs executions <name> [n]  last n executions (status + time)
 *   node scripts/n8n-api.mjs execution <id>         one execution with node output data
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
const MANIFEST = path.join(ROOT, '.portfolio-ids.json');
const PREFIX = '[Portfolio]';

function loadEnv() {
  if (!fs.existsSync(ENV_FILE)) fail(`Missing ${ENV_FILE}. See the instructions at the top of that file's template.`);
  const env = {};
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  if (!env.N8N_URL) fail('N8N_URL is empty in .env');
  if (!env.N8N_API_KEY || env.N8N_API_KEY.startsWith('PASTE_')) fail('N8N_API_KEY is not set in .env yet');
  return { url: env.N8N_URL.replace(/\/$/, ''), key: env.N8N_API_KEY };
}

function fail(msg) {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

const manifest = () => (fs.existsSync(MANIFEST) ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {});
const saveManifest = (m) => fs.writeFileSync(MANIFEST, JSON.stringify(m, null, 2) + '\n');

async function api(method, route, body) {
  const { url, key } = loadEnv();
  const res = await fetch(`${url}/api/v1${route}`, {
    method,
    headers: { 'X-N8N-API-KEY': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text.slice(0, 500) };
  }
  if (!res.ok) fail(`${method} ${route} → ${res.status}: ${JSON.stringify(data).slice(0, 600)}`);
  return data;
}

async function listAll(route) {
  const out = [];
  let cursor;
  do {
    const q = new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) });
    const page = await api('GET', `${route}?${q}`);
    out.push(...(page.data ?? []));
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/** Resolve a [Portfolio] workflow name to an ID we own. */
function ownedId(name) {
  const id = manifest()[name];
  if (!id) fail(`"${name}" was not created by this script, so it won't be touched. Known: ${Object.keys(manifest()).join(', ') || '(none yet)'}`);
  return id;
}

/** Only the fields the public API accepts on create/update. */
const payload = (wf) => ({
  name: wf.name,
  nodes: wf.nodes,
  connections: wf.connections,
  settings: wf.settings ?? { executionOrder: 'v1' },
  ...(wf.staticData ? { staticData: wf.staticData } : {}),
});

const [cmd, arg, arg2] = process.argv.slice(2);

switch (cmd) {
  case 'whoami': {
    const wfs = await listAll('/workflows');
    const mine = manifest();
    console.log(`✔ Connected. ${wfs.length} workflow(s) on the instance:`);
    for (const w of wfs) console.log(`  ${Object.values(mine).includes(w.id) ? '★' : ' '} ${w.active ? '● active  ' : '○ inactive'}  ${w.name}`);
    console.log('  (★ = created by this script; others are never modified)');
    break;
  }
  case 'credentials': {
    const creds = await api('GET', '/credentials?limit=100').catch(() => null);
    const list = creds?.data ?? [];
    if (!list.length) console.log('No credentials returned (your n8n version may not allow listing them via the API).');
    for (const c of list) console.log(`  ${c.type.padEnd(32)} ${c.name}  (id ${c.id})`);
    break;
  }
  case 'inspect': {
    // READ-ONLY: for every workflow, print only node types/versions and which credentials they use
    // (credential type + name + id). No parameters, prompts, or data are printed.
    const wfs = await listAll('/workflows');
    const creds = new Map();
    const nodeTypes = new Map();
    for (const w of wfs) {
      const full = await api('GET', `/workflows/${w.id}`);
      for (const n of full.nodes ?? []) {
        nodeTypes.set(`${n.type}@${n.typeVersion}`, (nodeTypes.get(`${n.type}@${n.typeVersion}`) ?? 0) + 1);
        for (const [type, c] of Object.entries(n.credentials ?? {})) creds.set(`${type}|${c.id}`, { type, name: c.name, id: c.id });
      }
    }
    console.log('Credentials referenced by existing workflows:');
    for (const c of creds.values()) console.log(`  ${c.type.padEnd(34)} "${c.name}"  (id ${c.id})`);
    console.log('\nNode types in use (type@version):');
    for (const [t, n] of [...nodeTypes].sort()) console.log(`  ${t}  ×${n}`);
    break;
  }
  case 'push': {
    if (!arg) fail('usage: push <file.json>');
    const wf = JSON.parse(fs.readFileSync(arg, 'utf8'));
    if (!wf.name?.startsWith(PREFIX)) fail(`Workflow name must start with "${PREFIX}" (got "${wf.name}")`);
    const m = manifest();
    if (m[wf.name]) {
      const res = await api('PUT', `/workflows/${m[wf.name]}`, payload(wf));
      console.log(`✔ Updated "${res.name}" (id ${res.id})`);
    } else {
      const existing = (await listAll('/workflows')).find((w) => w.name === wf.name);
      if (existing) fail(`A workflow named "${wf.name}" already exists but wasn't created by this script. Rename one of them first.`);
      const res = await api('POST', '/workflows', payload(wf));
      m[wf.name] = res.id;
      saveManifest(m);
      console.log(`✔ Created "${res.name}" (id ${res.id}), inactive`);
    }
    break;
  }
  case 'get': {
    const wf = await api('GET', `/workflows/${ownedId(arg)}`);
    console.log(JSON.stringify(wf, null, 2));
    break;
  }
  case 'activate':
  case 'deactivate': {
    const res = await api('POST', `/workflows/${ownedId(arg)}/${cmd}`);
    console.log(`✔ ${res.name}: ${res.active ? 'active' : 'inactive'}`);
    break;
  }
  case 'executions': {
    const id = ownedId(arg);
    const res = await api('GET', `/executions?workflowId=${id}&limit=${Number(arg2) || 5}`);
    for (const e of res.data ?? [])
      console.log(`  #${e.id}  ${String(e.status ?? (e.finished ? 'success' : 'error')).padEnd(8)} ${e.mode.padEnd(8)} ${e.startedAt}`);
    break;
  }
  case 'execution': {
    const res = await api('GET', `/executions/${arg}?includeData=true`);
    const wfName = res.workflowData?.name ?? '';
    if (!wfName.startsWith(PREFIX)) fail('That execution is not from a [Portfolio] workflow.');
    const runs = res.data?.resultData?.runData ?? {};
    const err = res.data?.resultData?.error;
    console.log(`Execution #${res.id} of "${wfName}": ${res.status}${err ? ` | ERROR: ${err.message}` : ''}`);
    for (const [node, r] of Object.entries(runs)) {
      const last = r[r.length - 1];
      const items = last?.data?.main?.flatMap((b) => b ?? []) ?? [];
      console.log(`\n── ${node} (${last?.executionStatus ?? 'ok'}, ${items.length} item${items.length === 1 ? '' : 's'})${last?.error ? ` ERROR: ${last.error.message}` : ''}`);
      // Never print secrets that arrive in request headers
      const redact = (o) => JSON.parse(JSON.stringify(o, (k, v) => (/^(x-test-token|x-webhook-secret|authorization|cookie|x-n8n-api-key)$/i.test(k) ? '[REDACTED]' : v)));
      for (const it of items.slice(0, 3)) console.log('   ', JSON.stringify(redact(it.json)).slice(0, 700));
    }
    break;
  }
  default:
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
}
