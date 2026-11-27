# AI Lead Management System

Captures leads from a **website form** and **Gmail**, validates and deduplicates them, scores them with **OpenAI** (0–100 with a reason), saves them to a **CRM** (Google Sheets today; HubSpot ready), replies automatically, alerts the owner about hot leads, and runs a 3-step follow-up sequence that stops as soon as the lead replies.

📄 **Case study:** https://omar-sheta.vercel.app/projects/ai-lead-management <!-- TODO: your real URL -->

![Workflow canvas](./screenshots/workflow.png)
<!-- TODO: add screenshots/workflow.png, a full n8n canvas of workflow-core.json, at least 2400px wide -->

## Workflows in this folder

| File | What it does | Trigger |
| --- | --- | --- |
| `workflow-intake.json` | n8n hosted form + Gmail (label `portfolio-leads`) → normalize → Core. Telegram trigger included (optional) | Form / Gmail poll |
| `workflow-core.json` | Validate → spam filter → dedupe → AI score → CRM → hot-lead alert → auto-reply → log | Sub-workflow |
| `crm-upsert-contact.json` | **Swappable CRM module**: `provider: "sheets"` (Contacts + Activity tabs) or `"hubspot"` (CRM v3 API) | Sub-workflow |
| `workflow-followups.json` | Sends due follow-ups (day 2, 5, 10), closes the lead after the last one | Sub-workflow |
| `workflow-schedule.json` | Runs follow-ups every day at 10:00 | Schedule |
| `error-alerts.json` | Emails the owner when any workflow fails | Error trigger |

## How it works

```
Form / Gmail ─▶ Normalize & validate ─▶ Duplicate? Spam? Invalid email? (no AI cost for these)
              ─▶ AI score (OpenAI, strict JSON schema, prompt-injection rules)
              ─▶ CRM: upsert contact + activity note   (Sheets or HubSpot, one setting)
              ─▶ score ≥ 70 → email alert to owner
              ─▶ personalized auto-reply in the lead's language
              ─▶ log row in "Leads" (status: hot / nurture / unqualified / needs_review)
Daily 10:00 ─▶ Follow-ups: day 2 → day 5 → day 10 → closed_no_reply   (stops when the lead replies)
```

## Tested

25 automated end-to-end checks on a live n8n 2.48 instance (`builder/lead/test.mjs`): hot / warm / vague leads, spam blocked before AI, invalid email, prompt injection (scored 10, no prompt leak), Spanish lead (Spanish reply, English notes), duplicate skipped, returning lead stops follow-ups, CRM one-row-per-contact, 12-day follow-up simulation, error alert.

## Setup

1. **Google Sheet** with three tabs and these header rows:
   - `Leads`: lead_id, received_at, source, name, first_name, email, phone, company, contact_key, message, score, intent, urgency, budget_signal, summary, reason, route, status, crm_contact_id, followup_step, next_followup_at, last_contact_at, is_test, notes
   - `Contacts`: email, first_name, last_name, company, phone, lead_status, last_score, last_intent, last_lead_id, first_source, first_seen, last_seen, lead_count
   - `Activity`: at, email, lead_id, type, score, status, note
2. Import all six files (n8n → ⋯ → Import from file). Import `error-alerts.json`, `crm-upsert-contact.json`, `workflow-core.json` and `workflow-followups.json` first.
3. Replace placeholders: `YOUR_GOOGLE_SHEET_ID`, `YOUR_*_WORKFLOW_ID` (Execute Workflow nodes), and the `CONFIG` block at the top of the first Code node (owner email, sender name, hot threshold, CRM provider).
4. Connect credentials: **OpenAI**, **Gmail OAuth2**, **Google Sheets OAuth2** (HubSpot App Token and Telegram are optional).
5. Publish the sub-workflows and Error Alerts, then test, then publish Intake and the Schedule.

### Switching the CRM to HubSpot
Create a HubSpot Private App with `crm.objects.contacts.read` + `crm.objects.contacts.write`, add it in n8n as a **HubSpot App Token** credential, select it on the two HubSpot nodes in `crm-upsert-contact.json`, and set `CONFIG.defaultProvider = "hubspot"` (or `crmProvider` in Core's CONFIG). Nothing else changes.

## Security
No credentials, webhook IDs or personal data in these files. Checked with `npm run check`. See [SECURITY.md](../SECURITY.md).
