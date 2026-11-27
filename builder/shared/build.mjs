/**
 * Shared workflows: "[Portfolio] Error Alerts" and the token-protected "[Portfolio] Test Runner".
 *
 * Test Runner actions (POST JSON with header x-test-token):
 *   { action: "ping" }
 *   { action: "error_test" }                                           → deliberately fails (tests Error Alerts)
 *   { action: "sheets_create", title, tabs: { Tab: [headers] }, seed?: { Tab: [[row]] } }
 *   { action: "sheets_prepare", spreadsheetId, tabs, seed?, reset?: [Tab] }  → add missing tabs, (re)write headers/seed, clear rows
 *   { action: "sheets_read", spreadsheetId, tab }
 *   { action: "run", workflow: "<target>", items: [ {...}, ... ] }     → runs a sub-workflow once per item
 */
import { workflow, codeOf, RETRY, rl, CREDS, uuidFrom } from '../lib.mjs';
import { INSTANCE, NAMES, IDS, errorSettings } from '../instance.mjs';
import { gmailSend } from '../lead/build.mjs';

/** Sub-workflows the runner can call. Only those already created on the instance are wired in. */
export const RUN_TARGETS = {
  lead_core: ['leadCore', true],
  lead_followups: ['leadFollowups', true],
  crm: ['crm', true],
  store_core: ['storeCore', true],
  content_core: ['contentCore', true],
  guard: ['guard', true],
  contact_core: ['contactCore', true],
  // Fire-and-forget: starts the workflow and returns immediately (used for the real email-approval test)
  content_core_async: ['contentCore', false],
};

export function buildErrors(exportMode = false) {
  const wf = workflow(NAMES.errors);
  wf.add('On workflow error', 'n8n-nodes-base.errorTrigger', 1, {}, [0, 0]);
  wf.add(
    'Email error alert',
    'n8n-nodes-base.gmail',
    2.2,
    gmailSend(
      exportMode ? 'you@example.com' : INSTANCE.ownerEmail,
      '={{ "⚠️ n8n error in " + $json.workflow.name }}',
      '={{ "Workflow: " + $json.workflow.name + "\\nFailed node: " + ($json.execution.lastNodeExecuted || "?") + "\\nError: " + ($json.execution.error?.message || "unknown") + "\\nMode: " + $json.execution.mode + "\\nExecution: " + ($json.execution.url || $json.execution.id) + "\\n\\nThe input is saved in the failed execution and can be retried from n8n." }}',
    ),
    [240, 0],
    { credentials: CREDS.gmail, ...RETRY },
  );
  wf.chain('On workflow error', 'Email error alert');
  return wf;
}

const sheetsHttp = (method, url, jsonBody) => ({
  method,
  url,
  authentication: 'predefinedCredentialType',
  nodeCredentialType: 'googleSheetsOAuth2Api',
  ...(jsonBody ? { sendBody: true, specifyBody: 'json', jsonBody } : {}),
  options: {},
});

export function buildRunner() {
  const wf = workflow(NAMES.runner);
  errorSettings(wf);
  const S = { credentials: CREDS.sheets };

  wf.add('Test webhook', 'n8n-nodes-base.webhook', 2.1, { httpMethod: 'POST', path: INSTANCE.testPath, responseMode: 'responseNode', options: {} }, [0, 400], { webhookId: uuidFrom('portfolio-test-runner') });
  wf.add(
    'Check token',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `const TOKEN = ${JSON.stringify(INSTANCE.testToken)};\n\n` +
        codeOf(() => {
          // Reject anything without the secret header. This runner is only active during testing.
          // Accepts the test header, or X-Webhook-Secret exactly as the Vercel contact function sends it.
          const req = $input.first().json;
          const token = req.headers['x-test-token'] || req.headers['x-webhook-secret'];
          if (token !== TOKEN) throw new Error('Unauthorized test request');
          const action = req.body?.action || req.query?.action;
          return [{ json: { ...(req.body ?? {}), action } }];
        }),
    },
    [220, 400],
  );
  const ACTIONS = ['ping', 'error_test', 'sheets_create', 'sheets_prepare', 'sheets_read', 'run', 'contact'];
  wf.add('Route by action', 'n8n-nodes-base.switch', 3.4, { mode: 'expression', numberOutputs: ACTIONS.length, output: `={{ ${JSON.stringify(ACTIONS)}.indexOf($json.action) }}` }, [440, 400]);
  wf.add('Respond', 'n8n-nodes-base.respondToWebhook', 1.4, { respondWith: 'allIncomingItems', options: {} }, [1900, 400]);
  wf.chain('Test webhook', 'Check token', 'Route by action');

  // ping
  wf.add('Pong', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { ok: true, at: new Date().toISOString() } }]) }, [700, 0]);
  wf.connect('Route by action', 'Pong', 0);
  wf.connect('Pong', 'Respond');

  // error_test
  wf.add('Force an error', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => { throw new Error('Deliberate test failure to verify the [Portfolio] Error Alerts workflow'); }) }, [700, 120]);
  wf.connect('Route by action', 'Force an error', 1);

  // sheets_create
  wf.add(
    'Create spreadsheet',
    'n8n-nodes-base.httpRequest',
    4.2,
    sheetsHttp('POST', 'https://sheets.googleapis.com/v4/spreadsheets', '={{ JSON.stringify({ properties: { title: $json.title }, sheets: Object.keys($json.tabs).map((t) => ({ properties: { title: t } })) }) }}'),
    [700, 240],
    S,
  );
  wf.add(
    'Write headers + seed',
    'n8n-nodes-base.httpRequest',
    4.2,
    sheetsHttp(
      'POST',
      '={{ "https://sheets.googleapis.com/v4/spreadsheets/" + $json.spreadsheetId + "/values:batchUpdate" }}',
      '={{ JSON.stringify({ valueInputOption: "RAW", data: Object.entries($("Check token").first().json.tabs).map(([t, headers]) => ({ range: t + "!A1", values: [headers, ...((($("Check token").first().json.seed || {})[t]) || [])] })) }) }}',
    ),
    [920, 240],
    S,
  );
  wf.add('Created', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { spreadsheetId: $('Create spreadsheet').first().json.spreadsheetId, url: $('Create spreadsheet').first().json.spreadsheetUrl, tabs: Object.keys($('Check token').first().json.tabs) } }]) }, [1140, 240]);
  wf.connect('Route by action', 'Create spreadsheet', 2);
  wf.chain('Create spreadsheet', 'Write headers + seed', 'Created', 'Respond');

  // sheets_prepare: add missing tabs → clear requested tabs → rewrite headers (+seed)
  wf.add('Get sheet metadata', 'n8n-nodes-base.httpRequest', 4.2, sheetsHttp('GET', '={{ "https://sheets.googleapis.com/v4/spreadsheets/" + $json.spreadsheetId + "?fields=sheets.properties.title" }}'), [700, 400], S);
  wf.add(
    'Plan changes',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        const req = $('Check token').first().json;
        const existing = ($json.sheets ?? []).map((s) => s.properties.title);
        const missing = Object.keys(req.tabs).filter((t) => !existing.includes(t));
        return [{ json: { spreadsheetId: req.spreadsheetId, addRequests: missing.map((title) => ({ addSheet: { properties: { title } } })), missing, clearRanges: (req.reset ?? []).map((t) => `${t}!A2:ZZ`) } }];
      }),
    },
    [920, 400],
  );
  wf.add(
    'Any tabs to add?',
    'n8n-nodes-base.if',
    2.2,
    {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{ id: 'add', leftValue: '={{ $json.addRequests.length }}', rightValue: 0, operator: { type: 'number', operation: 'gt' } }],
        combinator: 'and',
      },
      options: {},
    },
    [1140, 400],
  );
  wf.add('Add tabs', 'n8n-nodes-base.httpRequest', 4.2, sheetsHttp('POST', '={{ "https://sheets.googleapis.com/v4/spreadsheets/" + $json.spreadsheetId + ":batchUpdate" }}', '={{ JSON.stringify({ requests: $json.addRequests }) }}'), [1360, 340], S);
  wf.add('Tabs ready', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: $('Plan changes').first().json }]) }, [1580, 400]);
  wf.add(
    'Clear rows',
    'n8n-nodes-base.httpRequest',
    4.2,
    sheetsHttp('POST', '={{ "https://sheets.googleapis.com/v4/spreadsheets/" + $json.spreadsheetId + "/values:batchClear" }}', '={{ JSON.stringify({ ranges: $json.clearRanges.length ? $json.clearRanges : ["__none__!A1"] }) }}'),
    [1580, 520],
    { ...S, onError: 'continueRegularOutput' },
  );
  wf.add(
    'Rewrite headers + seed',
    'n8n-nodes-base.httpRequest',
    4.2,
    sheetsHttp(
      'POST',
      '={{ "https://sheets.googleapis.com/v4/spreadsheets/" + $("Plan changes").first().json.spreadsheetId + "/values:batchUpdate" }}',
      '={{ JSON.stringify({ valueInputOption: "RAW", data: Object.entries($("Check token").first().json.tabs).map(([t, headers]) => ({ range: t + "!A1", values: [headers, ...((($("Check token").first().json.seed || {})[t]) || [])] })) }) }}',
    ),
    [1800, 520],
    S,
  );
  wf.add('Prepared', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { prepared: true, added: $('Plan changes').first().json.missing, cleared: $('Plan changes').first().json.clearRanges } }]) }, [2020, 520]);
  wf.connect('Route by action', 'Get sheet metadata', 3);
  wf.chain('Get sheet metadata', 'Plan changes', 'Any tabs to add?');
  wf.connect('Any tabs to add?', 'Add tabs', 0);
  wf.connect('Any tabs to add?', 'Tabs ready', 1);
  wf.chain('Add tabs', 'Tabs ready', 'Clear rows', 'Rewrite headers + seed', 'Prepared', 'Respond');

  // sheets_read
  wf.add('Read tab', 'n8n-nodes-base.httpRequest', 4.2, sheetsHttp('GET', '={{ "https://sheets.googleapis.com/v4/spreadsheets/" + $json.spreadsheetId + "/values/" + encodeURIComponent($json.tab) }}'), [700, 700], S);
  wf.add(
    'Rows to objects',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        const [head = [], ...rows] = $json.values ?? [];
        return rows.length ? rows.map((r) => ({ json: Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])) })) : [{ json: { empty: true } }];
      }),
    },
    [920, 700],
  );
  wf.connect('Route by action', 'Read tab', 4);
  wf.chain('Read tab', 'Rows to objects', 'Respond');

  // run: execute a sub-workflow once per item
  const targets = Object.entries(RUN_TARGETS).filter(([, [key]]) => IDS[NAMES[key]]);
  wf.add(
    'Items to run',
    'n8n-nodes-base.code',
    2,
    { jsCode: codeOf(() => { const items = $json.items ?? [{}]; return items.map((i) => ({ json: i })); }) },
    [700, 900],
  );
  wf.add(
    'Route by workflow',
    'n8n-nodes-base.switch',
    3.4,
    { mode: 'expression', numberOutputs: Math.max(targets.length, 1), output: `={{ ${JSON.stringify(targets.map(([t]) => t))}.indexOf($("Check token").first().json.workflow) }}` },
    [920, 900],
  );
  wf.connect('Route by action', 'Items to run', 5);
  wf.connect('Items to run', 'Route by workflow');
  targets.forEach(([target, [key, wait]], i) => {
    const node = `Run ${NAMES[key].replace('[Portfolio] ', '')}${wait ? '' : ' (async)'}`;
    wf.add(node, 'n8n-nodes-base.executeWorkflow', 1.2, { source: 'database', workflowId: rl(IDS[NAMES[key]], 'id'), mode: 'each', options: { waitForSubWorkflow: wait } }, [1160, 760 + i * 120], { onError: 'continueRegularOutput' });
    wf.connect('Route by workflow', node, i);
    wf.connect(node, 'Respond');
  });

  // contact: same payload + status codes as the production Contact · Webhook (for Vercel → n8n tests)
  if (IDS[NAMES.contactCore]) {
    wf.add('Contact submission', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => { const { action, ...body } = $json; return [{ json: { ...body, isTest: true } }]; }) }, [700, 1400]);
    wf.add('Contact via HTTP (test)', 'n8n-nodes-base.executeWorkflow', 1.2, { source: 'database', workflowId: rl(IDS[NAMES.contactCore], 'id'), mode: 'once', options: { waitForSubWorkflow: true } }, [920, 1400]);
    wf.add('Respond with status', 'n8n-nodes-base.respondToWebhook', 1.4, { respondWith: 'json', responseBody: '={{ JSON.stringify({ ok: $json.ok, error: $json.error, fields: $json.fields, retryAfterSec: $json.retryAfterSec, id: $json.id }) }}', options: { responseCode: '={{ $json.status || 500 }}' } }, [1140, 1400]);
    wf.connect('Route by action', 'Contact submission', 6);
    wf.chain('Contact submission', 'Contact via HTTP (test)', 'Respond with status');
  }
  return wf;
}
