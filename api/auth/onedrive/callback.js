"use strict";

const {
  appUrl,
  clearCookie,
  onedriveAccounts,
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
    if (!flow || flow.provider !== "onedrive" || !req.query.state || flow.state !== req.query.state) {
      throw new Error("Microsoft sign-in verification failed. Please try again.");
    }
    if (req.query.error) throw new Error("Microsoft sign-in was cancelled or denied.");
    if (!req.query.code) throw new Error("Microsoft did not return an authorization code.");

    const config = providerConfig("onedrive");
    const tokens = await postForm(config.tokenUrl, {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code: req.query.code,
      code_verifier: flow.verifier,
      grant_type: "authorization_code",
      redirect_uri: appUrl("/api/auth/onedrive/callback"),
      scope: "offline_access User.Read Files.ReadWrite"
    });
    const profileResponse = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName", {
      headers: { Authorization: "Bearer " + tokens.access_token }
    });
    if (!profileResponse.ok) throw new Error("Could not read the Microsoft account profile.");
    const profile = await profileResponse.json();
    if (!profile.id) throw new Error("Microsoft did not return an account ID.");
    if (flow.accountId && flow.accountId !== profile.id) {
      throw new Error("The selected Microsoft account did not match the account being reauthorized.");
    }
    const session = readSession(req);
    const accounts = onedriveAccounts(session);
    const existing = accounts[profile.id];
    accounts[profile.id] = {
      refreshToken: tokens.refresh_token || (existing && existing.refreshToken),
      account: {
        id: profile.id,
        name: profile.displayName || profile.userPrincipalName,
        email: profile.mail || profile.userPrincipalName || ""
      }
    };
    if (!accounts[profile.id].refreshToken) throw new Error("Microsoft did not issue a refresh token. Check that offline_access is allowed.");
    session.onedriveAccounts = accounts;
    delete session.providers.onedrive;
    writeSession(res, session);
    res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
    res.end();
  } catch (error) {
    redirectAuthError(res, error);
  }
};
