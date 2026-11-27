/**
 * Small helpers for generating n8n workflow JSON from code.
 * Keeps node definitions short and readable, and Code-node JavaScript
 * in real functions (so it can be unit-tested locally too).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Credentials on YOUR instance (referenced by id + name, never secrets).
 * Kept in builder/credentials.local.json (git-ignored). Without it, placeholders are used
 * and you pick the credentials in the n8n editor after importing.
 */
const CREDS_FILE = new URL('./credentials.local.json', import.meta.url);
export const CREDS = fs.existsSync(CREDS_FILE)
  ? JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'))
  : {
      openAi: { openAiApi: { id: 'YOUR_OPENAI_CREDENTIAL_ID', name: 'OpenAI account' } },
      gmail: { gmailOAuth2: { id: 'YOUR_GMAIL_CREDENTIAL_ID', name: 'Gmail account' } },
      sheets: { googleSheetsOAuth2Api: { id: 'YOUR_SHEETS_CREDENTIAL_ID', name: 'Google Sheets account' } },
    };

/** Deterministic node ids so re-pushing a workflow keeps the same node identity. */
const nid = (wf, name) => {
  const h = crypto.createHash('sha1').update(`${wf}:${name}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

export function workflow(name) {
  const nodes = [];
  const connections = {};
  const api = {
    name,
    settings: { executionOrder: 'v1', saveManualExecutions: true, saveDataErrorExecution: 'all', saveDataSuccessExecution: 'all' },
    /** add(name, type, typeVersion, parameters, [x,y], extra) → returns name for chaining */
    add(nodeName, type, typeVersion, parameters, position, extra = {}) {
      nodes.push({ id: nid(name, nodeName), name: nodeName, type, typeVersion, position, parameters, ...extra });
      return nodeName;
    },
    /** connect(from, to, outputIndex = 0, kind = 'main', inputIndex = 0) */
    connect(from, to, output = 0, kind = 'main', input = 0) {
      connections[from] ??= {};
      connections[from][kind] ??= [];
      while (connections[from][kind].length <= output) connections[from][kind].push([]);
      connections[from][kind][output].push({ node: to, type: kind, index: input });
    },
    chain(...names) {
      for (let i = 0; i < names.length - 1; i++) api.connect(names[i], names[i + 1]);
    },
    toJSON() {
      return { name, nodes, connections, settings: api.settings };
    },
  };
  return api;
}

/** Turn a JS function into Code-node source: the function BODY becomes the code. */
export function codeOf(fn, preamble = '') {
  const src = fn.toString();
  const arrow = src.indexOf('=>');
  const head = arrow >= 0 ? src.slice(arrow + 2).trimStart() : '';
  // Expression-bodied arrow: () => [ ... ]  →  return [ ... ];
  if (arrow >= 0 && !head.startsWith('{')) return (preamble + 'return ' + head.replace(/;?\s*$/, ';')).trim() + '\n';
  const body = src.slice(src.indexOf('{') + 1, src.lastIndexOf('}'));
  const lines = body.split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  return (preamble + lines.map((l) => l.slice(indent)).join('\n')).trim() + '\n';
}

/** Serialize helper functions so they can be injected at the top of Code nodes. */
export const inject = (...fns) => fns.map((f) => f.toString()).join('\n\n') + '\n\n';

export function write(dir, file, wf) {
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, file);
  fs.writeFileSync(out, JSON.stringify(wf.toJSON ? wf.toJSON() : wf, null, 2) + '\n');
  return out;
}

/** Deterministic RFC-4122-shaped UUID from a label (stable webhook ids across re-pushes). */
export const uuidFrom = (label) => {
  const h = crypto.createHash('sha1').update(label).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** Common node-level settings */
export const RETRY = { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 };
export const rl = (value, mode = 'id') => ({ __rl: true, mode, value });
