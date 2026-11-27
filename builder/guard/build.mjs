/**
 * "[Portfolio] Abuse Guard" (sub-workflow): sliding-window rate limits per key / IP / global.
 * "[Portfolio] Contact · Core" (sub-workflow): validate → spam → rate limit → dedupe → log → notify owner.
 * "[Portfolio] Contact · Webhook" (OFF until go-live): Header-Auth webhook called by the Vercel function.
 *
 * Shared settings: builder/guard/config.local.json  { sheetId, webhookAuthCredential }
 * The Header Auth credential (the shared secret) is created by the owner in n8n; never by scripts.
 */
import path from 'node:path';
import { workflow, codeOf, inject, RETRY, rl, CREDS, uuidFrom } from '../lib.mjs';
import { INSTANCE, NAMES, idOf, projectConfig, errorSettings, BUILDER } from '../instance.mjs';
import { gmailSend, sheetsAppend, ifTrue } from '../lead/build.mjs';
import { GUARD_LIMITS, guardHash, guardDecide, validateContact, contactSpamCheck, BUDGETS, RATELOG_COLUMNS, SUBMISSION_COLUMNS } from './logic.mjs';

export const GUARD_CONFIG = projectConfig(path.join(BUILDER, 'guard'), { sheetId: '', webhookAuthCredential: null });

/** Webhook-node options shared by every public entry point. */
export const authWebhook = (wfPath, exportMode, extra = {}) => ({
  params: { httpMethod: 'POST', path: wfPath, authentication: 'headerAuth', responseMode: 'responseNode', options: { rawBody: false } },
  extra: {
    ...(exportMode ? {} : { webhookId: uuidFrom(`portfolio-${wfPath}`) }),
    ...(!exportMode && GUARD_CONFIG.webhookAuthCredential ? { credentials: { httpHeaderAuth: GUARD_CONFIG.webhookAuthCredential } } : {}),
    ...extra,
  },
});

/** Execute-Workflow node that calls the guard. Input item must carry { scope, key, ip }. */
export const guardCall = (wf, name, pos, exportMode) =>
  wf.add(name, 'n8n-nodes-base.executeWorkflow', 1.2, { source: 'database', workflowId: rl(idOf('guard', exportMode), 'id'), mode: 'once', options: { waitForSubWorkflow: true } }, pos, RETRY);

export function buildGuard(exportMode = false) {
  const wf = workflow(NAMES.guard);
  errorSettings(wf, exportMode);
  const doc = rl(exportMode ? 'YOUR_GOOGLE_SHEET_ID' : GUARD_CONFIG.sheetId, 'id');
  wf.add('When called', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, { inputSource: 'passthrough' }, [0, 200]);
  wf.add(
    'Prepare request',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `// ── LIMITS per scope: [max requests, window in minutes] ──\nconst LIMITS = ${JSON.stringify(GUARD_LIMITS, null, 2)};\n\n` +
        codeOf(() => {
          const r = $input.first().json;
          if (!LIMITS[r.scope]) throw new Error(`Unknown guard scope "${r.scope}"`);
          return [{ json: { scope: r.scope, key: String(r.key ?? ''), ip: String(r.ip ?? ''), now: r.now || new Date().toISOString(), limits: LIMITS[r.scope] } }];
        }),
    },
    [220, 200],
  );
  wf.add('Recent requests (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, { operation: 'read', documentId: doc, sheetName: rl('RateLog', 'name'), filtersUI: { values: [{ lookupColumn: 'scope', lookupValue: '={{ $json.scope }}' }] }, options: {} }, [440, 200], { credentials: CREDS.sheets, alwaysOutputData: true, executeOnce: true, ...RETRY });
  wf.add(
    'Decide',
    'n8n-nodes-base.code',
    2,
    { jsCode: inject(guardHash, guardDecide) + codeOf(() => { const req = $('Prepare request').first().json; const d = guardDecide($input.all().map((i) => i.json), req, req.limits); return [{ json: { ...d, scope: req.scope } }]; }) },
    [660, 200],
  );
  wf.add('Allowed?', 'n8n-nodes-base.if', 2.2, ifTrue('allowed', '={{ $json.allowed }}'), [880, 200]);
  wf.add('Rows to log', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => $json.rowsToLog.map((r) => ({ json: r }))) }, [1100, 100]);
  wf.add('Log request (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsAppend(doc, 'RateLog'), [1320, 100], { credentials: CREDS.sheets, ...RETRY });
  wf.add('Result: allowed', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { allowed: true, scope: $('Decide').first().json.scope } }]) }, [1540, 100]);
  wf.add('Result: blocked', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { allowed: false, scope: $json.scope, reason: $json.reason, retryAfterSec: $json.retryAfterSec } }]) }, [1100, 300]);
  wf.chain('When called', 'Prepare request', 'Recent requests (Sheets)', 'Decide', 'Allowed?');
  wf.connect('Allowed?', 'Rows to log', 0);
  wf.connect('Allowed?', 'Result: blocked', 1);
  wf.chain('Rows to log', 'Log request (Sheets)', 'Result: allowed');
  return wf;
}

export function buildContactCore(exportMode = false) {
  const wf = workflow(NAMES.contactCore);
  errorSettings(wf, exportMode);
  const doc = rl(exportMode ? 'YOUR_GOOGLE_SHEET_ID' : GUARD_CONFIG.sheetId, 'id');
  const S = { credentials: CREDS.sheets, ...RETRY };
  const row = (status) =>
    `const COLUMNS = ${JSON.stringify(SUBMISSION_COLUMNS)};\n\n` +
    codeOf(() => {
      const s = $('Validate & classify').first().json;
      const g = $input.first().json;
      const r = { submission_id: s.id, received_at: s.receivedAt, ...s.data, ip_hash: s.ipHash, status: __STATUS__, reason: s.spamReason || g.reason || '', is_test: s.isTest };
      return [{ json: Object.fromEntries(COLUMNS.map((k) => [k, r[k] ?? ''])) }];
    }).replace('__STATUS__', JSON.stringify(status));

  wf.add('When called with a submission', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, { inputSource: 'passthrough' }, [0, 300]);
  wf.add(
    'Validate & classify',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `// ── CONFIG ──\nconst CONFIG = ${JSON.stringify({ ownerEmail: exportMode ? 'you@example.com' : INSTANCE.ownerEmail }, null, 2)};\nconst BUDGETS = ${JSON.stringify(BUDGETS)};\n\n` +
        inject(validateContact, contactSpamCheck, guardHash).replace(/export const BUDGETS[^;]+;/, '') +
        codeOf(() => {
          // Defense in depth: the Vercel function already validated, but n8n never trusts its caller.
          const input = $input.first().json;
          const v = validateContact(input);
          const spam = v.valid ? contactSpamCheck(v.data) : { isSpam: false, reason: '' };
          const outcome = !v.valid ? 'invalid' : spam.isSpam ? 'spam' : 'ok';
          return [{ json: { outcome, fields: v.fields, data: v.data, spamReason: spam.reason, id: 'S-' + guardHash(v.data.email + '|' + v.data.description), contentHash: guardHash(v.data.description), ipHash: String(input.ipHash ?? '').slice(0, 32), receivedAt: new Date().toISOString(), isTest: Boolean(input.isTest), config: CONFIG } }];
        }),
    },
    [220, 300],
  );
  wf.add('Route', 'n8n-nodes-base.switch', 3.4, { mode: 'expression', numberOutputs: 3, output: "={{ ['invalid','spam','ok'].indexOf($json.outcome) }}" }, [440, 300]);

  // invalid → 400
  wf.add('Result: invalid (400)', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { status: 400, ok: false, error: 'validation', fields: $json.fields } }]) }, [700, 60]);
  // spam → log silently, answer 200 (don't teach bots what's filtered)
  wf.add('Spam row', 'n8n-nodes-base.code', 2, { jsCode: row('spam') }, [700, 200]);
  wf.add('Log spam (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsAppend(doc, 'Submissions'), [920, 200], S);
  wf.add('Result: spam (200)', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { status: 200, ok: true, filtered: 'spam' } }]) }, [1140, 200]);
  // ok → rate limit
  wf.add('Guard input', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { scope: 'contact', key: $json.data.email, ip: $json.ipHash } }]) }, [700, 400]);
  guardCall(wf, 'Rate limit (Abuse Guard)', [920, 400], exportMode);
  wf.add('Within limits?', 'n8n-nodes-base.if', 2.2, ifTrue('ok', '={{ $json.allowed }}'), [1140, 400]);
  wf.add('Rate-limited row', 'n8n-nodes-base.code', 2, { jsCode: row('rate_limited') }, [1360, 540]);
  wf.add('Log rate-limited (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsAppend(doc, 'Submissions'), [1580, 540], S);
  wf.add('Result: too many (429)', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { status: 429, ok: false, error: 'rate_limited', retryAfterSec: $('Rate limit (Abuse Guard)').first().json.retryAfterSec } }]) }, [1800, 540]);
  // dedupe
  wf.add('Earlier submissions (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, { operation: 'read', documentId: doc, sheetName: rl('Submissions', 'name'), filtersUI: { values: [{ lookupColumn: 'email', lookupValue: '={{ $("Validate & classify").first().json.data.email }}' }] }, options: {} }, [1360, 360], { ...S, alwaysOutputData: true });
  wf.add(
    'Duplicate?',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        // Same person, same message, accepted in the last 24h → don't notify twice.
        const s = $('Validate & classify').first().json;
        const day = Date.now() - 24 * 3600 * 1000;
        const dup = $input.all().some((i) => i.json.submission_id === s.id && i.json.status === 'accepted' && new Date(i.json.received_at).getTime() > day);
        return [{ json: { duplicate: dup } }];
      }),
    },
    [1580, 360],
  );
  wf.add('New message?', 'n8n-nodes-base.if', 2.2, ifTrue('new', '={{ !$json.duplicate }}'), [1800, 360]);
  wf.add('Result: duplicate (200)', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { status: 200, ok: true, duplicate: true } }]) }, [2020, 460]);
  wf.add('Accepted row', 'n8n-nodes-base.code', 2, { jsCode: row('accepted') }, [2020, 260]);
  wf.add('Save submission (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsAppend(doc, 'Submissions'), [2240, 260], S);
  wf.add(
    'Email me the inquiry',
    'n8n-nodes-base.gmail',
    2.2,
    gmailSend(
      '={{ $("Validate & classify").first().json.config.ownerEmail }}',
      '={{ ($json.is_test ? "[TEST] " : "") + "New project inquiry: " + $json.name + ($json.company ? " (" + $json.company + ")" : "") + " · " + $json.budget }}',
      '={{ "Name: " + $json.name + "\\nEmail: " + $json.email + "\\nCompany: " + ($json.company || "-") + "\\nBudget: " + $("Validate & classify").first().json.data.budgetLabel + "\\nPage: " + ($json.page || "-") + "\\nReceived: " + $json.received_at + "\\nID: " + $json.submission_id + "\\n\\n" + $json.description + "\\n\\n(Reply to this email to answer them directly.)" }}',
      { replyTo: '={{ $json.email }}' },
    ),
    [2460, 260],
    { credentials: CREDS.gmail, ...RETRY, onError: 'continueRegularOutput' },
  );
  wf.add('Result: accepted (200)', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { status: 200, ok: true, id: $('Accepted row').first().json.submission_id, notified: !$json.error } }]) }, [2680, 260]);

  wf.chain('When called with a submission', 'Validate & classify', 'Route');
  wf.connect('Route', 'Result: invalid (400)', 0);
  wf.connect('Route', 'Spam row', 1);
  wf.chain('Spam row', 'Log spam (Sheets)', 'Result: spam (200)');
  wf.connect('Route', 'Guard input', 2);
  wf.chain('Guard input', 'Rate limit (Abuse Guard)', 'Within limits?');
  wf.connect('Within limits?', 'Earlier submissions (Sheets)', 0);
  wf.connect('Within limits?', 'Rate-limited row', 1);
  wf.chain('Rate-limited row', 'Log rate-limited (Sheets)', 'Result: too many (429)');
  wf.chain('Earlier submissions (Sheets)', 'Duplicate?', 'New message?');
  wf.connect('New message?', 'Accepted row', 0);
  wf.connect('New message?', 'Result: duplicate (200)', 1);
  wf.chain('Accepted row', 'Save submission (Sheets)', 'Email me the inquiry', 'Result: accepted (200)');
  return wf;
}

export function buildContactWebhook(exportMode = false) {
  const wf = workflow(NAMES.contactWebhook);
  errorSettings(wf, exportMode);
  const hook = authWebhook('portfolio-contact', exportMode);
  wf.add('Contact form (Header Auth)', 'n8n-nodes-base.webhook', 2.1, hook.params, [0, 0], hook.extra);
  wf.add('Submission', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { ...($json.body ?? {}), isTest: false } }]) }, [220, 0]);
  wf.add('Process (Contact · Core)', 'n8n-nodes-base.executeWorkflow', 1.2, { source: 'database', workflowId: rl(idOf('contactCore', exportMode), 'id'), mode: 'once', options: { waitForSubWorkflow: true } }, [440, 0]);
  wf.add('Respond', 'n8n-nodes-base.respondToWebhook', 1.4, { respondWith: 'json', responseBody: '={{ JSON.stringify({ ok: $json.ok, error: $json.error, fields: $json.fields, retryAfterSec: $json.retryAfterSec }) }}', options: { responseCode: '={{ $json.status || 500 }}' } }, [660, 0]);
  wf.chain('Contact form (Header Auth)', 'Submission', 'Process (Contact · Core)', 'Respond');
  return wf;
}

export function buildGuardSet(exportMode = false) {
  return {
    'guard.json': buildGuard(exportMode),
    'contact-core.json': buildContactCore(exportMode),
    'contact-webhook.json': buildContactWebhook(exportMode),
  };
}

export const securitySheetSpec = { tabs: { RateLog: RATELOG_COLUMNS, Submissions: SUBMISSION_COLUMNS } };
