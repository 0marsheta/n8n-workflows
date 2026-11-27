# AI E-commerce Assistant

Answers customer messages from **email** and a **chat webhook**: classifies intent and sentiment with **OpenAI**, looks up orders (only after verifying the sender's email), answers from an approved **knowledge base**, and escalates complaints or uncovered questions to a human with a prioritized **ticket**. Built and tested on a demo store ("Northwind Goods") whose orders, knowledge base and tickets live in **Google Sheets**.

📄 **Case study:** https://omar-sheta.vercel.app/projects/ai-ecommerce-assistant <!-- TODO: your real URL -->

![Workflow canvas](./screenshots/workflow.png)
<!-- TODO: add screenshots/workflow.png, a full n8n canvas of workflow-core.json -->

## Workflows

| File | What it does | Trigger |
| --- | --- | --- |
| `workflow-intake.json` | Gmail (label `portfolio-support`, rate-limited per sender) and a chat webhook (`POST /webhook/store-assistant-chat` with `{name, email, message}` → `{reply}`), protected by **Header Auth**, input validation and the **Abuse Guard** (10 per 10 min per email, 20 per IP, 300/day). Call it from your backend, never directly from a browser | Gmail poll / Webhook |
| `workflow-core.json` | Classify → verify order → grounded reply → ticket if needed → log | Sub-workflow |

## How it works

```
Message ─▶ AI classify (intent · sentiment · urgency · confidence · order number)
        ─▶ Order lookup in "Orders" → details shared ONLY if the sender's email matches the order
        ─▶ Mode: order_status | ask_order_number | ask_verification | knowledge | escalate
        ─▶ AI writes the reply using ONLY verified facts + the "Knowledge" tab (customer's language)
        ─▶ Complaint / angry / low confidence / not in knowledge base → ticket in "Tickets" + email to support
        ─▶ Reply by email (or returned to the chat) → logged in "Conversations"
```

## Tested

14 automated end-to-end checks (`builder/store/test.mjs`): verified order status with tracking, wrong-email request (no data leaked), missing order number, returns policy from the KB, unknown question → low-priority ticket, angry complaint → high-priority ticket with verified order attached and no refund promises, prompt injection asking for all orders (refused, no data), Spanish shipping question answered in Spanish.

## Setup

1. Google Sheet with tabs:
   - `Orders`: order_id, customer_email, customer_name, status, carrier, tracking_number, tracking_url, order_date, items, total
   - `Knowledge`: topic, answer (your shipping, returns, refunds, payment, support-hours policies)
   - `Tickets`: ticket_id, created_at, conversation_id, channel, customer_email, customer_name, category, priority, sentiment, order_id, reason, summary, message, order_snapshot, status, is_test
   - `Conversations`: conversation_id, at, channel, customer_email, customer_name, intent, confidence, sentiment, order_id, order_check, mode, answered, ticket_id, reply, is_test
2. Import both files, replace `YOUR_GOOGLE_SHEET_ID`, `YOUR_STORE_CORE_WORKFLOW_ID` and the `CONFIG` block (store name, support email, minimum confidence).
3. Credentials: **OpenAI**, **Gmail OAuth2**, **Google Sheets OAuth2**.
4. To use a real store, replace the "Look up order (Sheets)" node with an HTTP Request to your store API (Shopify, WooCommerce…) returning the same fields.

## Security
Order data is never shared without an email match; an unknown order and a mismatched email get the same reply, so order numbers can't be probed. No credentials or personal data in these files.
