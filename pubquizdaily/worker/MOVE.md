# Moving Pub Quiz Daily from Netlify to Cloudflare

The address stays pubquizdaily.com, so streaks, links and home-screen icons carry on.
The domain's DNS is already on Cloudflare. The email records (iCloud, Resend) are not touched.

1. **Deploy alongside.** `npx wrangler@4 deploy`, then `node scripts/move-secrets.mjs`. Live only at the
   workers.dev address. `STORE_MODE` is `netlify`, so it shows the real numbers. `EMAIL_TIMERS` is `off`.
2. **Check it** at the workers.dev address. Read only: answering there counts in the real numbers.
3. **Switch the domain.** Friday after 08:15 UK to Wednesday, never between Thursday's preview (18:30) and Friday's
   send (06:30). Run `scripts/switch-domain.sh`; say yes to replacing the DNS records. Then uncomment `routes` in
   wrangler.jsonc and push, so later deploys keep the domain.
   Visitors still reaching Netlify for a few minutes are fine: both hosts share the same numbers.
   Undo: remove both custom domains from the Worker, then restore DNS (DNS only, grey cloud):
   A `pubquizdaily.com` 35.157.26.135 and 63.176.8.218 (or whatever is recorded on the day), CNAME `www` pubquizdaily.netlify.app.
4. **Copy the numbers.** POST `/admin/copy-store?store=<name>&offset=0` for each store, following `next`, until `inD1`
   equals `onNetlify`. Set `STORE_MODE` to `d1` and deploy straight after.
5. **Hand over the Friday email.** Remove the three schedules from netlify.toml, get that live on Netlify, and only then
   set `EMAIL_TIMERS` to `on`. All before Thursday 18:30. `weekly-sent-*` markers are copied, so a week can't send twice.
6. **Tidy up.** Leave Netlify in place for a week or two as the way back. Then deploy from GitHub (Workers Builds),
   retire weekly-promote.yml, delete copyStore, NETLIFY_API_TOKEN and the Netlify site.
