# AI Lead Management System

<!-- TODO (review): confirm every node, tool and setting below matches your real workflow. -->

Captures leads from a web form, WhatsApp and email, then normalizes and deduplicates them. An AI agent scores each lead, which is routed by score. The workflow replies on the same channel, updates the CRM and runs timed follow-ups.

📄 **Case study:** https://omar-sheta.vercel.app/projects/ai-lead-management <!-- TODO: your real URL -->

![Workflow canvas](./screenshots/workflow.png)
<!-- TODO: add screenshots/workflow.png, a full n8n canvas screenshot, at least 2400px wide. Blur any personal data. -->

## How it works

```
Form / WhatsApp / Email ─▶ Normalize & dedupe ─▶ AI Agent (score 0–100) ─▶ Switch by score
                                                                           ├─▶ High: alert sales owner
                                                                           └─▶ Others: nurture sequence
                                                     ─▶ Update CRM ─▶ Auto-reply ─▶ Wait ─▶ Follow-up
```

| Step | Main nodes |
| --- | --- |
| Capture | Webhook, WhatsApp Trigger, Gmail Trigger |
| Clean | Set, Code, Remove Duplicates |
| Qualify | AI Agent + OpenAI Chat Model + Structured Output Parser |
| Route | Switch |
| CRM | HTTP Request / CRM node <!-- TODO: which CRM? --> |
| Reply & nurture | Gmail, WhatsApp, Wait |
| Errors | Error Trigger workflow (alerts + log) |

## Required credentials

Create these in n8n (**Credentials → Add credential**) and select them in the matching nodes after import:

| Credential | Used by | Notes |
| --- | --- | --- |
| OpenAI API | AI Agent → Chat Model | Any model that supports structured output |
| WhatsApp Business Cloud API | WhatsApp Trigger / Send | Needs a Meta app, phone number ID and access token |
| Gmail OAuth2 | Gmail Trigger / Send | |
| Google Sheets OAuth2 | Logging / lead table | <!-- TODO: remove if not used --> |
| CRM API | CRM update | <!-- TODO: HubSpot / Airtable / other --> |

## Settings to fill in

| Placeholder | Where | What to put |
| --- | --- | --- |
| `YOUR_DOCUMENTID` | Google Sheets nodes | Your sheet's ID (from its URL) |
| `YOUR_PHONE_NUMBER_ID` | WhatsApp nodes | From Meta → WhatsApp → API Setup |
| Score threshold | Switch node | Default `70`. Tune it for your business. |
| Follow-up delays | Wait nodes | e.g. 1 day, 3 days |

## Import & run

1. Download [`workflow.json`](./workflow.json).
2. n8n → **⋯ → Import from file…**
3. Connect the credentials above and fill in the `YOUR_…` values.
4. Open the **Webhook** node, copy its **Test URL** and send a sample lead:
   ```bash
   curl -X POST "<your-test-url>" -H "Content-Type: application/json" \
     -d '{"name":"Test Lead","email":"lead@example.com","message":"Interested in a demo next week"}'
   ```
5. Check the execution, then switch to the **Production URL** and activate.

## Security

This export contains no credentials, webhook IDs or personal data. It was checked with `npm run check`. See [SECURITY.md](../SECURITY.md).
