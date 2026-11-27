# AI E-commerce Assistant

<!-- TODO (review): confirm the store platform, channels and nodes match your real workflow. -->

Answers order-status questions with live order data and classifies every customer message by intent and urgency. Routine questions are answered from approved content, and complaints go to a human with full context.

📄 **Case study:** https://omar-sheta.vercel.app/projects/ai-ecommerce-assistant <!-- TODO: your real URL -->

![Workflow canvas](./screenshots/workflow.png)
<!-- TODO: add screenshots/workflow.png, a full n8n canvas screenshot, at least 2400px wide. Blur any customer data. -->

## How it works

```
Customer message ─▶ AI classifier (intent · urgency · confidence) ─▶ Switch
                       ├─▶ Order status ─▶ Validate sender ─▶ Store API lookup ─▶ Reply with real status
                       ├─▶ Question     ─▶ Answer from approved policies
                       └─▶ Complaint / low confidence ─▶ Escalate to support team (summary + order)
                                                         ─▶ Log everything to Sheets
```

| Step | Main nodes |
| --- | --- |
| Intake | Webhook, Gmail Trigger, WhatsApp Trigger |
| Classify | AI Agent + Structured Output Parser |
| Route | Switch, IF (confidence threshold) |
| Order lookup | HTTP Request (store API) <!-- TODO: Shopify / WooCommerce / other --> |
| Reply | OpenAI, WhatsApp / Gmail |
| Escalate | Gmail / Slack |
| Log | Google Sheets |

## Required credentials

| Credential | Used by |
| --- | --- |
| OpenAI API | Classifier and reply drafting |
| Store API (header auth / OAuth) | Order lookup <!-- TODO --> |
| WhatsApp Business Cloud API | Channel in/out |
| Gmail OAuth2 | Channel in/out, escalation |
| Google Sheets OAuth2 | Conversation log |

## Settings to fill in

| Placeholder | Where | What to put |
| --- | --- | --- |
| Store base URL | HTTP Request node | `https://YOUR_STORE/api/...` |
| Confidence threshold | IF node | Default `0.75` |
| Escalation recipient | Gmail / Slack node | Your support inbox or channel |
| Policy text | "Knowledge" Set node | Your shipping, returns and FAQ text |

## Import & run

1. Download [`workflow.json`](./workflow.json) → n8n **⋯ → Import from file…**
2. Connect credentials, fill in placeholders.
3. Send a test message such as *"Where is my order #1001?"* to the test webhook and check the execution.
4. Activate.

## Security

No credentials, webhook IDs or customer data are included. See [SECURITY.md](../SECURITY.md).
