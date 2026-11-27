/**
 * Business logic for the AI Lead Management System.
 * Pure functions (no n8n globals) → unit-tested locally, injected into Code nodes.
 * Keep them self-contained: they're serialized with .toString().
 */

/** FNV-1a 32-bit hash → 8-char hex. Used for idempotent lead IDs (no crypto module needed). */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Normalize a raw lead from any channel into one shape, validate it and flag spam.
 * raw: { source, name, email, phone, company, message, telegramChatId, telegramUsername,
 *        gmailMessageId, gmailThreadId, receivedAt, isTest }
 */
export function normalizeLead(raw, nowIso) {
  const clean = (v, max = 2000) =>
    String(v ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[ \t]+/g, ' ')
      .trim()
      .slice(0, max);
  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

  const source = ['form', 'email', 'telegram'].includes(raw.source) ? raw.source : 'form';
  const message = clean(raw.message, 4000);
  let email = clean(raw.email, 254).toLowerCase();
  // Telegram/email bodies sometimes include an email address: pick it up if none was given
  if (!email && EMAIL_RE.test(message)) email = message.match(EMAIL_RE)[0].toLowerCase();
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);

  let phone = clean(raw.phone, 40).replace(/[^\d+]/g, '');
  if (phone && phone.replace(/\D/g, '').length < 7) phone = '';

  const name = clean(raw.name, 100).replace(/\s+/g, ' ') || (raw.telegramUsername ? `@${raw.telegramUsername}` : '');
  const [firstName, ...rest] = name.split(' ');
  const company = clean(raw.company, 120);
  const telegramChatId = raw.telegramChatId ? String(raw.telegramChatId) : '';

  // Stable contact key: email when we have one, otherwise the Telegram chat
  const contactKey = emailValid ? email : telegramChatId ? `tg:${telegramChatId}` : '';

  // Idempotency: same source + contact + message → same lead_id (duplicate webhook/poll = no double processing)
  const leadId = 'L-' + fnv1a(`${source}|${contactKey}|${message.toLowerCase().replace(/\s+/g, ' ').slice(0, 300)}`);

  // Cheap spam/abuse filter BEFORE spending AI tokens
  const spamSignals = [];
  const links = (message.match(/https?:\/\/|www\./gi) ?? []).length;
  if (links >= 2) spamSignals.push('multiple links');
  if (/\b(backlinks?|seo services?|crypto|casino|viagra|guest post|rank #?1|buy followers)\b/i.test(message))
    spamSignals.push('spam keywords');
  if (/(.)\1{9,}/.test(message)) spamSignals.push('repeated characters');
  if ((message.match(/[A-Z]/g) ?? []).length > 40 && message === message.toUpperCase()) spamSignals.push('all caps');
  if (message.replace(/\s/g, '').length < 3) spamSignals.push('empty message');

  const problems = [];
  if (source !== 'telegram' && !emailValid) problems.push('no valid email');
  if (source === 'telegram' && !telegramChatId) problems.push('no telegram chat');

  return {
    leadId,
    receivedAt: raw.receivedAt || nowIso,
    source,
    name,
    firstName: firstName || 'there',
    lastName: rest.join(' '),
    email: emailValid ? email : '',
    emailRaw: email,
    phone,
    company,
    message,
    contactKey,
    telegramChatId,
    gmailMessageId: clean(raw.gmailMessageId, 200),
    gmailThreadId: clean(raw.gmailThreadId, 200),
    isSpam: spamSignals.length > 0,
    spamReason: spamSignals.join(', '),
    canContact: problems.length === 0,
    problems: problems.join(', '),
    isTest: Boolean(raw.isTest),
    // Failure injection for automated tests only: ignored unless isTest is set
    testFail: raw.isTest ? String(raw.testFail ?? '') : '',
  };
}

/**
 * Decide what to do with a normalized lead, given existing rows for the same contact.
 * rows: Google Sheets rows with lead_id / status columns (may be [] or [{}]).
 */
export function decideAction(lead, rows) {
  const real = (rows ?? []).filter((r) => r && r.lead_id);
  if (real.some((r) => r.lead_id === lead.leadId)) return { action: 'duplicate', existing: null };
  if (lead.isSpam) return { action: 'spam', existing: null };
  if (!lead.canContact) return { action: 'invalid', existing: null };
  const open = real.filter((r) => ['nurture', 'hot', 'awaiting_email', 'needs_review'].includes(r.status));
  if (open.length) {
    const latest = open.sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)))[0];
    return { action: 'reply', existing: latest };
  }
  return { action: 'new', existing: null };
}

/**
 * Combine the AI result with the lead and pick a route.
 * ai: parsed structured output or undefined when the model call failed.
 */
export function routeLead(lead, ai, threshold, followupDays, nowIso) {
  const ok = ai && typeof ai.score === 'number';
  const score = ok ? Math.max(0, Math.min(100, Math.round(ai.score))) : null;
  let route;
  if (!ok) route = 'needs_review';
  else if (score < 20 || ai.intent === 'not_a_lead') route = 'unqualified';
  else if (!lead.email && lead.source === 'telegram') route = score >= threshold ? 'hot' : 'awaiting_email';
  else route = score >= threshold ? 'hot' : 'nurture';

  const fallbackReply =
    `Hi ${lead.firstName}, thanks for reaching out! I've received your message and will get back to you personally soon.` +
    (lead.source === 'telegram' && !lead.email ? ' What’s the best email to send details to?' : '');

  const next = new Date(nowIso);
  next.setUTCDate(next.getUTCDate() + followupDays[0]);

  return {
    score,
    intent: ok ? ai.intent : 'unknown',
    urgency: ok ? ai.urgency : 'unknown',
    budgetSignal: ok ? ai.budget_signal : 'unknown',
    summary: ok ? ai.summary : lead.message.slice(0, 200),
    reason: ok ? ai.reason : 'AI scoring unavailable, so a human needs to review this lead',
    reply: ok && ai.reply ? ai.reply : fallbackReply,
    language: ok ? ai.language : 'en',
    route,
    hubspotLeadStatus: route === 'hot' ? 'OPEN' : route === 'unqualified' ? 'UNQUALIFIED' : 'NEW',
    followupStep: route === 'nurture' ? 1 : 0,
    nextFollowupAt: route === 'nurture' ? next.toISOString() : '',
  };
}

/** Pick nurture rows whose follow-up is due and build the email for each step. */
export function planFollowups(rows, nowIso, followupDays, senderName) {
  const now = new Date(nowIso).getTime();
  const templates = {
    1: (r) => ({
      subject: `Quick follow-up on your automation idea`,
      body: `Hi ${r.first_name || 'there'},\n\nJust following up on your message from a couple of days ago. If you're thinking about automating part of your workflow, I can send a short outline of how I'd approach it, with the tools involved and a rough timeline, at no cost.\n\nJust reply to this email and I'll put it together.\n\nBest,\n${senderName}`,
    }),
    2: (r) => ({
      subject: `Still thinking about automating this?`,
      body: `Hi ${r.first_name || 'there'},\n\nMost teams I talk to start with one small workflow that saves a few hours a week, then build from there. If timing isn't right, no problem at all.\n\nWould a 20-minute call to map your process be useful? Reply with a time that works.\n\nBest,\n${senderName}`,
    }),
    3: (r) => ({
      subject: `Closing the loop`,
      body: `Hi ${r.first_name || 'there'},\n\nI haven't heard back, so I'll close this for now. If automating it becomes a priority later, just reply to this email and we'll pick it up from here.\n\nAll the best,\n${senderName}`,
    }),
  };
  return (rows ?? [])
    .filter((r) => r && r.status === 'nurture' && r.email && r.next_followup_at && new Date(r.next_followup_at).getTime() <= now)
    .map((r) => {
      const step = Number(r.followup_step) || 1;
      const t = (templates[step] ?? templates[3])(r);
      const last = step >= followupDays.length;
      let next = '';
      if (!last) {
        const d = new Date(r.received_at || nowIso);
        d.setUTCDate(d.getUTCDate() + followupDays[step]);
        next = d.toISOString();
      }
      return {
        lead_id: r.lead_id,
        email: r.email,
        subject: (String(r.is_test) === 'true' ? '[TEST] ' : '') + t.subject,
        body: t.body,
        newStep: last ? step : step + 1,
        newStatus: last ? 'closed_no_reply' : 'nurture',
        nextFollowupAt: next,
        lastContactAt: nowIso,
      };
    });
}

/** Column order of the "Leads" sheet. */
export const LEAD_COLUMNS = [
  'lead_id', 'received_at', 'source', 'name', 'first_name', 'email', 'phone', 'company', 'contact_key', 'message',
  'score', 'intent', 'urgency', 'budget_signal', 'summary', 'reason', 'route', 'status',
  'crm_contact_id', 'followup_step', 'next_followup_at', 'last_contact_at', 'is_test', 'notes',
];
