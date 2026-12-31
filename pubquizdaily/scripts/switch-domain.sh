#!/bin/bash
# Points pubquizdaily.com and www at the Cloudflare Worker.
# Refuses to run from Thursday 18:00 to Friday 08:15 UK, when Netlify is
# building and sending the Friday email. To undo, see worker/MOVE.md, step 3.
set -e
cd "$(dirname "$0")/.."
now=${TEST_NOW:-$(TZ=Europe/London date +%u%H%M)}   # weekday (1 = Monday), hour, minute
if [ "$now" -ge 41800 ] && [ "$now" -lt 50815 ]; then
  echo "Too early: Netlify is still handling this week's Friday email. Run this again after 8.15am on Friday."
  exit 1
fi
if [ "$now" -ge 40000 ] && [ "$now" -lt 41800 ]; then
  echo "It's Thursday, so tonight's email preview is too close. Run this again after 8.15am tomorrow."
  exit 1
fi
[ -n "$TEST_NOW" ] && { echo "would switch"; exit 0; }
npx -y wrangler@4 deploy --domain pubquizdaily.com --domain www.pubquizdaily.com
echo
echo "Switched. Tell Claude, who will check the live site and finish the move."
