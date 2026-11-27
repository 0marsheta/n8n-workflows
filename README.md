# n8n Workflows by Omar Sheta

Production-style AI automations built with **n8n**, **LLMs** and **APIs**. Each folder contains a sanitized workflow export you can import into your own n8n instance, plus setup notes.

> 📂 Full case studies (problem, architecture, demo videos):
> **[Portfolio →](https://omar-sheta.vercel.app)** <!-- TODO: replace with your real portfolio URL -->

| Workflow | What it does | Case study |
| --- | --- | --- |
| [AI Lead Management System](./ai-lead-management) | Captures leads from forms, WhatsApp and email, scores them with AI, replies, updates the CRM and runs follow-ups. | [Read →](https://omar-sheta.vercel.app/projects/ai-lead-management) |
| [AI E-commerce Assistant](./ai-ecommerce-assistant) | Answers order-status questions with live data, classifies messages and routes complaints to a human. | [Read →](https://omar-sheta.vercel.app/projects/ai-ecommerce-assistant) |
| [AI Content Automation](./ai-content-automation) | Turns a brief into ideas, scripts and platform-ready drafts, with a human approval step. | [Read →](https://omar-sheta.vercel.app/projects/ai-content-automation) |
| [Portfolio contact form](./portfolio-contact-form) | Receives portfolio contact-form submissions (Header Auth) and emails them to me. | n/a |

## How to import a workflow

1. Download the `workflow.json` from the folder you want.
2. In n8n, open **Workflows → Create workflow**, then use the **⋯ menu → Import from file…** and choose the file.
3. Open every node that shows a ⚠️ warning and select **your own credentials** (none are included).
4. Fill in the values marked `YOUR_…` (sheet IDs, base IDs, phone number IDs…).
5. Run it once with **Test workflow** before activating it.

Each folder's README lists the exact credentials and settings it needs.

## Security

Every file here is checked before publishing. No API keys, credential IDs, webhook URLs, instance IDs or personal data are included. See [SECURITY.md](./SECURITY.md).

```bash
npm run check        # scan every workflow (fails if anything sensitive is found)
npm run fix          # auto-remove n8n metadata (credential IDs, webhook IDs, pinned data…)
```

A GitHub Action runs the same check on every push.

## Contact

Need a workflow like these for your business? **omarsheta784@gmail.com** · [LinkedIn](https://www.linkedin.com/in/0mar-sheta)
