# AI Content Automation

<!-- TODO (review): confirm the platforms, approval channel and nodes match your real workflow. -->

Turns a content brief into ideas, scripts and platform-specific drafts. Everything pauses for **human approval** before it is marked ready to publish.

📄 **Case study:** https://omar-sheta.vercel.app/projects/ai-content-automation <!-- TODO: your real URL -->

![Workflow canvas](./screenshots/workflow.png)
<!-- TODO: add screenshots/workflow.png, a full n8n canvas screenshot, at least 2400px wide. -->

## How it works

```
Schedule / new brief row ─▶ AI: ideas ─▶ AI: scripts & captions per platform
   ─▶ Send for review (Approve / Edit / Reject) ─▶ wait for response
         ├─▶ Approved ─▶ Format per platform (limits, hashtags) ─▶ Save as "Ready"
         └─▶ Rejected ─▶ Log reason
```

| Step | Main nodes |
| --- | --- |
| Start | Schedule Trigger, Google Sheets Trigger |
| Generate | AI Agent, OpenAI / Anthropic Chat Model |
| Review | Telegram / Gmail "Send and Wait for Response" <!-- TODO: which channel? --> |
| Format | Code, Set |
| Output | Google Sheets (status: Ready) <!-- TODO: platform APIs if used --> |

## Required credentials

| Credential | Used by |
| --- | --- |
| OpenAI API and/or Anthropic API | Generation |
| Google Sheets OAuth2 | Briefs and output |
| Telegram Bot API (or Gmail) | Approval messages |

## Settings to fill in

| Placeholder | Where | What to put |
| --- | --- | --- |
| `YOUR_DOCUMENTID` | Sheets nodes | Your brief/content sheet ID |
| Brand voice | "Brand guidelines" Set node | Tone, audience, banned words, examples |
| Reviewer chat ID / email | Approval node | Who approves drafts |
| Approval timeout | Wait settings | e.g. 24 hours |

## Import & run

1. Download [`workflow.json`](./workflow.json) → n8n **⋯ → Import from file…**
2. Connect credentials and fill in placeholders.
3. Add a test row to the brief sheet and run **Test workflow**.
4. Approve the draft from the review message and check the sheet updates to "Ready".

## Security

No credentials, chat IDs or personal data are included. See [SECURITY.md](../SECURITY.md).
