# Pub Quiz Daily

Site code lives in `pubquizdaily/` (Netlify base directory). Repo root is this folder.

## Netlify deploys: staging by default, main once a week

This site is on Netlify's free plan. Every push to `main` is a production
deploy costing 15 credits, out of 300 a month for the whole account (shared
with Whenly). Pushes to `staging` are branch deploys and cost nothing.

- Commit and push to `staging`. Never push to `main` directly.
- A GitHub Action (`.github/workflows/weekly-promote.yml`) merges `staging`
  into `main` every Thursday at 08:00 UTC, if staging has anything new.
- A local pre-push hook blocks pushes to `main`. If something is genuinely
  urgent, say so to Carl and let him run `pubquizdaily/deploy-main.sh` (it sets `PROMOTE_OK=1`).
- Batch work: several changes in one week still cost one deploy.
- Friday email changes (`netlify/functions/weekly-preview.js` and friends) must
  be on `staging` before Thursday 08:00 UTC, because the Thursday 18:30 UK
  preview runs from whatever is live on `main`.
- Cross-game changes (Guff bar etc.) that touch this repo: push to `staging`
  here even when the Cloudflare games deploy straight away.

## Questions: topped up monthly

- The game reads the `multi` tab of the Google Sheet live. An empty day shows players an error page.
- A monthly scheduled Claude task writes new questions from the Tom Cobley archive (D1 `quiz-archive`), appends them to `pubquizdaily/question-drafts.json` and pushes to `staging`. It uses Carl's Claude subscription. Never use the Anthropic API for this.
- That push runs `.github/workflows/load-questions.yml`, which checks the drafts, writes them to the sheet and adds pictures. It needs the `PQD_SHEET_CONFIG` repository secret (the contents of `image-search.config.json`).
- `.github/workflows/question-stock.yml` opens an issue if fewer than 14 days are left.
