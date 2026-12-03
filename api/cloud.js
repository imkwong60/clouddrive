"use strict";

const crypto = require("node:crypto");
const {
  assertSameOrigin,
  providerRequest,
  sendError,
  sendJson,
  streamDownload
} = require("../lib/cloud");

const GOOGLE_API = "https://www.googleapis.com/drive/v3";
const GRAPH_API = "https://graph.microsoft.com/v1.0";
const FOLDER_MIME = "application/vnd.google-apps.folder";

function required(value, label) {
  if (typeof value !== "string" || !value) {
    const error = new Error(label + " is required.");
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function safeMimeType(value) {
  return typeof value === "string" && /^[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+$/.test(value)
    ? value
    : "application/octet-stream";
}

function accountContextFrom(req) {
  const query = req.query || {};
  let provider = typeof query.provider === "string" ? query.provider : "";
  const accountId = typeof query.accountId === "string" ? query.accountId.trim() : "";

  if (provider !== "google" && provider !== "onedrive") {
    // Infer provider from accountId when the client only sends accountId.
    const lower = accountId.toLowerCase();
    if (lower.startsWith("google:") || lower.startsWith("google_") || lower.startsWith("google-")) {
      provider = "google";
    } else if (lower.startsWith("onedrive:") || lower.startsWith("onedrive_") ||
        lower.startsWith("onedrive-") || lower.startsWith("microsoft:")) {
      provider = "onedrive";
    }
  }

  if (provider !== "google" && provider !== "onedrive") {
    const error = new Error("Choose Google Drive or OneDrive.");
    error.statusCode = 400;
    throw error;
  }

  // Keep accountId on the request so lib/cloud (and future multi-account token lookup)
  // can select the correct OAuth session without changing every providerRequest call site.
  if (accountId) {
    req.accountId = accountId;
    if (!query.accountId) query.accountId = accountId;
  }
  req.provider = provider;
  return { provider, accountId };
}

function providerFrom(req) {
  return accountContextFrom(req).provider;
}

function googleQueryEscape(value) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function encodePageToken(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function decodePageToken(value) {
  if (!value) return "";
  let url;
  try {
    url = new URL(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    const error = new Error("Invalid OneDrive page token.");
    error.statusCode = 400;
    throw error;
  }
  if (url.protocol !== "https:" || url.hostname !== "graph.microsoft.com" ||
      url.username || url.password || !url.pathname.startsWith("/v1.0/me/drive/")) {
    const error = new Error("Invalid OneDrive page token.");
    error.statusCode = 400;
    throw error;
  }
  return url.toString();
}

function normalizeGoogle(item) {
  return {
    id: item.id,
    name: item.name,
    isFolder: item.mimeType === FOLDER_MIME,
    mimeType: item.mimeType,
    size: Number(item.size || 0),
    modifiedTime: item.modifiedTime || null,
    parents: item.parents || [],
    webUrl: item.webViewLink || null,
    thumbnailUrl: item.thumbnailLink || null
  };
}

function normalizeOneDrive(item) {
  return {
    id: item.id,
    name: item.name,
    isFolder: Boolean(item.folder),
    mimeType: (item.file && item.file.mimeType) || null,
    size: Number(item.size || 0),
    modifiedTime: item.lastModifiedDateTime || null,
    parents: item.parentReference && item.parentReference.id ? [item.parentReference.id] : [],
    webUrl: item.webUrl || null,
    thumbnailUrl: item.thumbnails && item.thumbnails[0] && item.thumbnails[0].medium
      ? item.thumbnails[0].medium.url || null
      : null
  };
}

function quotaValue(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

async function getStorage(req, res, provider) {
  if (provider === "google") {
    const response = await providerRequest(req, res, provider, GOOGLE_API + "/about?fields=storageQuota");
    const data = await response.json();
    if (!data.storageQuota || typeof data.storageQuota !== "object") {
      const error = new Error("Google Drive did not return storage quota information.");
      error.statusCode = 502;
      throw error;
    }
    const total = quotaValue(data.storageQuota.limit);
    const used = quotaValue(data.storageQuota.usage);
    return sendJson(res, 200, {
      total,
      used,
      remaining: total !== null && used !== null ? Math.max(total - used, 0) : null
    });
  }

  const response = await providerRequest(req, res, provider, GRAPH_API + "/me/drive?$select=quota");
  const data = await response.json();
  if (!data.quota || typeof data.quota !== "object") {
    const error = new Error("OneDrive did not return storage quota information.");
    error.statusCode = 502;
    throw error;
  }
  const total = quotaValue(data.quota.total);
  const used = quotaValue(data.quota.used);
  const reportedRemaining = quotaValue(data.quota.remaining);
  return sendJson(res, 200, {
    total,
    used,
    remaining: reportedRemaining !== null
      ? reportedRemaining
      : total !== null && used !== null ? Math.max(total - used, 0) : null
  });
}

async function listFiles(req, res, provider) {
  const { q = "", folderId = "root", pageToken = "" } = req.query;
  if (typeof q !== "string" || typeof folderId !== "string" || typeof pageToken !== "string" || q.length > 200) {
    const error = new Error("Invalid file list query.");
    error.statusCode = 400;
    throw error;
  }
  if (provider === "google") {
    const params = new URLSearchParams({
      pageSize: "100",
      orderBy: "folder,name",
      fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,parents,thumbnailLink)",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true"
    });
    const clauses = ["trashed = false"];
    if (q) clauses.push("name contains '" + googleQueryEscape(q) + "'");
    else clauses.push("'" + googleQueryEscape(folderId) + "' in parents");
    params.set("q", clauses.join(" and "));
    if (pageToken) params.set("pageToken", pageToken);
    const response = await providerRequest(req, res, provider, GOOGLE_API + "/files?" + params);
    const data = await response.json();
    return sendJson(res, 200, {
      items: (data.files || []).map(normalizeGoogle),
      nextPageToken: data.nextPageToken || null
    });
  }

  let url;
  if (pageToken) {
    url = decodePageToken(pageToken);
  } else if (q) {
    url = GRAPH_API + "/me/drive/root/search(q='" + encodeURIComponent(q.replace(/'/g, "''")) + "')";
  } else if (folderId === "root") {
    url = GRAPH_API + "/me/drive/root/children";
  } else {
    url = GRAPH_API + "/me/drive/items/" + encodeURIComponent(folderId) + "/children";
  }
  if (!pageToken) {
    const separator = url.includes("?") ? "&" : "?";
    url += separator + "$top=100&$select=id,name,folder,file,size,lastModifiedDateTime,parentReference,webUrl&$expand=thumbnails($select=medium)";
  }
  const response = await providerRequest(req, res, provider, url);
  const data = await response.json();
  return sendJson(res, 200, {
    items: (data.value || []).map(normalizeOneDrive),
    nextPageToken: data["@odata.nextLink"] ? encodePageToken(data["@odata.nextLink"]) : null
  });
}

async function createFolder(req, res, provider, body) {
  const name = required(body.name, "Folder name");
  const parentId = body.parentId || "root";
  if (typeof parentId !== "string") {
    const error = new Error("Parent folder ID must be a string.");
    error.statusCode = 400;
    throw error;
  }
  if (provider === "google") {
    const resolvedParent = parentId === "root"
      ? await providerRequest(req, res, provider, GOOGLE_API + "/files/root?fields=id").then((response) => response.json()).then((item) => item.id)
      : parentId;
    const response = await providerRequest(req, res, provider, GOOGLE_API + "/files?fields=id,name,mimeType", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [resolvedParent] })
    });
    return sendJson(res, 201, normalizeGoogle(await response.json()));
  }
  const path = parentId === "root" ? "/me/drive/root/children" :
    "/me/drive/items/" + encodeURIComponent(parentId) + "/children";
  const response = await providerRequest(req, res, provider, GRAPH_API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "rename" })
  });
  return sendJson(res, 201, normalizeOneDrive(await response.json()));
}

async function renameItem(req, res, provider, body) {
  const id = required(body.id, "File ID");
  const name = required(body.name, "New name");
  const url = provider === "google"
    ? GOOGLE_API + "/files/" + encodeURIComponent(id)
    : GRAPH_API + "/me/drive/items/" + encodeURIComponent(id);
  const response = await providerRequest(req, res, provider, url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name })
  });
  return sendJson(res, 200, provider === "google" ? normalizeGoogle(await response.json()) : normalizeOneDrive(await response.json()));
}

async function moveItem(req, res, provider, body) {
  const id = required(body.id, "File ID");
  const parentId = required(body.parentId, "Destination folder ID");
  if (provider === "google") {
    let destinationId = parentId;
    if (parentId === "root") {
      destinationId = await providerRequest(req, res, provider, GOOGLE_API + "/files/root?fields=id")
        .then((response) => response.json())
        .then((root) => root.id);
    }
    const current = await providerRequest(
      req, res, provider,
      GRAPH_API + "/me/drive/items/" + encodeURIComponent(id) + "?$select=id,parentReference"
    ).then((response) => response.json());
    if (current.parentReference && current.parentReference.id === destinationId) {
      return sendJson(res, 200, { ok: true, unchanged: true });
    }
    const metadata = await providerRequest(
      req, res, provider,
      GOOGLE_API + "/files/" + encodeURIComponent(id) + "?fields=parents&supportsAllDrives=true"
    ).then((response) => response.json());
    if (metadata.parents && metadata.parents.includes(destinationId)) {
      return sendJson(res, 200, { ok: true, unchanged: true });
    }
    const params = new URLSearchParams({ addParents: destinationId, supportsAllDrives: "true" });
    if (metadata.parents && metadata.parents.length) params.set("removeParents", metadata.parents.join(","));
    const response = await providerRequest(
      req, res, provider,
      GOOGLE_API + "/files/" + encodeURIComponent(id) + "?" + params,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" }
    );
    return sendJson(res, 200, normalizeGoogle(await response.json()));
  }
  let destinationId = parentId;
  if (parentId === "root") {
    destinationId = await providerRequest(req, res, provider, GRAPH_API + "/me/drive/root?$select=id")
      .then((response) => response.json())
      .then((root) => root.id);
  }
  const response = await providerRequest(
    req, res, provider,
    GRAPH_API + "/me/drive/items/" + encodeURIComponent(id),
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentReference: { id: destinationId } })
    }
  );
  return sendJson(res, 200, normalizeOneDrive(await response.json()));
}

async function deleteItem(req, res, provider, body) {
  const id = required(body.id, "File ID");
  const url = provider === "google"
    ? GOOGLE_API + "/files/" + encodeURIComponent(id) + "?supportsAllDrives=true"
    : GRAPH_API + "/me/drive/items/" + encodeURIComponent(id);
  await providerRequest(req, res, provider, url, { method: "DELETE" });
  return sendJson(res, 200, { ok: true });
}

async function createUploadSession(req, res, provider, body) {
  const name = required(body.name, "File name");
  const parentId = body.parentId || "root";
  if (typeof parentId !== "string") {
    const error = new Error("Parent folder ID must be a string.");
    error.statusCode = 400;
    throw error;
  }
  const mimeType = safeMimeType(body.mimeType);
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size < 0) {
    const error = new Error("A valid file size is required.");
    error.statusCode = 400;
    throw error;
  }
  if (provider === "google") {
    const resolvedParent = parentId === "root"
      ? await providerRequest(req, res, provider, GOOGLE_API + "/files/root?fields=id").then((response) => response.json()).then((item) => item.id)
      : parentId;
    const url = GOOGLE_API.replace("/drive/v3", "/upload/drive/v3") +
      "/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime,parents,webViewLink";
    const response = await providerRequest(req, res, provider, url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Upload-Content-Type": mimeType,
        "X-Upload-Content-Length": String(size)
      },
      body: JSON.stringify({ name, parents: [resolvedParent] })
    });
    const uploadUrl = response.headers.get("Location");
    if (!uploadUrl) throw new Error("Google Drive did not return an upload URL.");
    return sendJson(res, 200, { uploadUrl, chunkSize: 10 * 1024 * 1024 });
  }
  const path = parentId === "root"
    ? "/me/drive/root:/" + encodeURIComponent(name) + ":/createUploadSession"
    : "/me/drive/items/" + encodeURIComponent(parentId) + ":/" + encodeURIComponent(name) + ":/createUploadSession";
  const response = await providerRequest(req, res, provider, GRAPH_API + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "rename", name } })
  });
  const session = await response.json();
  return sendJson(res, 200, { uploadUrl: session.uploadUrl, chunkSize: 10 * 1024 * 1024 });
}

async function getGoogleUploadStatus(res, body) {
  const uploadUrl = required(body.uploadUrl, "Google upload session URL");
  const size = Number(body.size);
  if (!Number.isSafeInteger(size) || size <= 0) {
    const error = new Error("A valid Google upload file size is required.");
    error.statusCode = 400;
    throw error;
  }
  let sessionUrl;
  try {
    sessionUrl = new URL(uploadUrl);
  } catch {
    const error = new Error("Google upload session URL is invalid.");
    error.statusCode = 400;
    throw error;
  }
  if (sessionUrl.protocol !== "https:" || sessionUrl.hostname !== "www.googleapis.com" ||
      sessionUrl.port || sessionUrl.username || sessionUrl.password || sessionUrl.hash ||
      sessionUrl.pathname !== "/upload/drive/v3/files" || !sessionUrl.searchParams.get("upload_id")) {
    const error = new Error("Google upload session URL is not accepted.");
    error.statusCode = 400;
    throw error;
  }

  const response = await fetch(sessionUrl, {
    method: "PUT",
    headers: { "Content-Range": "bytes */" + size },
    redirect: "error"
  });
  if (response.status !== 200 && response.status !== 201 && response.status !== 308) {
    const detail = (await response.text()).slice(0, 180);
    const error = new Error("Google Drive upload status request failed (" + response.status + ")" +
      (detail ? ": " + detail : "."));
    error.statusCode = 502;
    throw error;
  }
  return sendJson(res, 200, {
    status: response.status,
    range: response.headers.get("Range"),
    detail: (await response.text()).slice(0, 180)
  });
}

async function uploadEmptyFile(req, res, provider, body) {
  const name = required(body.name, "File name");
  const parentId = body.parentId || "root";
  if (typeof parentId !== "string") {
    const error = new Error("Parent folder ID must be a string.");
    error.statusCode = 400;
    throw error;
  }
  const mimeType = safeMimeType(body.mimeType);
  if (provider === "google") {
    const resolvedParent = parentId === "root"
      ? await providerRequest(req, res, provider, GOOGLE_API + "/files/root?fields=id").then((response) => response.json()).then((item) => item.id)
      : parentId;
    const boundary = "cloud-manager-" + crypto.randomBytes(12).toString("hex");
    const metadata = JSON.stringify({ name, parents: [resolvedParent] });
    const bodyText = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
      metadata + "\r\n--" + boundary + "\r\nContent-Type: " + mimeType +
      "\r\nContent-Transfer-Encoding: binary\r\n\r\n--" + boundary + "--";
    const response = await providerRequest(
      req, res, provider,
      GOOGLE_API.replace("/drive/v3", "/upload/drive/v3") +
        "/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,parents,webViewLink",
      {
        method: "POST",
        headers: { "Content-Type": "multipart/related; boundary=" + boundary },
        body: bodyText
      }
    );
    return sendJson(res, 201, normalizeGoogle(await response.json()));
  }
  const path = parentId === "root"
    ? "/me/drive/root:/" + encodeURIComponent(name) + ":/content"
    : "/me/drive/items/" + encodeURIComponent(parentId) + ":/" + encodeURIComponent(name) + ":/content";
  const response = await providerRequest(req, res, provider, GRAPH_API + path, {
    method: "PUT",
    headers: { "Content-Type": mimeType },
    body: Buffer.alloc(0)
  });
  return sendJson(res, 201, normalizeOneDrive(await response.json()));
}

async function createShareLink(req, res, provider, body) {
  const id = required(body.id, "File ID");
  if (provider === "google") {
    const fileUrl = GOOGLE_API + "/files/" + encodeURIComponent(id) +
      "?" + new URLSearchParams({ fields: "webViewLink", supportsAllDrives: "true" });
    const file = await providerRequest(req, res, provider, fileUrl).then((response) => response.json());
    if (!file.webViewLink) {
      const error = new Error("Google Drive did not return a shareable file link.");
      error.statusCode = 502;
      throw error;
    }

    const permissionsUrl = GOOGLE_API + "/files/" + encodeURIComponent(id) + "/permissions?" +
      new URLSearchParams({ fields: "permissions(id,type,role)", supportsAllDrives: "true" });
    const permissions = await providerRequest(req, res, provider, permissionsUrl)
      .then((response) => response.json());
    if (!Array.isArray(permissions.permissions)) {
      const error = new Error("Google Drive did not return the file sharing permissions.");
      error.statusCode = 502;
      throw error;
    }
    const publicPermission = permissions.permissions.find((permission) => permission.type === "anyone");
    if (publicPermission && publicPermission.role !== "reader") {
      const error = new Error("此檔案已有權限較高的公開分享設定；請先在 Google Drive 檢查權限。");
      error.statusCode = 409;
      throw error;
    }
    if (!publicPermission) {
      const permissionUrl = GOOGLE_API + "/files/" + encodeURIComponent(id) + "/permissions?" +
        new URLSearchParams({ fields: "id,type,role", supportsAllDrives: "true" });
      await providerRequest(req, res, provider, permissionUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "anyone", role: "reader", allowFileDiscovery: false })
      });
    }
    return sendJson(res, 200, { url: file.webViewLink, access: "view" });
  }

  const url = GRAPH_API + "/me/drive/items/" + encodeURIComponent(id) + "/createLink";
  const result = await providerRequest(req, res, provider, url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "view", scope: "anonymous" })
  }).then((response) => response.json());
  if (!result.link || !result.link.webUrl || result.link.type !== "view" || result.link.scope !== "anonymous") {
    const error = new Error("OneDrive did not return an anonymous view-only link.");
    error.statusCode = 502;
    throw error;
  }
  return sendJson(res, 200, { url: result.link.webUrl, access: "view" });
}

module.exports = async function handler(req, res) {
  try {
    const { provider, accountId } = accountContextFrom(req);
    // accountId is available for multi-account token resolution in lib/cloud via req.accountId / req.query.accountId
    void accountId;
    const action = req.query.action || "list";
    if (req.method === "GET" && action === "storage") return await getStorage(req, res, provider);
    if (req.method === "GET" && action === "list") return await listFiles(req, res, provider);
    if (req.method === "GET" && (action === "download" || action === "preview")) {
      return await streamDownload(req, res, provider, required(req.query.id, "File ID"),
        action === "preview" ? "inline" : "attachment");
    }
    if (req.method !== "POST") {
      const error = new Error("Unsupported cloud operation.");
      error.statusCode = 405;
      throw error;
    }
    assertSameOrigin(req);
    const body = typeof req.body === "object" && req.body ? req.body : {};
    if (action === "create-folder") return await createFolder(req, res, provider, body);
    if (action === "upload-status") {
      if (provider !== "google") {
        const error = new Error("Google upload status is only available for Google Drive.");
        error.statusCode = 400;
        throw error;
      }
      return await getGoogleUploadStatus(res, body);
    }
    if (action === "rename") return await renameItem(req, res, provider, body);
    if (action === "move") return await moveItem(req, res, provider, body);
    if (action === "delete") return await deleteItem(req, res, provider, body);
    if (action === "share-link") return await createShareLink(req, res, provider, body);
    if (action === "upload-session") return await createUploadSession(req, res, provider, body);
    if (action === "upload-empty") return await uploadEmptyFile(req, res, provider, body);
    const error = new Error("Unknown cloud operation.");
    error.statusCode = 400;
    throw error;
  } catch (error) {
    sendError(res, error);
  }
};
