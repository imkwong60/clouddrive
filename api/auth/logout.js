"use strict";

const { assertSameOrigin, clearCookie, readSession, sendError, sendJson, writeSession } = require("../../lib/cloud");

module.exports = function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end("Method not allowed");
  try {
    assertSameOrigin(req);
    const provider = req.query.provider;
    if (provider !== "google" && provider !== "onedrive") {
      return sendJson(res, 400, { error: "Unknown cloud provider." });
    }
    const session = readSession(req);
    delete session.providers[provider];
    if (Object.keys(session.providers).length) writeSession(res, session);
    else clearCookie(res, "cloud_session");
    sendJson(res, 200, { ok: true });
  } catch (error) {
    sendError(res, error);
  }
};
