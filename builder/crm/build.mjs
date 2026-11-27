/**
 * "[Portfolio] CRM · Upsert Contact": a swappable CRM module.
 *
 * Input (one item):  { provider?, contact: { email, firstName, lastName, company, phone, source },
 *                      lead: { leadId, score, status, intent }, note }
 * Output (one item): { provider, contactId, created }
 *
 * provider "sheets"  → Google Sheets tabs "Contacts" (one row per email) + "Activity" (every touchpoint)
 * provider "hubspot" → HubSpot CRM v3 REST API: batch upsert by email + note associated to the contact
 *
 * Switching CRM = change CONFIG.defaultProvider (or pass `provider`). Callers never change.
 */
import { workflow, codeOf, RETRY, rl, CREDS } from '../lib.mjs';
import { NAMES, errorSettings } from '../instance.mjs';

export const CONTACT_COLUMNS = [
  'email', 'first_name', 'last_name', 'company', 'phone', 'lead_status', 'last_score', 'last_intent',
  'last_lead_id', 'first_source', 'first_seen', 'last_seen', 'lead_count',
];
export const ACTIVITY_COLUMNS = ['at', 'email', 'lead_id', 'type', 'score', 'status', 'note'];

export function buildCrm(c, exportMode = false) {
  const wf = workflow(NAMES.crm);
  errorSettings(wf, exportMode);
  const doc = rl(exportMode ? 'YOUR_GOOGLE_SHEET_ID' : c.sheetId, 'id');

  wf.add('When called with a contact', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, { inputSource: 'passthrough' }, [0, 200]);
  wf.add(
    'Pick provider',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `// ── CONFIG ──\nconst CONFIG = ${JSON.stringify({ defaultProvider: exportMode ? 'sheets' : c.provider }, null, 2)};\n\n` +
        codeOf(() => {
          const input = $input.first().json;
          const provider = input.provider || CONFIG.defaultProvider;
          if (!['sheets', 'hubspot'].includes(provider)) throw new Error(`Unknown CRM provider "${provider}"`);
          if (!input.contact?.email) throw new Error('CRM upsert needs contact.email');
          return [{ json: { ...input, provider, contact: { ...input.contact, email: input.contact.email.toLowerCase() } } }];
        }),
    },
    [220, 200],
  );
  wf.add('Route by provider', 'n8n-nodes-base.switch', 3.4, { mode: 'expression', numberOutputs: 2, output: "={{ ['sheets','hubspot'].indexOf($json.provider) }}" }, [440, 200]);

  // ── Google Sheets provider ──
  wf.add(
    'Find contact (Sheets)',
    'n8n-nodes-base.googleSheets',
    4.7,
    { operation: 'read', documentId: doc, sheetName: rl('Contacts', 'name'), filtersUI: { values: [{ lookupColumn: 'email', lookupValue: '={{ $json.contact.email }}' }] }, options: {} },
    [680, 60],
    { credentials: CREDS.sheets, alwaysOutputData: true, ...RETRY },
  );
  wf.add(
    'Merge contact record',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `const COLUMNS = ${JSON.stringify(CONTACT_COLUMNS)};\n\n` +
        codeOf(() => {
          // Keep first-seen data, refresh the latest lead data, count leads per contact.
          const input = $('Pick provider').first().json;
          const existing = $input.all().map((i) => i.json).find((r) => r.email);
          const { contact, lead = {} } = input;
          const now = new Date().toISOString();
          const row = {
            email: contact.email,
            first_name: contact.firstName || existing?.first_name || '',
            last_name: contact.lastName || existing?.last_name || '',
            company: contact.company || existing?.company || '',
            phone: contact.phone || existing?.phone || '',
            lead_status: lead.status ?? existing?.lead_status ?? '',
            last_score: lead.score ?? '',
            last_intent: lead.intent ?? '',
            last_lead_id: lead.leadId ?? '',
            first_source: existing?.first_source || contact.source || '',
            first_seen: existing?.first_seen || now,
            last_seen: now,
            lead_count: (Number(existing?.lead_count) || 0) + 1,
          };
          return [{ json: Object.fromEntries(COLUMNS.map((k) => [k, row[k]])), pairedItem: 0 }];
        }),
    },
    [900, 60],
  );
  wf.add(
    'Upsert contact (Sheets)',
    'n8n-nodes-base.googleSheets',
    4.7,
    {
      operation: 'appendOrUpdate',
      documentId: doc,
      sheetName: rl('Contacts', 'name'),
      columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: ['email'], schema: [] },
      options: { cellFormat: 'RAW', handlingExtraData: 'ignoreIt' },
    },
    [1120, 60],
    { credentials: CREDS.sheets, ...RETRY },
  );
  wf.add(
    'Activity entry',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        const { contact, lead = {}, note = '' } = $('Pick provider').first().json;
        return [{ json: { at: new Date().toISOString(), email: contact.email, lead_id: lead.leadId ?? '', type: lead.type ?? 'lead_scored', score: lead.score ?? '', status: lead.status ?? '', note: String(note).slice(0, 2000) } }];
      }),
    },
    [1340, 60],
  );
  wf.add(
    'Log activity (Sheets)',
    'n8n-nodes-base.googleSheets',
    4.7,
    {
      operation: 'append',
      documentId: doc,
      sheetName: rl('Activity', 'name'),
      columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
      options: { cellFormat: 'RAW', handlingExtraData: 'ignoreIt' },
    },
    [1560, 60],
    { credentials: CREDS.sheets, ...RETRY },
  );
  wf.add(
    'Result (Sheets)',
    'n8n-nodes-base.code',
    2,
    { jsCode: codeOf(() => [{ json: { provider: 'sheets', contactId: $('Merge contact record').first().json.email, created: Number($('Merge contact record').first().json.lead_count) === 1 } }]) },
    [1780, 60],
  );

  // ── HubSpot provider (REST API; needs a "HubSpot App Token" credential) ──
  const hsCreds = !exportMode && c.hubspotCredential ? { hubspotAppToken: c.hubspotCredential } : undefined;
  const hsHttp = (url, jsonBody) => ({
    method: 'POST',
    url,
    authentication: 'predefinedCredentialType',
    nodeCredentialType: 'hubspotAppToken',
    sendBody: true,
    specifyBody: 'json',
    jsonBody,
    options: { timeout: 15000 },
  });
  wf.add(
    'HubSpot: upsert contact',
    'n8n-nodes-base.httpRequest',
    4.2,
    hsHttp(
      'https://api.hubapi.com/crm/v3/objects/contacts/batch/upsert',
      '={{ JSON.stringify({ inputs: [{ idProperty: "email", id: $json.contact.email, properties: Object.fromEntries(Object.entries({ email: $json.contact.email, firstname: $json.contact.firstName, lastname: $json.contact.lastName, company: $json.contact.company, phone: $json.contact.phone, hs_lead_status: ({ hot: "OPEN", unqualified: "UNQUALIFIED" })[$json.lead?.status] || "NEW" }).filter(([k, v]) => v)) }] }) }}',
    ),
    [680, 340],
    { credentials: hsCreds, ...RETRY },
  );
  wf.add(
    'HubSpot: add note',
    'n8n-nodes-base.httpRequest',
    4.2,
    hsHttp(
      'https://api.hubapi.com/crm/v3/objects/notes',
      '={{ JSON.stringify({ properties: { hs_timestamp: new Date().toISOString(), hs_note_body: $("Pick provider").first().json.note }, associations: [{ to: { id: $json.results[0].id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }] }] }) }}',
    ),
    [900, 340],
    { credentials: hsCreds, ...RETRY },
  );
  wf.add(
    'Result (HubSpot)',
    'n8n-nodes-base.code',
    2,
    { jsCode: codeOf(() => [{ json: { provider: 'hubspot', contactId: String($('HubSpot: upsert contact').first().json.results?.[0]?.id ?? ''), created: $('HubSpot: upsert contact').first().json.results?.[0]?.new ?? null } }]) },
    [1120, 340],
  );

  wf.chain('When called with a contact', 'Pick provider', 'Route by provider');
  wf.connect('Route by provider', 'Find contact (Sheets)', 0);
  wf.chain('Find contact (Sheets)', 'Merge contact record', 'Upsert contact (Sheets)', 'Activity entry', 'Log activity (Sheets)', 'Result (Sheets)');
  wf.connect('Route by provider', 'HubSpot: upsert contact', 1);
  wf.chain('HubSpot: upsert contact', 'HubSpot: add note', 'Result (HubSpot)');
  return wf;
}
