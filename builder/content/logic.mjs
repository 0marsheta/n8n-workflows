/**
 * Business logic for AI Content Automation (pure, unit-tested, injected into Code nodes).
 */

export const PLATFORM_RULES = {
  linkedin: { maxChars: 3000, maxHashtags: 3 },
  x: { maxChars: 280, maxHashtags: 2 },
  instagram: { maxChars: 2200, maxHashtags: 5 },
  video_script: { maxChars: 1500, maxHashtags: 0 },
};

/** Brand sheet rows {key, value} → object; list-like values split on commas. */
export function brandFromRows(rows) {
  const b = {};
  for (const r of rows ?? []) if (r && r.key) b[String(r.key).trim()] = String(r.value ?? '').trim();
  b.banned_words = (b.banned_words || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return b;
}

/** "#AI automation", "ai-automation" → "#AiAutomation" */
export function normalizeHashtag(tag) {
  const words = String(tag).replace(/^#+/, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  return words.length ? '#' + words.map((w) => w[0].toUpperCase() + w.slice(1)).join('') : '';
}

/** Trim to a limit at a word boundary, adding an ellipsis. */
export function fitTo(text, max) {
  const t = String(text).trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.-]+$/, '') + '…';
}

/**
 * Apply platform rules to AI drafts. Returns one post per platform with quality flags.
 * drafts: { linkedin: {text, hashtags[]}, x: {text, hashtags[]}, instagram: {caption, hashtags[]}, video_script: {hook, scenes[], cta} }
 */
export function enforceRules(drafts, platforms, brand) {
  const out = [];
  for (const platform of platforms) {
    const rule = PLATFORM_RULES[platform];
    const d = drafts?.[platform];
    if (!rule || !d) continue;
    const flags = [];
    let body =
      platform === 'video_script'
        ? [`HOOK: ${d.hook ?? ''}`, ...(d.scenes ?? []).map((s, i) => `SCENE ${i + 1}: ${s}`), `CTA: ${d.cta ?? ''}`].join('\n')
        : String(platform === 'instagram' ? d.caption ?? '' : d.text ?? '');
    // Links are added by the human at publish time; drafts must not contain URLs
    if (/https?:\/\/|www\./i.test(body)) {
      body = body.replace(/\s*(https?:\/\/\S+|www\.\S+)/gi, '');
      flags.push('link removed');
    }
    const tags = [...new Set((d.hashtags ?? []).map(normalizeHashtag).filter(Boolean))];
    if (tags.length > rule.maxHashtags) flags.push(`hashtags trimmed ${tags.length}→${rule.maxHashtags}`);
    const hashtags = tags.slice(0, rule.maxHashtags);
    const tagText = hashtags.length ? '\n\n' + hashtags.join(' ') : '';
    const room = rule.maxChars - tagText.length;
    if (body.length > room) {
      body = fitTo(body, room);
      flags.push(`shortened to fit ${rule.maxChars} chars`);
    }
    const text = body + tagText;
    const banned = (brand?.banned_words ?? []).filter((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text));
    if (banned.length) flags.push(`banned words: ${banned.join(', ')}`);
    out.push({ platform, text, hashtags: hashtags.join(' '), char_count: text.length, within_limit: text.length <= rule.maxChars, flags: flags.join('; '), needs_attention: banned.length > 0 });
  }
  return out;
}

/** Approval email body: every draft, clearly separated, with flags. */
export function approvalMessage(brief, idea, posts) {
  const lines = [`Brief: ${brief.topic}`, `Audience: ${brief.audience}`, `Angle: ${idea.title}: ${idea.hook}`, ''];
  for (const p of posts) {
    lines.push(`━━━━━━━━ ${p.platform.toUpperCase()} (${p.char_count} chars)${p.flags ? ` ⚠ ${p.flags}` : ''}`, p.text, '');
  }
  lines.push('Approve to mark these posts "ready to publish", or Reject to send them back.');
  return lines.join('\n');
}

export const BRAND_COLUMNS = ['key', 'value'];
export const BRIEF_COLUMNS = ['brief_id', 'created_at', 'topic', 'audience', 'goal', 'platforms', 'status', 'notes'];
export const CONTENT_COLUMNS = ['content_id', 'brief_id', 'created_at', 'idea', 'platform', 'text', 'hashtags', 'char_count', 'flags', 'status', 'decided_at', 'is_test'];
