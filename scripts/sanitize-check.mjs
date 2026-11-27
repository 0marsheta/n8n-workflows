#!/usr/bin/env node
/**
 * n8n workflow sanitizer & secret scanner
 * =======================================
 * Scans exported n8n workflow JSON files for things that must NOT be
 * published: API keys, tokens, credential IDs, webhook URLs, instance IDs,
 * pinned test data, and personal data (emails, phone numbers, sheet IDs).
 *
 * Usage
 *   node scripts/sanitize-check.mjs                 # scan the current folder
 *   node scripts/sanitize-check.mjs path/to/dir     # scan a folder (recursive) or a single file
 *   node scripts/sanitize-check.mjs --fix <path>    # auto-remove the safe-to-remove items, then re-scan
 *   node scripts/sanitize-check.mjs --strict <path> # treat warnings as errors
 *
 * Exit code 1 when any ERROR remains (so CI/builds stop before publishing).
 * No dependencies. Node 18+.
 *
 * --fix only removes structural n8n metadata (credential IDs, webhookId,
 * instanceId, pinData, workflow id/versionId, staticData, Sheets IDs).
 * Secrets found inside text are NEVER auto-edited: fix those by hand in n8n,
 * then re-export.
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const FIX = args.includes('--fix');
const STRICT = args.includes('--strict');
const targets = args.filter((a) => !a.startsWith('--'));
if (targets.length === 0) targets.push('.');

// ───────────────────────── patterns ─────────────────────────

/** High-confidence secrets → ERROR */
const SECRET_PATTERNS = [
  ['OpenAI API key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Stripe live key', /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/],
  ['Meta / WhatsApp access token', /\bEAA[A-Za-z0-9]{50,}/],
  ['Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['Bearer token', /Bearer\s+(?!\{\{)[A-Za-z0-9._~+/-]{20,}/],
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  [
    'Webhook / callback URL',
    /https?:\/\/[^\s"'<>]*(?:\/webhook(?:-test)?\/|\.app\.n8n\.cloud|hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks|hook\.[a-z0-9]+\.make\.com|hooks\.zapier\.com)[^\s"'<>]*/i,
  ],
];

/** Possible personal / account data → WARNING (review by hand) */
const PII_PATTERNS = [
  ['Email address', /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b|test\.com\b|domain\.com\b|company\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['Phone number', /(?:\+|\b00)\d{1,3}[\s.-]?\d{3,4}[\s.-]?\d{3,4}[\s.-]?\d{0,4}\b|\b01[0125]\d{8}\b/],
  ['Google Sheets/Docs URL', /docs\.google\.com\/(?:spreadsheets|document|presentation)\/d\/[A-Za-z0-9_-]{20,}/],
  ['Airtable base ID', /\bapp(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{14}\b/],
  ['IP address', /\b(?:\d{1,3}\.){3}\d{1,3}\b/],
];

/** Key names whose literal (non-expression) value is almost always a secret */
const SENSITIVE_KEY = /^(?:password|passwd|secret|client_?secret|token|access_?token|api_?key|apikey|authorization|auth|private_?key)$/i;

/** Values that are clearly placeholders or n8n expressions → ignored */
const SAFE_VALUE = /^(?:=?\{\{.*\}\}|=.*\$(?:env|vars|credentials)\b.*|YOUR_[A-Z0-9_]+|REPLACE[_A-Z]*|<[^>]+>|xxx+|\*+|)$/s;

// ───────────────────────── helpers ─────────────────────────

function collectFiles(target) {
  if (!fs.existsSync(target)) return [];
  const stat = fs.statSync(target);
  if (stat.isFile()) return target.endsWith('.json') ? [target] : [];
  const out = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    // Skip dependencies and LOCAL build output (git-ignored, never published)
    if (['node_modules', '.git', 'dist', '.astro', 'out'].includes(entry.name)) continue;
    if (entry.name.endsWith('.local.json') || entry.name === '.portfolio-ids.json') continue;
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full));
    else if (entry.name.endsWith('.json') && !['package.json', 'package-lock.json', 'tsconfig.json'].includes(entry.name))
      out.push(full);
  }
  return out;
}

/** Walk every string value with its JSON path */
function walk(value, pathParts, visit) {
  if (typeof value === 'string') visit(value, pathParts);
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...pathParts, i], visit));
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) walk(v, [...pathParts, k], visit);
}

const fmtPath = (parts) =>
  parts.reduce((s, p) => (typeof p === 'number' ? `${s}[${p}]` : s ? `${s}.${p}` : String(p)), '');

const nodeName = (wf, parts) => {
  if (parts[0] === 'nodes' && typeof parts[1] === 'number') return wf.nodes?.[parts[1]]?.name;
  return undefined;
};

const mask = (s) => (s.length <= 12 ? s : `${s.slice(0, 6)}…${s.slice(-4)}`);

// ───────────────────────── scan ─────────────────────────

function scanWorkflow(wf) {
  const findings = [];
  const add = (level, rule, where, detail = '', fixable = false) => findings.push({ level, rule, where, detail, fixable });

  const isWorkflow = wf && typeof wf === 'object' && Array.isArray(wf.nodes);

  if (isWorkflow) {
    if (wf.meta?.instanceId) add('ERROR', 'n8n instanceId', 'meta.instanceId', 'identifies your n8n instance', true);
    if (wf.pinData && Object.keys(wf.pinData).length)
      add('ERROR', 'Pinned test data', 'pinData', 'may contain real customer/test data', true);
    if (wf.id) add('WARN', 'Workflow id', 'id', 'internal id from your instance', true);
    if (wf.staticData) add('WARN', 'Static data', 'staticData', 'runtime state from your instance', true);
    if (wf.shared) add('WARN', 'Sharing metadata', 'shared', 'project/owner info', true);

    wf.nodes.forEach((node, i) => {
      const where = `nodes[${i}] "${node.name ?? '?'}"`;
      if (node.webhookId) add('ERROR', 'Webhook ID', `${where}.webhookId`, 'reveals your production webhook path', true);
      for (const [type, cred] of Object.entries(node.credentials ?? {})) {
        if (cred && typeof cred === 'object' && cred.id)
          add('ERROR', 'Credential reference', `${where}.credentials.${type}`, `id ${mask(String(cred.id))}`, true);
      }
      for (const key of ['documentId', 'sheetName', 'base', 'table']) {
        const p = node.parameters?.[key];
        const v = typeof p === 'object' ? p?.value : undefined;
        if (typeof v === 'string' && /^[A-Za-z0-9_-]{15,}$/.test(v) && !v.startsWith('YOUR_'))
          add('WARN', 'Resource ID', `${where}.parameters.${key}`, mask(v), true);
      }
    });
  }

  walk(wf, [], (str, parts) => {
    const key = String(parts[parts.length - 1] ?? '');
    const where = fmtPath(parts) + (nodeName(wf, parts) ? `  (node "${nodeName(wf, parts)}")` : '');
    if (SAFE_VALUE.test(str.trim())) return;

    if (SENSITIVE_KEY.test(key)) add('ERROR', `Literal value in "${key}"`, where, mask(str));

    for (const [rule, re] of SECRET_PATTERNS) {
      const m = str.match(re);
      if (m) add('ERROR', rule, where, mask(m[0]));
    }
    // Skip PII checks on positions/ids/type names to reduce noise
    if (['id', 'type', 'typeVersion', 'versionId', 'instanceId'].includes(key)) return;
    for (const [rule, re] of PII_PATTERNS) {
      const m = str.match(re);
      if (m) add('WARN', rule, where, mask(m[0]));
    }
  });

  return findings;
}

// ───────────────────────── fix ─────────────────────────

function fixWorkflow(wf) {
  if (!wf || !Array.isArray(wf.nodes)) return wf;
  if (wf.meta) delete wf.meta.instanceId;
  if (wf.pinData) wf.pinData = {};
  delete wf.id;
  delete wf.versionId;
  delete wf.shared;
  if (wf.staticData) wf.staticData = null;
  for (const node of wf.nodes) {
    delete node.webhookId;
    for (const [type, cred] of Object.entries(node.credentials ?? {})) {
      node.credentials[type] = { name: `YOUR_${type.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}_CREDENTIAL` };
      void cred;
    }
    for (const key of ['documentId', 'sheetName', 'base', 'table']) {
      const p = node.parameters?.[key];
      if (
        p &&
        typeof p === 'object' &&
        typeof p.value === 'string' &&
        /^[A-Za-z0-9_-]{15,}$/.test(p.value) &&
        !p.value.startsWith('YOUR_')
      ) {
        p.value = `YOUR_${key.toUpperCase()}`;
        delete p.cachedResultUrl;
        delete p.cachedResultName;
      }
    }
  }
  return wf;
}

// ───────────────────────── main ─────────────────────────

const files = targets.flatMap(collectFiles);
const missing = targets.filter((t) => !fs.existsSync(t));
const c = {
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};

console.log(c.bold('\n🔎 n8n workflow sanitizer'));
for (const m of missing) console.log(c.dim(`  (skipped missing path: ${m})`));
if (files.length === 0) {
  console.log(c.green('  No workflow JSON files found. Nothing to check.\n'));
  process.exit(0);
}

let errors = 0;
let warnings = 0;

for (const file of files) {
  let wf;
  try {
    wf = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`\n${c.red('✖')} ${file}\n   ${c.red('ERROR')} Invalid JSON: ${e.message}`);
    errors++;
    continue;
  }

  if (FIX) {
    const before = JSON.stringify(wf);
    fixWorkflow(wf);
    if (JSON.stringify(wf) !== before) {
      fs.writeFileSync(file, JSON.stringify(wf, null, 2) + '\n');
      console.log(c.green(`  ✔ auto-fixed structural metadata in ${file}`));
    }
  }

  const findings = scanWorkflow(wf);
  const e = findings.filter((f) => f.level === 'ERROR').length;
  const w = findings.length - e;
  errors += e;
  warnings += w;

  if (!findings.length) {
    console.log(`${c.green('✔')} ${file}`);
    continue;
  }
  console.log(`\n${e ? c.red('✖') : c.yellow('!')} ${file}`);
  for (const f of findings) {
    const tag = f.level === 'ERROR' ? c.red('ERROR') : c.yellow('WARN ');
    const fix = f.fixable ? c.dim(' [--fix]') : '';
    console.log(`   ${tag} ${f.rule}${fix}\n         ${c.dim(f.where)}${f.detail ? c.dim(`  →  ${f.detail}`) : ''}`);
  }
}

console.log(
  `\n${files.length} file(s) · ${errors ? c.red(`${errors} error(s)`) : c.green('0 errors')} · ${
    warnings ? c.yellow(`${warnings} warning(s)`) : '0 warnings'
  }`,
);
if (errors || (STRICT && warnings)) {
  console.log(
    c.red('\nNot safe to publish.') +
      ' Run with --fix for metadata, and remove secrets/personal data in n8n before re-exporting.\n',
  );
  process.exit(1);
}
if (warnings) console.log(c.yellow('Review the warnings above before publishing.\n'));
else console.log(c.green('Safe to publish.\n'));
