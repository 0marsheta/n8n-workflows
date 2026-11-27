# AI Content Automation

Turns a content brief into **3 ideas**, picks the strongest, and writes drafts for **LinkedIn, X, Instagram and a short video script** with **OpenAI**. Platform rules are enforced in code, not left to the AI: character limits, hashtag counts, no links, banned brand words. Drafts are saved to **Google Sheets** and sent to a human for **approval by email** (Approve / Reject buttons). Only approved posts become "ready to publish".

📄 **Case study:** https://omar-sheta.vercel.app/projects/ai-content-automation <!-- TODO: your real URL -->

![Workflow canvas](./screenshots/workflow.png)
<!-- TODO: add screenshots/workflow.png, a full n8n canvas of workflow-core.json -->

## Workflows

| File | What it does | Trigger |
| --- | --- | --- |
| `workflow-intake.json` | Every Monday 09:00: briefs with status `new` → Core | Schedule |
| `workflow-core.json` | Brand voice → ideas → drafts → rules → save → approval email → update status | Sub-workflow |

## How it works

```
Brief (Sheets) ─▶ Load brand voice ("Brand" tab: tone, audience, CTA, banned words, example)
               ─▶ AI: 3 angles + pick the best ─▶ AI: LinkedIn · X · Instagram · video script
               ─▶ Code: enforce limits (X ≤ 280), hashtags (IG ≤ 5), strip links, flag banned words
               ─▶ Save drafts (status pending_review)
               ─▶ Gmail "send and wait": Approve / Reject (expires after 48h → "expired", nothing published)
               ─▶ ready_to_publish  or  rejected   (+ brief status updated)
```

Publishing to the social networks is intentionally left as the next step (a scheduler or the platform APIs); this workflow guarantees nothing goes out without a human decision.

## Tested

14 automated end-to-end checks (`builder/content/test.mjs`) plus a real approval email: 3 ideas, a draft for every requested platform and only those, X ≤ 280 chars, every post within limits, no links, no banned words, 3–5 Instagram hashtags, video script structure, approved → ready_to_publish, rejected → rejected, brief without topic → error.

## Setup

1. Google Sheet with tabs `Brand` (key, value), `Briefs` (brief_id, created_at, topic, audience, goal, platforms, status, notes) and `Content` (content_id, brief_id, created_at, idea, platform, text, hashtags, char_count, flags, status, decided_at, is_test).
2. Import both files, replace `YOUR_GOOGLE_SHEET_ID`, `YOUR_CONTENT_CORE_WORKFLOW_ID` and the `CONFIG` block (reviewer email, approval wait hours).
3. Credentials: **OpenAI**, **Gmail OAuth2**, **Google Sheets OAuth2**.
4. Add a brief row with status `new`, then run Weekly Briefs once manually.

## Security
No credentials or personal data in these files.
