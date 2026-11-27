import test from 'node:test';
import assert from 'node:assert/strict';
import { guardDecide, guardHash, GUARD_LIMITS, validateContact, contactSpamCheck } from './logic.mjs';

const NOW = '2026-11-28T12:00:00.000Z';
const ago = (min) => new Date(new Date(NOW).getTime() - min * 60000).toISOString();
const rowsFor = (key, n, minAgo, scope = 'contact') => Array.from({ length: n }, () => ({ at: ago(minAgo), scope, key }));

test('allows first request and logs global + key + ip rows (hashed)', () => {
  const r = guardDecide([], { scope: 'contact', key: 'a@b.co', ip: '1.2.3.4', now: NOW }, GUARD_LIMITS.contact);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.rowsToLog.map((x) => x.key), ['g', 'k:' + guardHash('a@b.co'), 'ip:' + guardHash('1.2.3.4')]);
  assert.ok(!JSON.stringify(r).includes('1.2.3.4') && !JSON.stringify(r).includes('a@b.co'), 'no raw PII stored');
});
test('blocks the 4th contact from the same email within an hour, allows after the window', () => {
  const k = 'k:' + guardHash('a@b.co');
  const r = guardDecide(rowsFor(k, 3, 10), { scope: 'contact', key: 'a@b.co', now: NOW }, GUARD_LIMITS.contact);
  assert.equal(r.allowed, false);
  assert.match(r.reason, /per key/);
  assert.ok(r.retryAfterSec > 0 && r.retryAfterSec <= 3000);
  assert.equal(guardDecide(rowsFor(k, 3, 61), { scope: 'contact', key: 'a@b.co', now: NOW }, GUARD_LIMITS.contact).allowed, true);
});
test('per-IP limit catches rotating emails; global cap protects AI budget', () => {
  const ip = 'ip:' + guardHash('9.9.9.9');
  assert.match(guardDecide(rowsFor(ip, 5, 5), { scope: 'contact', key: 'new@x.co', ip: '9.9.9.9', now: NOW }, GUARD_LIMITS.contact).reason, /per IP/);
  assert.match(guardDecide(rowsFor('g', 300, 60, 'chat'), { scope: 'chat', key: 'x@y.co', now: NOW }, GUARD_LIMITS.chat).reason, /global/);
});
test('email case does not bypass the limit', () => {
  assert.equal(guardHash('A@B.co'), guardHash(' a@b.co '));
});
test('contact validation + spam', () => {
  assert.equal(validateContact({ name: 'Jane Smith', email: 'jane@x.co', budget: '1k-3k', description: 'We need help automating invoices.' }).valid, true);
  const bad = validateContact({ name: 'J', email: 'nope', budget: 'lots', description: 'short' });
  assert.deepEqual(Object.keys(bad.fields).sort(), ['budget', 'description', 'email', 'name']);
  assert.equal(contactSpamCheck({ name: 'x', company: '', description: 'Cheap backlinks http://a.example http://b.example http://c.example' }).isSpam, true);
  assert.equal(contactSpamCheck({ name: 'x', company: '', description: '<a href="x">click</a> here please now' }).isSpam, true);
  assert.equal(contactSpamCheck({ name: 'Jane', company: 'Acme', description: 'We want to automate our onboarding emails. See www.acme.example' }).isSpam, false);
});
