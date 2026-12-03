"use strict";

const { googleAccounts, readSession, sendError, sendJson } = require("../../lib/cloud");

module.exports = function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end("Method not allowed");
  try {
    const session = readSession(req);
    const providers = session.providers || {};
    const accounts = Object.entries(googleAccounts(session))
      .map(([id, value]) => ({ ...(value.account || {}), id, provider: "google" }));
    if (providers.onedrive && providers.onedrive.account) {
      accounts.push({ ...providers.onedrive.account, provider: "onedrive" });
    }
    sendJson(res, 200, {
      providers: accounts
    });
  } catch (error) {
    sendError(res, error);
  }
};
