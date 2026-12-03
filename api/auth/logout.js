"use strict";

const {
  assertSameOrigin,
  clearCookie,
  googleAccounts,
  readSession,
  sendError,
  sendJson,
  writeSession
} = require("../../lib/cloud");

module.exports = function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end("Method not allowed");
  try {
    assertSameOrigin(req);
    const provider = req.query.provider;
    if (provider !== "google" && provider !== "onedrive") {
      return sendJson(res, 400, { error: "Unknown cloud provider." });
    }
    const session = readSession(req);
    if (provider === "google" && typeof req.query.accountId === "string" && req.query.accountId) {
      session.googleAccounts = googleAccounts(session);
      delete session.googleAccounts[req.query.accountId];
      delete session.providers.google;
      if (!Object.keys(session.googleAccounts).length) delete session.googleAccounts;
    } else {
      delete session.providers[provider];
      if (provider === "google") delete session.googleAccounts;
    }
    if (Object.keys(session.providers).length || Object.keys(session.googleAccounts || {}).length) writeSession(res, session);
    else clearCookie(res, "cloud_session");
    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendError(res, error);
  }
};
