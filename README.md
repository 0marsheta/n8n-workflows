# n8n Workflows by Omar Sheta

Production-style AI automations built with **n8n**, **LLMs** and **APIs**. Each folder contains a sanitized workflow export you can import into your own n8n instance, plus setup notes.

> 📂 Full case studies (problem, architecture, demo videos):
> **[Portfolio →](https://omar-sheta.vercel.app)** <!-- TODO: replace with your real portfolio URL -->

| Project | What it does | Tested with | Case study |
| --- | --- | --- | --- |
| [AI Lead Management System](./ai-lead-management) | Form + Gmail intake, AI lead scoring, swappable CRM module (Google Sheets / HubSpot), auto-replies, hot-lead alerts, 3-step follow-ups | 25 end-to-end checks | [Read →](https://omar-sheta.vercel.app/projects/ai-lead-management) |
| [AI E-commerce Assistant](./ai-ecommerce-assistant) | Email + chat support: intent/sentiment classification, verified order lookup, answers from a knowledge base, prioritized tickets | 14 end-to-end checks | [Read →](https://omar-sheta.vercel.app/projects/ai-ecommerce-assistant) |
| [AI Content Automation](./ai-content-automation) | Brief → ideas → LinkedIn / X / Instagram / video drafts, platform rules in code, human approval by email | 14 end-to-end checks + real approval | [Read →](https://omar-sheta.vercel.app/projects/ai-content-automation) |
| [Portfolio contact form](./portfolio-contact-form) | Receives portfolio contact-form submissions (Header Auth) and emails them to me | n/a | n/a |

All workflows were built and tested on a self-hosted **n8n 2.48** instance with OpenAI, Gmail and Google Sheets.

## How to import a workflow

1. Download the `.json` files from the project folder (each project's README says which to import first).
2. In n8n, open **Workflows → Create workflow**, then use the **⋯ menu → Import from file…** and choose the file.
3. Open every node that shows a ⚠️ warning and select **your own credentials** (none are included).
4. Fill in the values marked `YOUR_…` (sheet IDs, base IDs, phone number IDs…).
5. Run it once with **Test workflow** before activating it.

Each folder's README lists the exact credentials and settings it needs.

## How these were built and tested

The workflows are generated from code in [`builder/`](./builder), so the business logic in Code nodes is real JavaScript with unit tests (`node --test builder/*/logic.test.mjs`). Each project also has an end-to-end suite (`builder/<project>/test.mjs`) that runs sample data through the live workflows via a token-protected test webhook and checks the results in Google Sheets. `scripts/n8n-api.mjs` deploys through the n8n API but can only touch workflows it created (names starting with `[Portfolio]`), and has no delete command.

## Security

Every file here is checked before publishing. No API keys, credential IDs, webhook URLs, instance IDs or personal data are included. See [SECURITY.md](./SECURITY.md).

```bash
npm run check        # scan every workflow (fails if anything sensitive is found)
npm run fix          # auto-remove n8n metadata (credential IDs, webhook IDs, pinned data…)
```

A GitHub Action runs the same check on every push.

## Contact

Need a workflow like these for your business? **omarsheta784@gmail.com** · [LinkedIn](https://www.linkedin.com/in/0mar-sheta)
