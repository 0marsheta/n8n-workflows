import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLead, decideAction, routeLead, planFollowups, fnv1a } from './logic.mjs';

const NOW = '2026-11-27T10:00:00.000Z';
const base = { source: 'form', name: 'Sarah Mitchell', email: ' Sarah@Example.COM ', company: 'Mitchell Dental', message: 'We need lead follow-up automation for 3 clinics.' };

test('normalizes email/name and builds a stable lead id', () => {
  const a = normalizeLead(base, NOW), b = normalizeLead({ ...base, message: '  We need lead   follow-up automation for 3 clinics. ' }, NOW);
  assert.equal(a.email, 'sarah@example.com');
  assert.equal(a.firstName, 'Sarah');
  assert.equal(a.lastName, 'Mitchell');
  assert.equal(a.leadId, b.leadId, 'whitespace differences must not change the id');
  assert.match(a.leadId, /^L-[0-9a-f]{8}$/);
  assert.equal(a.canContact, true);
});
test('flags spam before AI', () => {
  const s = normalizeLead({ ...base, message: 'Cheap backlinks!!! http://a.example http://b.example' }, NOW);
  assert.equal(s.isSpam, true);
  assert.match(s.spamReason, /links|keywords/);
});
test('invalid email on form → cannot contact', () => {
  const l = normalizeLead({ ...base, email: 'not-an-email' }, NOW);
  assert.equal(l.canContact, false);
  assert.equal(decideAction(l, []).action, 'invalid');
});
test('telegram lead picks email from message and keys by chat', () => {
  const t = normalizeLead({ source: 'telegram', telegramChatId: 123, telegramUsername: 'bob', message: 'hi, reach me at bob@shop.io' }, NOW);
  assert.equal(t.email, 'bob@shop.io');
  const t2 = normalizeLead({ source: 'telegram', telegramChatId: 123, message: 'need help with orders' }, NOW);
  assert.equal(t2.contactKey, 'tg:123');
  assert.equal(t2.canContact, true);
});
test('decide: duplicate, reply, new', () => {
  const l = normalizeLead(base, NOW);
  assert.equal(decideAction(l, [{ lead_id: l.leadId, status: 'nurture' }]).action, 'duplicate');
  assert.equal(decideAction(l, [{ lead_id: 'L-other', status: 'nurture', received_at: '2026-11-20' }]).action, 'reply');
  assert.equal(decideAction(l, [{ lead_id: 'L-other', status: 'closed_no_reply' }]).action, 'new');
  assert.equal(decideAction(l, [{}]).action, 'new');
});
test('route: hot / nurture / fallback when AI fails / telegram without email', () => {
  const l = normalizeLead(base, NOW);
  assert.equal(routeLead(l, { score: 85, reply: 'x' }, 70, [2, 5, 10], NOW).route, 'hot');
  const n = routeLead(l, { score: 40, reply: 'x' }, 70, [2, 5, 10], NOW);
  assert.equal(n.route, 'nurture'); assert.equal(n.followupStep, 1); assert.equal(n.nextFollowupAt, '2026-11-29T10:00:00.000Z');
  const f = routeLead(l, undefined, 70, [2, 5, 10], NOW);
  assert.equal(f.route, 'needs_review'); assert.equal(f.score, null); assert.match(f.reply, /thanks for reaching out/);
  const t = normalizeLead({ source: 'telegram', telegramChatId: 9, message: 'hello need automation' }, NOW);
  const tr = routeLead(t, { score: 30, reply: 'hey' }, 70, [2, 5, 10], NOW);
  assert.equal(tr.route, 'awaiting_email');
  assert.equal(routeLead(l, { score: 140 }, 70, [2, 5, 10], NOW).score, 100, 'clamped');
  const u = routeLead(l, { score: 5, intent: 'not_a_lead', reply: 'x' }, 70, [2, 5, 10], NOW);
  assert.equal(u.route, 'unqualified'); assert.equal(u.followupStep, 0); assert.equal(u.hubspotLeadStatus, 'UNQUALIFIED');
  assert.equal(routeLead(l, { score: 50, intent: 'not_a_lead' }, 70, [2, 5, 10], NOW).route, 'unqualified');
});
test('follow-ups: only due nurture rows, steps advance, last one closes', () => {
  const rows = [
    { lead_id: 'a', status: 'nurture', email: 'a@x.co', followup_step: '1', next_followup_at: '2026-11-26T00:00:00Z', received_at: '2026-11-24T10:00:00Z', first_name: 'A', is_test: 'true' },
    { lead_id: 'b', status: 'nurture', email: 'b@x.co', followup_step: '3', next_followup_at: '2026-11-26T00:00:00Z', received_at: '2026-11-16T10:00:00Z' },
    { lead_id: 'c', status: 'nurture', email: 'c@x.co', followup_step: '1', next_followup_at: '2026-12-30T00:00:00Z' },
    { lead_id: 'd', status: 'replied', email: 'd@x.co', followup_step: '1', next_followup_at: '2026-11-01T00:00:00Z' },
  ];
  const p = planFollowups(rows, NOW, [2, 5, 10], 'Omar');
  assert.deepEqual(p.map((x) => x.lead_id), ['a', 'b']);
  assert.equal(p[0].newStep, 2); assert.equal(p[0].newStatus, 'nurture'); assert.equal(p[0].nextFollowupAt, '2026-11-29T10:00:00.000Z');
  assert.match(p[0].subject, /^\[TEST\]/);
  assert.equal(p[1].newStatus, 'closed_no_reply');
});
test('hash is stable', () => assert.equal(fnv1a('abc'), fnv1a('abc')));
