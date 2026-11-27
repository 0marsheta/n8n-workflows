# Security & publishing checklist

Exported n8n workflows can leak more than you'd expect. **Never publish a raw export.** Run through this list every time.

## What an n8n export can contain

| Item | Where it hides | Risk |
| --- | --- | --- |
| API keys / tokens typed directly into nodes | HTTP Request headers, Code nodes, `apiKey` fields | Anyone can use your paid accounts |
| Credential references | `nodes[].credentials.<type>.id` / `.name` | Reveals your instance setup and account names |
| Webhook IDs and URLs | `nodes[].webhookId`, URLs containing `/webhook/` or `*.app.n8n.cloud` | Strangers can trigger your live workflows |
| Instance ID | `meta.instanceId` | Identifies your n8n instance |
| Pinned test data | `pinData` | Often contains **real** customer names, emails and phone numbers |
| Resource IDs | Google Sheet/Doc IDs, Airtable base IDs, WhatsApp phone number IDs | Points to your private data |
| Personal data in prompts or sticky notes | Any text field | Privacy (and possibly legal) issues |

## Checklist before every publish

1. **Export** from n8n (⋯ menu → Download) and save it as `workflow.json` in the project folder.
2. **Auto-clean** the metadata:
   ```bash
   npm run fix
   ```
   This removes credential IDs, webhook IDs, instance ID, pinned data, workflow ID and Sheets/Airtable IDs. It never touches secrets inside text, because those must be fixed in n8n itself.
3. **Scan**:
   ```bash
   npm run check
   ```
   - `ERROR` = must fix before publishing. The script exits with code 1.
   - `WARN` = review by hand (emails, phone numbers, IDs, IPs).
4. **Fix any secret at the source.** Move it into an n8n **Credential** or an environment variable (`{{ $env.MY_KEY }}`), then re-export. Don't just delete it from the JSON.
5. **Rotate any key that was ever committed**, even if you deleted it later. Git history keeps it.
6. **Check screenshots too.** Blur or crop emails, phone numbers, URLs and customer data in `screenshots/` images.
7. Commit and push. The GitHub Action runs the same scan and will fail if anything slipped through.

## If you published a secret by mistake

1. Revoke or rotate the key immediately in the provider's dashboard (OpenAI, Meta, Google…).
2. Remove it from the file and push.
3. For extra safety, rewrite git history (`git filter-repo`) or recreate the repo.

## Reporting

Found something sensitive in this repo? Email **omarsheta784@gmail.com** and I'll fix it right away.
