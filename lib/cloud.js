"use strict";

const crypto = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const SESSION_COOKIE = "cloud_session";
const STATE_COOKIE = "cloud_oauth_state";
const COOKIE_AGE = 60 * 60 * 24 * 30;
const requestTokens = new WeakMap();

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error("Missing required environment variable: " + name);
  return value;
}

function appUrl(path) {
  return new URL(path, requiredEnv("APP_URL")).toString();
}

function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || origin !== new URL(requiredEnv("APP_URL")).origin) {
    const error = new Error("Request origin was not accepted.");
    error.statusCode = 403;
    throw error;
  }
}

function secretKey() {
  const secret = requiredEnv("SESSION_SECRET");
  if (Buffer.byteLength(secret) < 32) throw new Error("SESSION_SECRET must contain at least 32 bytes.");
  return crypto.createHash("sha256").update(secret).digest();
}

function seal(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secretKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

function unseal(value) {
  if (!value) return null;
  try {
    const [iv, tag, encrypted] = value.split(".").map((part) => Buffer.from(part, "base64url"));
    if (!iv || !tag || !encrypted) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", secretKey(), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

function cookieHeader(name, value, maxAge) {
  return name + "=" + value + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}

function appendCookie(res, value) {
  const existing = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", existing ? [].concat(existing, value) : value);
}

function readCookie(req, name) {
  const raw = req.headers.cookie || "";
  const prefix = name + "=";
  const entry = raw.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : "";
}

function writeSession(res, session) {
  const value = seal(session);
  if (value.length > 3500) throw new Error("Cloud account session is too large to store securely.");
  appendCookie(res, cookieHeader(SESSION_COOKIE, encodeURIComponent(value), COOKIE_AGE));
}

function clearCookie(res, name) {
  appendCookie(res, cookieHeader(name, "", 0));
}

function readSession(req) {
  const session = unseal(readCookie(req, SESSION_COOKIE));
  if (!session || typeof session !== "object" || !session.providers || typeof session.providers !== "object") {
    return { providers: {} };
  }
  return session;
}

function googleAccounts(session) {
  const accounts = { ...(session.googleAccounts || {}) };
  const legacy = session.providers.google;
  if (legacy && legacy.refreshToken && legacy.account && legacy.account.id &&
      !accounts[legacy.account.id]) {
    accounts[legacy.account.id] = legacy;
  }
  return accounts;
}

function googleAccountFor(session, accountId) {
  const accounts = googleAccounts(session);
  if (accountId && accounts[accountId]) return accounts[accountId];
  const legacy = session.providers.google;
  if (legacy && legacy.refreshToken &&
      (!accountId || !legacy.account || !legacy.account.id || legacy.account.id === accountId)) {
    return legacy;
  }
  return null;
}

function onedriveAccounts(session) {
  const accounts = { ...(session.onedriveAccounts || {}) };
  const legacy = session.providers.onedrive;
  if (legacy && legacy.refreshToken && legacy.account && legacy.account.id &&
      !accounts[legacy.account.id]) {
    accounts[legacy.account.id] = legacy;
  }
  return accounts;
}

function onedriveAccountFor(session, accountId) {
  const accounts = onedriveAccounts(session);
  if (accountId && accounts[accountId]) return accounts[accountId];
  const legacy = session.providers.onedrive;
  if (legacy && legacy.refreshToken &&
      (!accountId || !legacy.account || !legacy.account.id || legacy.account.id === accountId)) {
    return legacy;
  }
  return null;
}

function providerConfig(provider) {
  if (provider === "google") {
    return {
      clientId: requiredEnv("GOOGLE_CLIENT_ID"),
      clientSecret: requiredEnv("GOOGLE_CLIENT_SECRET"),
      tokenUrl: "https://oauth2.googleapis.com/token"
    };
  }
  if (provider === "onedrive") {
    return {
      clientId: requiredEnv("MICROSOFT_CLIENT_ID"),
      clientSecret: requiredEnv("MICROSOFT_CLIENT_SECRET"),
      tokenUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/token"
    };
  }
  throw new Error("Unsupported cloud provider.");
}

async function postForm(url, values) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(values)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error_description || body.error || "Cloud authentication failed (" + response.status + ").");
    error.statusCode = body.error === "invalid_grant" ? 401 : response.status;
    throw error;
  }
  return body;
}

async function getAccessToken(req, res, provider) {
  const accountId = provider === "google" || provider === "onedrive"
    ? String(req.accountId || (req.query && req.query.accountId) || "")
    : "";
  const tokenKey = provider + ":" + accountId;
  const cached = requestTokens.get(req);
  if (cached && cached[tokenKey]) return cached[tokenKey];
  const session = readSession(req);
  const account = provider === "google"
    ? googleAccountFor(session, accountId)
    : provider === "onedrive"
      ? onedriveAccountFor(session, accountId)
      : session.providers[provider];
  if (!account || !account.refreshToken) {
    const error = new Error("Connect this cloud account first.");
    error.statusCode = 401;
    throw error;
  }
  const config = providerConfig(provider);
  const tokens = await postForm(config.tokenUrl, {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "refresh_token",
    refresh_token: account.refreshToken,
    ...(provider === "onedrive" ? { scope: "offline_access User.Read Files.ReadWrite" } : {})
  });
  if (!tokens.access_token) throw new Error("Cloud provider did not return an access token.");
  if (tokens.refresh_token) account.refreshToken = tokens.refresh_token;
  if (provider === "google" && accountId) {
    session.googleAccounts = googleAccounts(session);
    session.googleAccounts[accountId] = account;
    delete session.providers.google;
  } else if (provider === "onedrive" && accountId) {
    session.onedriveAccounts = onedriveAccounts(session);
    session.onedriveAccounts[accountId] = account;
    delete session.providers.onedrive;
  }
  writeSession(res, session);
  const current = requestTokens.get(req) || {};
  current[tokenKey] = tokens.access_token;
  requestTokens.set(req, current);
  return tokens.access_token;
}

async function providerRequest(req, res, provider, url, options = {}) {
  const accessToken = await getAccessToken(req, res, provider);
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", "Bearer " + accessToken);
  const response = await fetch(url, { ...options, headers });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(
      (payload.error && (payload.error.message || payload.error_description)) ||
      payload.error_description ||
      "Cloud request failed (" + response.status + ")."
    );
    error.statusCode = response.status;
    throw error;
  }
  return response;
}

async function streamDownload(req, res, provider, itemId, disposition = "attachment") {
  let url;
  let name = "download";
  let mimeType = "application/octet-stream";
  if (provider === "google") {
    const metadata = await providerRequest(
      req,
      res,
      provider,
      "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(itemId) +
        "?fields=name,mimeType&supportsAllDrives=true"
    ).then((response) => response.json());
    name = metadata.name || name;
    mimeType = metadata.mimeType || mimeType;
    if (mimeType.startsWith("application/vnd.google-apps.")) {
      url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(itemId) +
        "/export?mimeType=application%2Fpdf";
      name += ".pdf";
      mimeType = "application/pdf";
    } else {
      url = "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(itemId) + "?alt=media";
    }
  } else {
    const metadata = await providerRequest(
      req,
      res,
      provider,
      "https://graph.microsoft.com/v1.0/me/drive/items/" + encodeURIComponent(itemId) +
        "?$select=name,file"
    ).then((response) => response.json());
    name = metadata.name || name;
    mimeType = (metadata.file && metadata.file.mimeType) || mimeType;
    url = "https://graph.microsoft.com/v1.0/me/drive/items/" + encodeURIComponent(itemId) + "/content";
  }

  const response = await providerRequest(req, res, provider, url);
  if (!response.body) throw new Error("The cloud provider returned an empty file.");
  const safeName = name.replace(/[\r\n"]/g, "_");
  res.statusCode = 200;
  res.setHeader("Content-Type", mimeType);
  res.setHeader("Content-Disposition", disposition + "; filename*=UTF-8''" + encodeURIComponent(safeName));
  res.setHeader("Cache-Control", "private, no-store");
  await pipeline(Readable.fromWeb(response.body), res);
}

function sendJson(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
}

function sendError(res, error) {
  if (res.headersSent) {
    res.destroy(error);
    return;
  }
  console.error("Cloud API error:", error);
  sendJson(res, error.statusCode || 500, { error: error.message || "Unexpected cloud service error." });
}

function redirectAuthError(res, error) {
  console.error("Cloud account authorization failed:", error);
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(302, { Location: "/?authError=1", "Cache-Control": "no-store" });
  res.end();
}

module.exports = {
  SESSION_COOKIE,
  STATE_COOKIE,
  appUrl,
  assertSameOrigin,
  clearCookie,
  cookieHeader,
  getAccessToken,
  googleAccounts,
  googleAccountFor,
  onedriveAccounts,
  onedriveAccountFor,
  postForm,
  providerConfig,
  providerRequest,
  readSession,
  readCookie,
  redirectAuthError,
  requiredEnv,
  seal,
  sendError,
  sendJson,
  streamDownload,
  unseal,
  writeSession,
  appendCookie
};
