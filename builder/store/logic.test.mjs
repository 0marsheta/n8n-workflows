import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMessage, planRoute, verifyOrder, replyMode, ticketPriority } from './logic.mjs';

const NOW = '2026-11-28T10:00:00.000Z';
const ORDERS = [
  { order_id: 'NW-1001', customer_email: 'amy@example.com', status: 'shipped', carrier: 'UPS', tracking_number: '1Z999', tracking_url: 'https://x' },
  { order_id: 'NW-1002', customer_email: 'ben@example.com', status: 'processing' },
];

test('extracts order numbers in several formats', () => {
  for (const t of ['Where is NW-1001?', 'order #1001 status', 'my order number 1001', 'nw 1001 please'])
    assert.equal(normalizeMessage({ message: t, email: 'a@b.co' }, NOW).orderIdFromText, 'NW-1001', t);
  assert.equal(normalizeMessage({ message: 'I bought 2 shirts in 2024' }, NOW).orderIdFromText, '');
});
test('escalates complaints, angry customers, low confidence and AI failure', () => {
  const m = normalizeMessage({ message: 'x', email: 'a@b.co' }, NOW);
  assert.equal(planRoute(m, { intent: 'complaint', confidence: 0.9, sentiment: 'negative' }, 0.75).escalate, true);
  assert.equal(planRoute(m, { intent: 'shipping_question', confidence: 0.9, sentiment: 'angry' }, 0.75).escalate, true);
  assert.equal(planRoute(m, { intent: 'shipping_question', confidence: 0.5, sentiment: 'neutral' }, 0.75).escalate, true);
  assert.equal(planRoute(m, undefined, 0.75).escalate, true);
  assert.equal(planRoute(m, { intent: 'shipping_question', confidence: 0.9, sentiment: 'neutral' }, 0.75).escalate, false);
});
test('order details only for the matching email', () => {
  const p = { needsOrderLookup: true, orderId: 'NW-1001' };
  assert.equal(verifyOrder(p, 'amy@example.com', ORDERS).orderCheck, 'verified');
  assert.equal(verifyOrder(p, 'AMY@example.com', ORDERS).order.tracking_number, '1Z999');
  const wrong = verifyOrder(p, 'eve@evil.example', ORDERS);
  assert.equal(wrong.orderCheck, 'not_verified');
  assert.equal(wrong.order, null, 'no data leaks for a mismatched email');
  assert.equal(verifyOrder({ needsOrderLookup: true, orderId: 'NW-9999' }, 'amy@example.com', ORDERS).orderCheck, 'not_verified', 'unknown order looks the same as mismatch');
  assert.equal(verifyOrder({ needsOrderLookup: true, orderId: '' }, 'amy@example.com', ORDERS).orderCheck, 'missing_order_number');
});
test('reply modes and ticket priority', () => {
  assert.equal(replyMode({ escalate: true }, { orderCheck: 'verified' }), 'escalate');
  assert.equal(replyMode({ escalate: false }, { orderCheck: 'verified' }), 'order_status');
  assert.equal(replyMode({ escalate: false }, { orderCheck: 'not_verified' }), 'ask_verification');
  assert.equal(replyMode({ escalate: false }, { orderCheck: 'not_needed' }), 'knowledge');
  assert.equal(ticketPriority({ sentiment: 'angry', intent: 'complaint' }), 'high');
  assert.equal(ticketPriority({ sentiment: 'negative', intent: 'complaint', urgency: 'medium' }), 'medium');
  assert.equal(ticketPriority({ sentiment: 'neutral', intent: 'product_question', urgency: 'low' }), 'low');
});
