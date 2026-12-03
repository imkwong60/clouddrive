"use strict";

const {
  assertSameOrigin,
  clearCookie,
  googleAccounts,
  onedriveAccounts,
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
    if (typeof req.query.accountId === "string" && req.query.accountId) {
      const accounts = provider === "google" ? googleAccounts(session) : onedriveAccounts(session);
      delete accounts[req.query.accountId];
      const key = provider === "google" ? "googleAccounts" : "onedriveAccounts";
      const legacyKey = provider;
      if (Object.keys(accounts).length) session[key] = accounts;
      else delete session[key];
      delete session.providers[legacyKey];
    } else {
      delete session.providers[provider];
      delete session[provider === "google" ? "googleAccounts" : "onedriveAccounts"];
    }
    if (Object.keys(session.providers).length || Object.keys(session.googleAccounts || {}).length ||
        Object.keys(session.onedriveAccounts || {}).length) writeSession(res, session);
    else clearCookie(res, "cloud_session");
    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendError(res, error);
  }
};
