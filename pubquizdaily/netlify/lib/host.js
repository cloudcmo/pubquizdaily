// Pub Quiz Daily moved to Cloudflare on 1 Jan 2027. The Netlify site is kept for
// a while as a way back, but must never send or build the Friday email again:
// the two sites no longer share a record of what has been sent.
// worker/store.mjs sets the flag on Cloudflare; on Netlify it is never set.
// Going back to Netlify for good? Remove the calls to this, and restore the
// schedules in netlify.toml.
exports.retired = () => !globalThis.PQD_ON_CLOUDFLARE;
