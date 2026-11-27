# Portfolio contact form

Receives submissions from the portfolio's contact form and emails them to you.

```
Portfolio form ─▶ /api/contact (Vercel Function: validation, spam filter, rate limit)
               ─▶ n8n Webhook (Header Auth) ─▶ Respond {ok:true} ─▶ Gmail: email me the inquiry
```

The browser never sees the webhook URL or the secret. They live only in Vercel environment variables.

## Payload sent to the webhook

```json
{
  "name": "Jane Smith",
  "email": "jane@company.com",
  "company": "Acme Inc.",
  "budget": "1k-3k",
  "budgetLabel": "$1,000 – $3,000",
  "description": "We want to automate…",
  "source": "portfolio-contact-form",
  "page": "/",
  "submittedAt": "2026-11-27T18:00:00.000Z"
}
```

Header: `X-Webhook-Secret: <your secret>`

## Setup (about 10 minutes)

1. **Generate a secret** (any long random string). In PowerShell:
   ```powershell
   -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
   ```
2. **Import** [`workflow.json`](./workflow.json) into n8n (⋯ → Import from file).
3. **Webhook node** → Authentication: *Header Auth* → create a credential:
   - Name: `X-Webhook-Secret`
   - Value: the secret from step 1
4. **Gmail node** → connect your Gmail credential and change **To** (`you@example.com`) to your inbox.
5. **Activate** the workflow and copy the webhook's **Production URL**.
6. **Vercel** → your project → Settings → Environment Variables → add (Production + Preview):
   - `CONTACT_WEBHOOK_URL` = the Production URL from step 5
   - `CONTACT_WEBHOOK_SECRET` = the secret from step 1
7. **Redeploy** (Deployments → ⋯ → Redeploy), then send a test message from the live site.

## Troubleshooting

| What the form says | Cause |
| --- | --- |
| "The contact form isn’t connected yet." | Env vars missing in Vercel (or you redeployed before adding them), or the site is on GitHub Pages (no server functions) |
| "I couldn’t receive your message right now." | n8n is down, the workflow isn't active, or the secret doesn't match (n8n returns 403) |
| "Too many messages in a short time." | More than 5 submissions in 10 minutes from the same IP |
