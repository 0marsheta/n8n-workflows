# Portfolio contact form + Abuse Guard

The backend for the portfolio's contact form, plus a reusable **rate-limiting sub-workflow** used by every public entry point.

```
Browser ─▶ Vercel function /api/contact  (validation, honeypot, same-origin check, per-instance rate limit,
                                          salted IP hash, 20 KB limit, 10 s timeout)
        ─▶ n8n "Contact · Webhook"       (Header Auth: X-Webhook-Secret)
        ─▶ "Contact · Core"              (validate again → spam filter → Abuse Guard → dedupe 24 h
                                          → save to Sheets → email the owner)
```

| File | What it does | Trigger |
| --- | --- | --- |
| `contact-webhook.json` | Header-Auth webhook; returns 200 / 400 / 429 with JSON | Webhook (publish at go-live) |
| `contact-core.json` | All logic (sub-workflow) | Sub-workflow |
| `abuse-guard.json` | Sliding-window limits per key, per IP and global, logged as **hashes** in a `RateLog` tab | Sub-workflow |

**Limits (edit in the guard's "Prepare request" node):** contact 3/hour per email, 5/hour per IP, 50/day total · chat 10 per 10 min per email, 20 per IP, 300/day · support email 5/hour per sender · lead form 3/hour per email.

## Tested
20 automated end-to-end checks (`builder/guard/test.mjs`), including the **real Vercel function code** calling n8n over HTTPS:
- valid → 200
- duplicate → no second email
- invalid → 400 with field errors
- spam and `<script>` → silently filtered
- 4th message in an hour → 429, shown to the visitor
- per-IP limit with rotating emails
- cross-site request → 403
- wrong secret → refused, nothing stored
- the raw IP never reaches n8n

## Setup
1. Google Sheet with tabs `RateLog` (at, scope, key) and `Submissions` (submission_id, received_at, name, email, company, budget, description, page, ip_hash, status, reason, is_test).
2. Import `abuse-guard.json`, `contact-core.json`, `contact-webhook.json`; replace `YOUR_GOOGLE_SHEET_ID`, `YOUR_GUARD_WORKFLOW_ID`, `YOUR_CONTACT_CORE_WORKFLOW_ID` and the owner email in CONFIG.
3. Create a **Header Auth** credential: name `X-Webhook-Secret`, value = a long random secret. Select it on the webhook node.
4. Publish the guard and Core, then the webhook. Put its Production URL and the same secret into Vercel as `CONTACT_WEBHOOK_URL` / `CONTACT_WEBHOOK_SECRET`.

Why no auto-reply to the sender: it would let anyone use the form to send email to a third party's address.
