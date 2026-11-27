/**
 * Abuse guard: sliding-window rate limits stored as rows in a Google Sheet ("RateLog": at, scope, key).
 * Pure functions, unit-tested, injected into the "[Portfolio] Abuse Guard" sub-workflow.
 *
 * Note: Sheets is not atomic. Two requests in the same second can both pass. That's fine for
 * abuse/cost protection at portfolio scale; a high-traffic system would use Redis.
 */

/** Default limits per scope (requests, window in minutes). */
export const GUARD_LIMITS = {
  contact: { perKey: [3, 60], perIp: [5, 60], global: [50, 1440] },
  chat: { perKey: [10, 10], perIp: [20, 10], global: [300, 1440] },
  support_email: { perKey: [5, 60], perIp: null, global: [200, 1440] },
  lead_form: { perKey: [3, 60], perIp: null, global: [100, 1440] },
  lead_email: { perKey: [5, 60], perIp: null, global: [200, 1440] },
};

/** FNV-1a hash for privacy-friendly keys (never store raw IPs or full emails in the log). */
export function guardHash(s) {
  let h = 0x811c9dc5;
  const str = String(s ?? '').toLowerCase().trim();
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Decide whether a request is allowed.
 * rows: RateLog rows for this scope; req: { scope, key, ip, now }.
 * Returns { allowed, reason, retryAfterSec, rowsToLog }.
 */
export function guardDecide(rows, req, limits) {
  const now = new Date(req.now).getTime();
  const keyId = req.key ? 'k:' + guardHash(req.key) : '';
  const ipId = req.ip ? 'ip:' + guardHash(req.ip) : '';
  const within = (id, minutes) =>
    (rows ?? []).filter((r) => r && r.key === id && now - new Date(r.at).getTime() < minutes * 60000 && now - new Date(r.at).getTime() >= 0);
  const checks = [
    ['global', 'g', limits.global],
    ['per key', keyId, limits.perKey],
    ['per IP', ipId, limits.perIp],
  ];
  for (const [label, id, lim] of checks) {
    if (!id || !lim) continue;
    const [max, minutes] = lim;
    const hits = within(id, minutes);
    if (hits.length >= max) {
      const oldest = Math.min(...hits.map((r) => new Date(r.at).getTime()));
      return { allowed: false, reason: `${label} limit (${max} per ${minutes} min)`, retryAfterSec: Math.max(1, Math.ceil((oldest + minutes * 60000 - now) / 1000)), rowsToLog: [] };
    }
  }
  const at = new Date(now).toISOString();
  const rowsToLog = [['g'], [keyId], [ipId]].filter(([id]) => id).map(([id]) => ({ at, scope: req.scope, key: id }));
  return { allowed: true, reason: '', retryAfterSec: 0, rowsToLog };
}

/** Contact form: server-side validation (defense in depth: Vercel validates first). */
export const BUDGETS = { 'under-1k': 'Under $1,000', '1k-3k': '$1,000 – $3,000', '3k-7.5k': '$3,000 – $7,500', '7.5k-plus': '$7,500+', 'not-sure': 'Not sure yet' };

export function validateContact(input) {
  const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
  const d = {
    name: clean(input.name, 200).replace(/\s+/g, ' '),
    email: clean(input.email, 300).toLowerCase(),
    company: clean(input.company, 200),
    budget: clean(input.budget, 40),
    description: clean(input.description, 6000),
    page: clean(input.page, 300),
  };
  const fields = {};
  if (d.name.length < 2 || d.name.length > 100) fields.name = 'Please enter your full name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email) || d.email.length > 254) fields.email = 'Please enter a valid email address.';
  if (d.company.length > 120) fields.company = 'Company name is too long.';
  if (!(d.budget in BUDGETS)) fields.budget = 'Please choose an estimated budget.';
  if (d.description.length < 20 || d.description.length > 5000) fields.description = 'Please describe your project in 20–5000 characters.';
  return { data: { ...d, budgetLabel: BUDGETS[d.budget] ?? '' }, fields, valid: Object.keys(fields).length === 0 };
}

/** Spam heuristics for contact messages (silently accepted but never forwarded). */
export function contactSpamCheck(d) {
  const text = `${d.name} ${d.company} ${d.description}`;
  const signals = [];
  if ((text.match(/https?:\/\/|www\./gi) ?? []).length >= 3) signals.push('3+ links');
  if (/\b(backlinks?|seo services?|guest post|crypto|casino|viagra|buy followers|rank #?1|web traffic)\b/i.test(text)) signals.push('spam keywords');
  if (/(.)\1{9,}/.test(text)) signals.push('repeated characters');
  if (/<\s*(a|script|iframe)\b/i.test(text)) signals.push('HTML in message');
  if (/^[^a-z]*$/.test(d.description) && /[A-Z]{20,}/.test(d.description)) signals.push('all caps');
  return { isSpam: signals.length > 0, reason: signals.join(', ') };
}

export const RATELOG_COLUMNS = ['at', 'scope', 'key'];
export const SUBMISSION_COLUMNS = ['submission_id', 'received_at', 'name', 'email', 'company', 'budget', 'description', 'page', 'ip_hash', 'status', 'reason', 'is_test'];
