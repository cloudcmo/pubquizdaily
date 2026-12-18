// netlify/functions/subscribe.js
// Retired 18 Dec 2026. Bots were filling in the games signup forms and every
// address went straight onto the Friday list. All the games forms now post to
// the shared, protected signup at https://groupie.carlosfandango.net/api/subscribe
// (bot checks, confirm-your-email step, daily cap). See cloudcmo/groupie
// src/subscribe.js. This endpoint now refuses everything.
exports.handler = async function () {
  return {
    statusCode: 410,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ error: "Please refresh the page and try again." }),
  };
};
