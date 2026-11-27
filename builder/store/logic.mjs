/**
 * Business logic for the AI E-commerce Assistant (pure functions, unit-tested,
 * injected into Code nodes with .toString()). Keep each function self-contained.
 */

/** Normalize an inbound customer message from email or chat. */
export function normalizeMessage(raw, nowIso) {
  const clean = (v, max = 4000) =>
    String(v ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim()
      .slice(0, max);
  const message = clean(raw.message);
  const subject = clean(raw.subject, 300);
  const email = clean(raw.email, 254).toLowerCase();
  // Order numbers look like NW-1001 (also accept "#1001" or "order 1001")
  const m = `${subject} ${message}`.match(/\bNW-?\s?(\d{4})\b|#\s?(\d{4})\b|\border\s+(?:number\s+|no\.?\s*)?(\d{4})\b/i);
  const orderId = m ? `NW-${m[1] || m[2] || m[3]}` : '';
  let h = 0x811c9dc5;
  const key = `${email}|${message}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return {
    conversationId: 'C-' + h.toString(16).padStart(8, '0'),
    receivedAt: raw.receivedAt || nowIso,
    channel: raw.channel === 'email' ? 'email' : 'chat',
    name: clean(raw.name, 100),
    firstName: clean(raw.name, 100).split(' ')[0] || 'there',
    email,
    subject,
    message,
    orderIdFromText: orderId,
    gmailMessageId: clean(raw.gmailMessageId, 200),
    isTest: Boolean(raw.isTest),
    // Failure injection for automated tests only: ignored unless isTest is set
    testFail: raw.isTest ? String(raw.testFail ?? '') : '',
  };
}

/** Decide the path after AI classification. */
export function planRoute(msg, ai, minConfidence) {
  const ok = ai && typeof ai.intent === 'string';
  const intent = ok ? ai.intent : 'other';
  const confidence = ok ? Number(ai.confidence) || 0 : 0;
  const sentiment = ok ? ai.sentiment : 'neutral';
  const orderId = (ok && /^NW-\d{4}$/i.test(ai.order_id || '') ? ai.order_id.toUpperCase() : '') || msg.orderIdFromText;
  const escalate = !ok || intent === 'complaint' || sentiment === 'angry' || Boolean(ai.needs_human) || confidence < minConfidence;
  return {
    intent,
    confidence,
    sentiment,
    urgency: ok ? ai.urgency : 'medium',
    language: ok ? ai.language : 'en',
    summary: ok ? ai.summary : msg.message.slice(0, 200),
    orderId,
    escalate,
    escalationReason: !ok
      ? 'AI classification failed'
      : intent === 'complaint'
        ? 'complaint'
        : sentiment === 'angry'
          ? 'angry customer'
          : ai.needs_human
            ? 'AI flagged: needs a human'
            : confidence < minConfidence
              ? `low confidence (${confidence})`
              : '',
    needsOrderLookup: Boolean(orderId) || intent === 'order_status',
  };
}

/**
 * Verify an order lookup: details are only shared when the sender's email matches the order.
 * Returns facts for the reply writer. Never includes data from an unverified order.
 */
export function verifyOrder(plan, sender, rows) {
  if (!plan.needsOrderLookup) return { orderCheck: 'not_needed', order: null };
  if (!plan.orderId) return { orderCheck: 'missing_order_number', order: null };
  const row = (rows ?? []).find((r) => r && String(r.order_id).toUpperCase() === plan.orderId);
  if (!row) return { orderCheck: 'not_verified', order: null };
  if (String(row.customer_email).toLowerCase() !== String(sender).toLowerCase()) return { orderCheck: 'not_verified', order: null };
  return {
    orderCheck: 'verified',
    order: {
      order_id: row.order_id,
      status: row.status,
      carrier: row.carrier,
      tracking_number: row.tracking_number,
      tracking_url: row.tracking_url,
      order_date: row.order_date,
      items: row.items,
      total: row.total,
    },
  };
}

/** Pick mode for the reply writer + whether a support ticket is needed. */
export function replyMode(plan, check) {
  if (plan.escalate) return 'escalate';
  if (check.orderCheck === 'verified') return 'order_status';
  if (check.orderCheck === 'missing_order_number') return 'ask_order_number';
  if (check.orderCheck === 'not_verified') return 'ask_verification';
  return 'knowledge';
}

export function ticketPriority(plan) {
  if (plan.sentiment === 'angry' || (plan.intent === 'complaint' && plan.urgency === 'high')) return 'high';
  if (plan.intent === 'complaint' || plan.urgency === 'high') return 'medium';
  return 'low';
}

export const ORDER_COLUMNS = ['order_id', 'customer_email', 'customer_name', 'status', 'carrier', 'tracking_number', 'tracking_url', 'order_date', 'items', 'total'];
export const KNOWLEDGE_COLUMNS = ['topic', 'answer'];
export const TICKET_COLUMNS = ['ticket_id', 'created_at', 'conversation_id', 'channel', 'customer_email', 'customer_name', 'category', 'priority', 'sentiment', 'order_id', 'reason', 'summary', 'message', 'order_snapshot', 'status', 'is_test'];
export const CONVERSATION_COLUMNS = ['conversation_id', 'at', 'channel', 'customer_email', 'customer_name', 'intent', 'confidence', 'sentiment', 'order_id', 'order_check', 'mode', 'answered', 'ticket_id', 'reply', 'is_test'];
