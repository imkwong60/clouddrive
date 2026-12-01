"use strict";

const { readSession, sendError, sendJson } = require("../../lib/cloud");

module.exports = function handler(req, res) {
  if (req.method !== "GET") return res.status(405).end("Method not allowed");
  try {
    const providers = readSession(req).providers || {};
    sendJson(res, 200, {
      providers: Object.fromEntries(
        Object.entries(providers).map(([name, value]) => [name, value.account || null])
      )
    });
  } catch (error) {
    sendError(res, error);
  }
};
