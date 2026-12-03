"use strict";

const {
  appUrl,
  clearCookie,
  googleAccounts,
  postForm,
  providerConfig,
  readCookie,
  readSession,
  redirectAuthError,
  unseal,
  writeSession
} = require("../../../lib/cloud");

module.exports = async function handler(req, res) {
  try {
    if (req.method !== "GET") return res.status(405).end("Method not allowed");
    const flow = unseal(readCookie(req, "cloud_oauth_state"));
    clearCookie(res, "cloud_oauth_state");
    if (!flow || flow.provider !== "google" || !req.query.state || flow.state !== req.query.state) {
      throw new Error("Google sign-in verification failed. Please try again.");
    }
    if (req.query.error) throw new Error("Google sign-in was cancelled or denied.");
    if (!req.query.code) throw new Error("Google did not return an authorization code.");

    const config = providerConfig("google");
    const tokens = await postForm(config.tokenUrl, {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code: req.query.code,
      code_verifier: flow.verifier,
      grant_type: "authorization_code",
      redirect_uri: appUrl("/api/auth/google/callback")
    });
    const profileResponse = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: "Bearer " + tokens.access_token }
    });
    if (!profileResponse.ok) throw new Error("Could not read the Google account profile.");
    const profile = await profileResponse.json();
    if (!profile.sub) throw new Error("Google did not return an account ID.");
    if (flow.accountId && flow.accountId !== profile.sub) {
      throw new Error("The selected Google account did not match the account being reauthorized.");
    }
    const session = readSession(req);
    const accounts = googleAccounts(session);
    const existing = accounts[profile.sub];
    accounts[profile.sub] = {
      refreshToken: tokens.refresh_token || (existing && existing.refreshToken),
      account: { id: profile.sub, name: profile.name || profile.email, email: profile.email || "" }
    };
    if (!accounts[profile.sub].refreshToken) {
      throw new Error("Google did not issue a refresh token. Remove this app from Google Account access and connect again.");
    }
    session.googleAccounts = accounts;
    delete session.providers.google;
    writeSession(res, session);
    res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
    res.end();
  } catch (error) {
    redirectAuthError(res, error);
  }
};
