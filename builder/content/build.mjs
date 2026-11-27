/**
 * Workflows for "AI Content Automation".
 *   Core (sub-workflow): brief → 3 ideas → platform drafts → rules enforced in code →
 *                        saved for review → human approval by email → ready to publish / rejected
 *   Weekly Briefs (schedule, OFF until go-live): picks up new briefs from the sheet every Monday
 */
import path from 'node:path';
import { workflow, codeOf, inject, RETRY, rl, CREDS } from '../lib.mjs';
import { INSTANCE, NAMES, idOf, projectConfig, errorSettings, BUILDER } from '../instance.mjs';
import { sheetsAppend, sheetsUpdate } from '../lead/build.mjs';
import { brandFromRows, normalizeHashtag, fitTo, enforceRules, approvalMessage, PLATFORM_RULES, BRAND_COLUMNS, BRIEF_COLUMNS, CONTENT_COLUMNS } from './logic.mjs';

export const CONTENT_CONFIG = projectConfig(path.join(BUILDER, 'content'), { sheetId: '', approvalWaitHours: 48 });

const cfg = (exportMode) => ({
  ...CONTENT_CONFIG,
  ownerEmail: exportMode ? 'you@example.com' : INSTANCE.ownerEmail,
  model: INSTANCE.model,
  ...(exportMode ? { sheetId: 'YOUR_GOOGLE_SHEET_ID' } : {}),
});

const IDEAS_PROMPT = `You are a content strategist for a small business. Using the BRAND guidelines, propose 3 distinct post angles for the brief.
Each idea needs: "title" (max 8 words), "hook" (the first line a reader sees, max 20 words), "why_it_works" (one sentence).
Return "best_index": the 0-based index of the idea most likely to resonate with the audience and serve the goal.
Follow the brand tone. Never use banned words. No made-up statistics, client names or results.`;

const IDEAS_SCHEMA = {
  type: 'object',
  properties: {
    ideas: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'object', properties: { title: { type: 'string' }, hook: { type: 'string' }, why_it_works: { type: 'string' } }, required: ['title', 'hook', 'why_it_works'], additionalProperties: false } },
    best_index: { type: 'number' },
  },
  required: ['ideas', 'best_index'],
  additionalProperties: false,
};

const DRAFT_PROMPT = `Write platform-specific drafts for the chosen angle, following the BRAND guidelines.
- linkedin: 120–220 words, short paragraphs, practical, ends with a question or soft CTA. 0–3 hashtags.
- x: one post under 240 characters, punchy. 0–2 hashtags.
- instagram: caption of 60–120 words, friendly, line breaks, ends with a CTA. 3–5 hashtags.
- video_script: a 30–45 second vertical video: "hook" (spoken first line), 3–5 "scenes" (what is said/shown), "cta".
Rules: no links, no made-up statistics, client names or results, never use banned words. Hashtags without spaces.`;

const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    linkedin: { type: 'object', properties: { text: { type: 'string' }, hashtags: { type: 'array', items: { type: 'string' } } }, required: ['text', 'hashtags'], additionalProperties: false },
    x: { type: 'object', properties: { text: { type: 'string' }, hashtags: { type: 'array', items: { type: 'string' } } }, required: ['text', 'hashtags'], additionalProperties: false },
    instagram: { type: 'object', properties: { caption: { type: 'string' }, hashtags: { type: 'array', items: { type: 'string' } } }, required: ['caption', 'hashtags'], additionalProperties: false },
    video_script: { type: 'object', properties: { hook: { type: 'string' }, scenes: { type: 'array', items: { type: 'string' } }, cta: { type: 'string' } }, required: ['hook', 'scenes', 'cta'], additionalProperties: false },
  },
  required: ['linkedin', 'x', 'instagram', 'video_script'],
  additionalProperties: false,
};

function aiChain(wf, name, pos, promptExpr, system, schema, c) {
  wf.add(name, '@n8n/n8n-nodes-langchain.chainLlm', 1.9, { promptType: 'define', text: promptExpr, hasOutputParser: true, messages: { messageValues: [{ message: system }] } }, pos, RETRY);
  wf.add(`${name} · model`, '@n8n/n8n-nodes-langchain.lmChatOpenAi', 1.3, { model: rl(c.model, 'list'), responsesApiEnabled: false, options: { timeout: 120000, maxRetries: 2 } }, [pos[0] - 20, pos[1] + 200], { credentials: CREDS.openAi });
  wf.add(`${name} · schema`, '@n8n/n8n-nodes-langchain.outputParserStructured', 1.3, { schemaType: 'manual', inputSchema: JSON.stringify(schema, null, 2), autoFix: true }, [pos[0] + 140, pos[1] + 200]);
  wf.connect(`${name} · model`, name, 0, 'ai_languageModel');
  wf.connect(`${name} · model`, `${name} · schema`, 0, 'ai_languageModel');
  wf.connect(`${name} · schema`, name, 0, 'ai_outputParser');
}

function buildCore(c, exportMode) {
  const wf = workflow(NAMES.contentCore);
  errorSettings(wf, exportMode);
  const doc = rl(c.sheetId, 'id');
  const S = { credentials: CREDS.sheets, ...RETRY };

  wf.add('When called with a brief', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, { inputSource: 'passthrough' }, [0, 300]);
  wf.add(
    'Normalize brief',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `// ── CONFIG ──\nconst CONFIG = ${JSON.stringify({ ownerEmail: c.ownerEmail, approvalWaitHours: c.approvalWaitHours, allPlatforms: Object.keys(PLATFORM_RULES) }, null, 2)};\n\n` +
        codeOf(() => {
          // approval: "email" (real human review) | "auto_approve" / "auto_reject" (automated tests only)
          const b = $input.first().json;
          const platforms = String(b.platforms || CONFIG.allPlatforms.join(',')).split(',').map((p) => p.trim().toLowerCase()).filter((p) => CONFIG.allPlatforms.includes(p));
          if (!String(b.topic || '').trim()) throw new Error('Brief needs a topic');
          return [{ json: { briefId: b.brief_id || 'B-' + Date.now().toString(36), topic: String(b.topic).trim(), audience: b.audience || 'small business owners', goal: b.goal || 'build trust and start conversations', platforms: platforms.length ? platforms : CONFIG.allPlatforms, approval: ['email', 'auto_approve', 'auto_reject'].includes(b.approval) ? b.approval : 'email', isTest: Boolean(b.isTest), config: CONFIG } }];
        }),
    },
    [220, 300],
  );
  wf.add('Load brand voice (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, { operation: 'read', documentId: doc, sheetName: rl('Brand', 'name'), options: {} }, [440, 300], { ...S, alwaysOutputData: true, executeOnce: true });
  wf.add(
    'Brief + brand',
    'n8n-nodes-base.code',
    2,
    { jsCode: inject(brandFromRows) + codeOf(() => [{ json: { ...$('Normalize brief').first().json, brand: brandFromRows($input.all().map((i) => i.json)) } }]) },
    [660, 300],
  );
  aiChain(
    wf,
    'AI: generate ideas',
    [880, 300],
    '={{ "BRAND:\\n" + JSON.stringify($json.brand, null, 2) + "\\n\\nBRIEF\\nTopic: " + $json.topic + "\\nAudience: " + $json.audience + "\\nGoal: " + $json.goal }}',
    IDEAS_PROMPT,
    IDEAS_SCHEMA,
    c,
  );
  wf.add(
    'Pick best idea',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        const b = $('Brief + brand').first().json;
        const { ideas, best_index } = $json.output;
        const idea = ideas[Math.min(Math.max(0, Math.round(best_index)), ideas.length - 1)];
        return [{ json: { ...b, ideas, idea } }];
      }),
    },
    [1120, 300],
  );
  aiChain(
    wf,
    'AI: write platform drafts',
    [1340, 300],
    '={{ "BRAND:\\n" + JSON.stringify($json.brand, null, 2) + "\\n\\nAUDIENCE: " + $json.audience + "\\nGOAL: " + $json.goal + "\\nANGLE: " + $json.idea.title + "\\nHOOK: " + $json.idea.hook }}',
    DRAFT_PROMPT,
    DRAFT_SCHEMA,
    c,
  );
  wf.add(
    'Enforce platform rules',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `const PLATFORM_RULES = ${JSON.stringify(PLATFORM_RULES)};\n\n` +
        inject(normalizeHashtag, fitTo, enforceRules) +
        codeOf(() => {
          // Limits, hashtags, links and banned words are enforced here, not left to the model.
          const b = $('Pick best idea').first().json;
          const posts = enforceRules($json.output, b.platforms, b.brand).map((p) => ({ ...p, content_id: `${b.briefId}-${p.platform}` }));
          return [{ json: { ...b, posts } }];
        }),
    },
    [1580, 300],
  );
  wf.add(
    'Content rows',
    'n8n-nodes-base.code',
    2,
    {
      jsCode:
        `const COLUMNS = ${JSON.stringify(CONTENT_COLUMNS)};\n\n` +
        codeOf(() => {
          const b = $json;
          const now = new Date().toISOString();
          return b.posts.map((p) => {
            const row = { content_id: p.content_id, brief_id: b.briefId, created_at: now, idea: b.idea.title, platform: p.platform, text: p.text, hashtags: p.hashtags, char_count: p.char_count, flags: p.flags, status: 'pending_review', is_test: b.isTest };
            return { json: Object.fromEntries(COLUMNS.map((k) => [k, row[k] ?? ''])) };
          });
        }),
    },
    [1800, 300],
  );
  wf.add('Save drafts for review (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsAppend(doc, 'Content'), [2020, 300], S);
  wf.add(
    'Approval request',
    'n8n-nodes-base.code',
    2,
    { jsCode: inject(approvalMessage) + codeOf(() => { const b = $('Enforce platform rules').first().json; return [{ json: { ...b, approvalText: approvalMessage(b, b.idea, b.posts) } }]; }) },
    [2240, 300],
  );
  wf.add('Approval mode', 'n8n-nodes-base.switch', 3.4, { mode: 'expression', numberOutputs: 3, output: "={{ ['email','auto_approve','auto_reject'].indexOf($json.approval) }}" }, [2460, 300]);
  wf.add(
    'Ask for approval (Gmail)',
    'n8n-nodes-base.gmail',
    2.2,
    {
      resource: 'message',
      operation: 'sendAndWait',
      sendTo: '={{ $json.config.ownerEmail }}',
      subject: '={{ ($json.isTest ? "[TEST] " : "") + "Review " + $json.posts.length + " drafts: " + $json.topic }}',
      message: '={{ $json.approvalText }}',
      responseType: 'approval',
      approvalOptions: { values: { approvalType: 'double', approveLabel: 'Approve: ready to publish', disapproveLabel: 'Reject' } },
      options: { appendAttribution: false, limitWaitTime: { values: { limitType: 'afterTimeInterval', resumeAmount: c.approvalWaitHours, resumeUnit: 'hours' } } },
    },
    [2700, 160],
    { credentials: CREDS.gmail },
  );
  wf.add('Test: approve', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { data: { approved: true }, simulated: true } }]) }, [2700, 320]);
  wf.add('Test: reject', 'n8n-nodes-base.code', 2, { jsCode: codeOf(() => [{ json: { data: { approved: false }, simulated: true } }]) }, [2700, 480]);
  wf.add(
    'Apply decision',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        // No click within the wait limit → no "approved" field → treated as not approved (nothing gets published by accident).
        const b = $('Approval request').first().json;
        const approved = $json.data?.approved === true;
        const status = approved ? 'ready_to_publish' : $json.data ? 'rejected' : 'expired';
        const at = new Date().toISOString();
        return b.posts.map((p) => ({ json: { content_id: p.content_id, status, decided_at: at } }));
      }),
    },
    [2940, 300],
  );
  wf.add('Update drafts (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsUpdate(doc, 'Content', 'content_id'), [3160, 300], S);
  wf.add(
    'Brief status',
    'n8n-nodes-base.code',
    2,
    { jsCode: codeOf(() => { const s = $('Apply decision').first().json.status; return [{ json: { brief_id: $('Approval request').first().json.briefId, status: s === 'ready_to_publish' ? 'done' : s, notes: `${$('Apply decision').all().length} drafts ${s}` } }]; }) },
    [3380, 300],
  );
  wf.add('Update brief (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, sheetsUpdate(doc, 'Briefs', 'brief_id'), [3600, 300], { ...S, onError: 'continueRegularOutput' });
  wf.add(
    'Result',
    'n8n-nodes-base.code',
    2,
    {
      jsCode: codeOf(() => {
        const b = $('Approval request').first().json;
        return [{ json: { brief_id: b.briefId, idea: b.idea.title, ideas: b.ideas.map((i) => i.title), status: $('Apply decision').first().json.status, posts: b.posts.map((p) => ({ platform: p.platform, chars: p.char_count, within_limit: p.within_limit, flags: p.flags, text: p.text })) } }];
      }),
    },
    [3820, 300],
  );

  wf.chain('When called with a brief', 'Normalize brief', 'Load brand voice (Sheets)', 'Brief + brand', 'AI: generate ideas', 'Pick best idea', 'AI: write platform drafts', 'Enforce platform rules', 'Content rows', 'Save drafts for review (Sheets)', 'Approval request', 'Approval mode');
  wf.connect('Approval mode', 'Ask for approval (Gmail)', 0);
  wf.connect('Approval mode', 'Test: approve', 1);
  wf.connect('Approval mode', 'Test: reject', 2);
  for (const n of ['Ask for approval (Gmail)', 'Test: approve', 'Test: reject']) wf.connect(n, 'Apply decision');
  wf.chain('Apply decision', 'Update drafts (Sheets)', 'Brief status', 'Update brief (Sheets)', 'Result');
  return wf;
}

function buildWeekly(c, exportMode) {
  const wf = workflow(NAMES.contentIntake);
  errorSettings(wf, exportMode);
  wf.add('Every Monday 09:00', 'n8n-nodes-base.scheduleTrigger', 1.2, { rule: { interval: [{ field: 'weeks', triggerAtDay: [1], triggerAtHour: 9 }] } }, [0, 0]);
  wf.add('New briefs (Sheets)', 'n8n-nodes-base.googleSheets', 4.7, { operation: 'read', documentId: rl(c.sheetId, 'id'), sheetName: rl('Briefs', 'name'), filtersUI: { values: [{ lookupColumn: 'status', lookupValue: 'new' }] }, options: {} }, [240, 0], { credentials: CREDS.sheets, ...RETRY });
  wf.add('Create drafts (Core)', 'n8n-nodes-base.executeWorkflow', 1.2, { source: 'database', workflowId: rl(idOf('contentCore', exportMode), 'id'), mode: 'each', options: { waitForSubWorkflow: false } }, [480, 0]);
  wf.chain('Every Monday 09:00', 'New briefs (Sheets)', 'Create drafts (Core)');
  return wf;
}

export function buildContent(exportMode = false) {
  const c = cfg(exportMode);
  return { 'content-core.json': buildCore(c, exportMode), 'content-intake.json': buildWeekly(c, exportMode) };
}

export const contentSheetSpec = {
  tabs: { Brand: BRAND_COLUMNS, Briefs: BRIEF_COLUMNS, Content: CONTENT_COLUMNS },
  seed: {
    Brand: [
      ['business', 'Independent AI automation engineer helping small businesses automate repetitive work with n8n and AI'],
      ['tone', 'Practical, friendly, plain English. Confident but never hype. Short sentences.'],
      ['audience', 'Owners and operators of small businesses and agencies in the US'],
      ['cta', 'Invite readers to reply or send a message describing a process they want to automate'],
      ['banned_words', 'synergy, game-changer, revolutionary, guaranteed, 10x'],
      ['example_post', 'Most "AI projects" fail because they start with the tool. Start with the task your team repeats 50 times a week. Automate that first.'],
    ],
  },
};
