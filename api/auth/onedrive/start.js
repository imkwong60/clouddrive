"use strict";

const crypto = require("node:crypto");
const { appUrl, cookieHeader, requiredEnv, seal, sendError } = require("../../../lib/cloud");

module.exports = function handler(req, res) {
  try {
    if (req.method !== "GET") return res.status(405).end("Method not allowed");
    const state = crypto.randomBytes(24).toString("base64url");
    const verifier = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const redirectUri = appUrl("/api/auth/onedrive/callback");
    const accountId = typeof req.query.accountId === "string" ? req.query.accountId : "";
    const loginHint = typeof req.query.login_hint === "string" ? req.query.login_hint : "";
    const cookieValue = seal({ provider: "onedrive", state, verifier, accountId });
    res.setHeader("Set-Cookie", cookieHeader("cloud_oauth_state", encodeURIComponent(cookieValue), 600));
    const authorize = new URL("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    authorize.search = new URLSearchParams({
      client_id: requiredEnv("MICROSOFT_CLIENT_ID"),
      redirect_uri: redirectUri,
      response_type: "code",
      response_mode: "query",
      scope: "offline_access User.Read Files.ReadWrite",
      ...(loginHint ? { login_hint: loginHint } : {}),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "select_account"
    }).toString();
    res.writeHead(302, { Location: authorize.toString(), "Cache-Control": "no-store" });
    res.end();
  } catch (error) {
    sendError(res, error);
  }
};
