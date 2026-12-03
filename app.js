"use strict";

(() => {
  const DB_NAME = "cloud-manager-local";
  const DB_VERSION = 1;
  const CHUNK_SIZE = 10 * 1024 * 1024;
  const GOOGLE_MAX_FILE_SIZE = 5_000_000_000_000;
  const ONEDRIVE_MAX_FILE_SIZE = 250_000_000_000;
  const ZIP_MAX_SIZE = 1_000_000_000;
  const ZIP_MAX_ENTRIES = 0xffff;
  const MAX_IMAGE_PIXELS = 40_000_000;
  const MAX_VIDEO_CONVERT_SIZE = 100 * 1024 * 1024;
  const MAX_VIDEO_CONVERT_DURATION = 10 * 60;
  const JPEG_QUALITY = 0.82;
  const MIN_PREVIEW_SCALE = 1;
  const MAX_PREVIEW_SCALE = 5;
  const ACCOUNTS_KEY = "cloud-manager.accounts";
  const FILE_CATEGORIES = ["資料夾", "圖片", "影片", "ZIP", "RAR", "7Z", "壓縮檔", "PDF", "文件", "試算表", "簡報", "音訊", "其他"];
  const state = {
    provider: "all",
    uploadProvider: "",
    providers: {},
    folderId: "root",
    folderName: "",
    breadcrumbs: [],
    items: [],
    nextPageToken: null,
    search: "",
    selected: new Map(),
    loading: false,
    loadId: 0,
    uploading: false,
    downloading: false,
    pendingUpload: null,
    pendingDownload: null,
    storage: { google: null, onedrive: null }
  };
  const $ = (selector) => document.querySelector(selector);
  const ui = {
    rows: $("#fileRows"),
    panel: $("#statePanel"),
    panelTitle: $("#stateTitle"),
    panelDescription: $("#stateDescription"),
    loading: $("#loading"),
    notice: $("#notice"),
    summary: $("#fileSummary"),
    resultCount: $("#resultCount"),
    breadcrumbs: $("#breadcrumbs"),
    search: $("#searchInput"),
    connect: $("#connectButton"),
    upload: $("#uploadButton"),
    uploadProvider: $("#uploadProviderSelect"),
    dropOverlay: $("#dropOverlay"),
    picker: $("#filePicker"),
    uploadOptions: $("#uploadOptionsDialog"),
    uploadFilesSummary: $("#uploadFilesSummary"),
    uploadLimits: $("#uploadLimits"),
    compressImages: $("#compressImagesOption"),
    zipFilesRow: $("#zipFilesRow"),
    zipFiles: $("#zipFilesOption"),
    zipFilesHelp: $("#zipFilesHelp"),
    createUploadFolder: $("#createUploadFolderOption"),
    uploadFolderFields: $("#uploadFolderFields"),
    uploadFolderName: $("#uploadFolderName"),
    uploadFolderHelp: $("#uploadFolderHelp"),
    convertVideos: $("#convertVideosOption"),
    convertVideosRow: $("#convertVideosRow"),
    videoConversionHelp: $("#videoConversionHelp"),
    startUpload: $("#startUploadButton"),
    cancelUpload: $("#cancelUploadOptions"),
    refresh: $("#refreshButton"),
    newFolder: $("#newFolderButton"),
    move: $("#moveButton"),
    selectionCount: $("#selectionCount"),
    selectAll: $("#selectAllButton"),
    clearSelection: $("#clearSelectionButton"),
    downloadSelected: $("#downloadSelectedButton"),
    loadMore: $("#loadMoreButton"),
    back: $("#backButton"),
    title: $("#providerTitle"),
    storageInfo: {
      google: $("#googleStorageInfo"),
      onedrive: $("#onedriveStorageInfo")
    },
    disconnect: $("#disconnectButton"),
    toast: $("#toastRegion"),
    preview: $("#previewDialog"),
    previewName: $("#previewName"),
    previewStage: $("#previewStage"),
    previewImage: $("#previewImage"),
    previewMessage: $("#previewMessage"),
    previewDownload: $("#previewDownload"),
    previewZoomControls: $("#previewZoomControls"),
    zoomOut: $("#zoomOutButton"),
    zoomReset: $("#zoomResetButton"),
    zoomIn: $("#zoomInButton"),
    shareDialog: $("#shareDialog"),
    shareLink: $("#shareLinkInput"),
    downloadDialog: $("#downloadOptionsDialog"),
    downloadSummary: $("#downloadSelectionSummary"),
    downloadIndividual: $("#downloadIndividualOption"),
    downloadZip: $("#downloadZipOption"),
    downloadHelp: $("#downloadOptionsHelp"),
    downloadProgress: $("#downloadProgress"),
    downloadProgressText: $("#downloadProgressText"),
    downloadProgressBar: $("#downloadProgressBar"),
    confirmDownload: $("#confirmDownloadButton"),
    cancelDownload: $("#cancelDownloadOptions"),
    downloadZipLink: $("#downloadZipLink")
  };
  const previewZoom = {
    scale: 1,
    x: 0,
    y: 0,
    pointers: new Map(),
    pinch: null,
    drag: null
  };
  let fileDragDepth = 0;

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("snapshots")) db.createObjectStore("snapshots", { keyPath: "key" });
        if (!db.objectStoreNames.contains("uploads")) db.createObjectStore("uploads", { keyPath: "id", autoIncrement: true });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("無法開啟離線儲存空間。"));
    });
  }

  async function dbRequest(storeName, mode, action) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      let request;
      try {
        request = action(transaction.objectStore(storeName));
      } catch (error) {
        db.close();
        reject(error);
        return;
      }
      transaction.oncomplete = () => {
        resolve(request ? request.result : undefined);
        db.close();
      };
      transaction.onerror = () => {
        reject(transaction.error || new Error("離線儲存操作失敗。"));
        db.close();
      };
      transaction.onabort = () => {
        reject(transaction.error || new Error("離線儲存操作已中止。"));
        db.close();
      };
    });
  }

  function snapshotKey(provider, folderId, query) {
    return [provider, folderId, query.toLocaleLowerCase()].join("|");
  }

  async function getSnapshot(provider, folderId, query) {
    return dbRequest("snapshots", "readonly", (store) => store.get(snapshotKey(provider, folderId, query)));
  }

  async function saveSnapshot(provider, folderId, query, items) {
    return dbRequest("snapshots", "readwrite", (store) => store.put({
      key: snapshotKey(provider, folderId, query),
      items: items.map(({ thumbnailUrl, ...item }) => item),
      savedAt: Date.now()
    }));
  }

  async function callApi(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options });
    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.includes("application/json") ? await response.json() : null;
    if (!response.ok) {
      const error = new Error((payload && payload.error) || "伺服器要求失敗（" + response.status + "）。");
      error.statusCode = response.status;
      throw error;
    }
    return payload;
  }

  function toast(message, error = false) {
    const node = document.createElement("div");
    node.className = "toast" + (error ? " error" : "");
    node.textContent = message;
    ui.toast.append(node);
    window.setTimeout(() => node.remove(), 4800);
  }

  function setNotice(message, type = "") {
    ui.notice.textContent = message;
    ui.notice.className = "notice" + (type ? " " + type : "");
    ui.notice.hidden = !message;
  }

  function setUploadActivity(message, percent, progressText) {
    const label = document.createElement("span");
    label.textContent = message;
    const progress = document.createElement("progress");
    progress.setAttribute("aria-label", message);
    const children = [label, progress];
    if (Number.isFinite(percent)) {
      progress.max = 100;
      progress.value = Math.max(0, Math.min(100, percent));
      const percentage = document.createElement("span");
      percentage.textContent = progressText || Math.floor(progress.value) + "%";
      children.push(percentage);
    } else {
      progress.removeAttribute("value");
    }
    ui.notice.replaceChildren(...children);
    ui.notice.className = "notice upload-progress";
    ui.notice.hidden = false;
  }

  function connectedProviders() {
    return ["google", "onedrive"].filter((provider) => state.providers[provider]);
  }

  function providerLabel(provider) {
    return provider === "google" ? "Google Drive" : "OneDrive";
  }

  function formatCapacity(value) {
    if (value === null || !Number.isFinite(value)) return "未知";
    if (value === 0) return "0 B";
    return formatSize(value);
  }

  function renderStorageInfo(provider) {
    const node = ui.storageInfo[provider];
    const storage = state.storage[provider];
    if (!state.providers[provider]) {
      node.hidden = true;
      node.textContent = "";
      node.title = "";
      return;
    }
    node.hidden = false;
    if (!storage) {
      node.textContent = navigator.onLine ? "讀取容量中…" : "離線，容量未更新";
      node.title = "";
      return;
    }
    node.textContent = storage.total === null || storage.remaining === null
      ? "容量資訊未完整提供"
      : "剩餘 " + formatCapacity(storage.remaining) + " / " + formatCapacity(storage.total);
    node.title = "總容量 " + formatCapacity(storage.total) +
      " · 已用 " + formatCapacity(storage.used) +
      " · 剩餘 " + formatCapacity(storage.remaining);
  }

  async function loadStorageInfo(provider) {
    if (!state.providers[provider]) return;
    const node = ui.storageInfo[provider];
    node.hidden = false;
    node.textContent = navigator.onLine ? "讀取容量中…" : "離線，容量未更新";
    node.title = "";
    if (!navigator.onLine) return;
    try {
      const params = new URLSearchParams({ provider, action: "storage" });
      const data = await callApi("/api/cloud?" + params.toString());
      const values = [data && data.total, data && data.used, data && data.remaining];
      if (!data || values.some((value) => value !== null &&
          (typeof value !== "number" || !Number.isFinite(value) || value < 0))) {
        throw new Error("容量資訊格式不正確。");
      }
      if (!state.providers[provider]) return;
      state.storage[provider] = {
        total: data.total,
        used: data.used,
        remaining: data.remaining
      };
      renderStorageInfo(provider);
    } catch (error) {
      if (!state.providers[provider]) return;
      state.storage[provider] = null;
      node.textContent = "容量資訊暫不可用";
      node.title = error.message;
    }
  }

  async function refreshStorageInfo() {
    await Promise.all(connectedProviders().map(loadStorageInfo));
  }

  function updateHeader() {
    const current = state.provider === "all" ? "所有雲端" : providerLabel(state.provider);
    const accounts = connectedProviders();
    ui.title.textContent = current;
    ui.connect.textContent = state.providers[state.provider]
      ? "已連結 " + providerLabel(state.provider)
      : "連結 " + providerLabel(state.provider === "all" ? "google" : state.provider);
    ui.connect.hidden = state.provider === "all" || Boolean(state.providers[state.provider]);
    ui.upload.disabled = state.uploading || (state.provider === "all" ? accounts.length === 0 : !state.providers[state.provider]);
    ui.refresh.disabled = state.uploading;
    ui.uploadProvider.hidden = state.provider !== "all" || accounts.length === 0;
    if (ui.uploadProvider.hidden) {
      state.uploadProvider = state.providers[state.provider] ? state.provider : "";
    } else {
      const currentOptions = Array.from(ui.uploadProvider.options).map((option) => option.value);
      if (currentOptions.join("|") !== accounts.join("|")) {
        ui.uploadProvider.replaceChildren(...accounts.map((provider) => {
          const option = document.createElement("option");
          option.value = provider;
          option.textContent = providerLabel(provider);
          return option;
        }));
      }
      if (!accounts.includes(state.uploadProvider)) state.uploadProvider = accounts[0];
      ui.uploadProvider.value = state.uploadProvider;
    }
    ui.newFolder.disabled = state.provider === "all" || !state.providers[state.provider];
    ui.disconnect.hidden = state.provider === "all" || !state.providers[state.provider];
    document.querySelectorAll(".provider-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.provider === state.provider);
    });
    for (const provider of ["google", "onedrive"]) {
      const account = state.providers[provider];
      $("#" + provider + "Account").textContent = account ? (account.email || account.name || "已連結") : "未連結";
      $("#" + provider + "Status").classList.toggle("connected", Boolean(account));
      renderStorageInfo(provider);
    }
    const online = navigator.onLine;
    $("#connectionLabel").textContent = online ? "線上" : "離線";
    $("#connectionDot").classList.toggle("online", online);
  }

  function showPanel(title, description) {
    ui.panel.hidden = false;
    ui.panelTitle.textContent = title;
    ui.panelDescription.textContent = description;
  }

  function setLoading(loading) {
    state.loading = loading;
    ui.loading.hidden = !loading;
    ui.rows.hidden = loading;
    if (loading) ui.panel.hidden = true;
  }

  function apiListUrl(provider, folderId, query, pageToken) {
    const params = new URLSearchParams({ provider, action: "list", folderId });
    if (query) params.set("q", query);
    if (pageToken) params.set("pageToken", pageToken);
    return "/api/cloud?" + params.toString();
  }

  async function requestProviderList(provider, folderId, query, pageToken = "") {
    const data = await callApi(apiListUrl(provider, folderId, query, pageToken));
    return {
      items: data.items.map((item) => ({ ...item, provider })),
      nextPageToken: data.nextPageToken
    };
  }

  async function loadFiles(options = {}) {
    const loadId = ++state.loadId;
    const view = {
      provider: state.provider,
      folderId: state.folderId,
      search: state.search
    };
    const firstPage = !options.more;
    if (firstPage) {
      state.items = [];
      state.nextPageToken = null;
      ui.rows.replaceChildren();
      ui.loadMore.hidden = true;
    }
    if (state.provider !== "all" && !state.providers[state.provider]) {
      state.items = [];
      ui.rows.replaceChildren();
      setLoading(false);
      ui.summary.textContent = "連結帳戶即可開始";
      ui.summary.hidden = true;
      ui.resultCount.textContent = "—";
      showPanel("尚未連結 " + providerLabel(state.provider), "使用右上方按鈕連結帳戶，並授權檔案存取。");
      return;
    }
    if (state.provider === "all" && connectedProviders().length === 0) {
      state.items = [];
      ui.rows.replaceChildren();
      setLoading(false);
      ui.summary.textContent = "連結帳戶即可開始";
      ui.summary.hidden = true;
      ui.resultCount.textContent = "—";
      showPanel("先連結一個雲端帳戶", "登入後即可在同一個介面瀏覽你的檔案。");
      return;
    }

    if (firstPage) setLoading(true);
    setNotice("");
    try {
      const providers = view.provider === "all" ? connectedProviders() : [view.provider];
      const requestedProviders = options.more
        ? providers.filter((provider) => state.nextPageToken && state.nextPageToken[provider])
        : providers;
      const results = await Promise.all(requestedProviders.map(async (provider) => {
        try {
          return {
            provider,
            page: await requestProviderList(
              provider,
              view.folderId,
              view.search,
              options.more ? state.nextPageToken[provider] : ""
            )
          };
        } catch (error) {
          error.provider = provider;
          return { provider, error };
        }
      }));
      if (loadId !== state.loadId) return;
      const failed = results.filter((result) => result.error);
      const expiredProviders = failed.filter((result) => result.error.statusCode === 401).map((result) => result.provider);
      if (expiredProviders.length) {
        expiredProviders.forEach((provider) => {
          delete state.providers[provider];
          for (const [key, selected] of state.selected) {
            if (selected.provider === provider) state.selected.delete(key);
          }
        });
        updateHeader();
        updateSelection();
        try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(state.providers)); } catch (storageError) {
          console.warn("Could not update cached cloud account labels:", storageError);
        }
      }
      const successful = results.filter((result) => result.page);
      if (!successful.length && failed.length) throw failed[0].error;
      const pages = successful.map((result) => result.page);
      const incoming = pages.flatMap((page) => page.items);
      const nextTokens = options.more ? { ...state.nextPageToken } : {};
      successful.forEach((result) => { nextTokens[result.provider] = result.page.nextPageToken; });
      state.nextPageToken = nextTokens;
      state.items = options.more ? state.items.concat(incoming) : incoming;
      state.items.sort(compareItems);
      try {
        await saveSnapshot(view.provider, view.folderId, view.search, state.items);
      } catch (error) {
        console.error("Could not save an offline file snapshot:", error);
        setNotice("檔案已載入，但無法儲存離線快取：" + error.message, "error");
      }
      if (loadId !== state.loadId) return;
      renderItems();
      const totalPagesAvailable = Object.values(state.nextPageToken).some(Boolean);
      ui.loadMore.hidden = !totalPagesAvailable;
      ui.summary.textContent = (state.search ? "搜尋結果" : "目前資料夾") + " · " + state.items.length + " 項";
      ui.summary.hidden = false;
      ui.resultCount.textContent = state.items.length + " 個項目";
      if (!state.items.length) showPanel(state.search ? "找不到符合的檔案" : "這裡目前是空的", state.search ? "試試其他關鍵字。" : "你可以上傳檔案或建立資料夾。");
      else ui.panel.hidden = true;
      if (failed.length) {
        setNotice("部分雲端暫時無法載入：" + failed.map((result) => providerLabel(result.provider) + "（" + result.error.message + "）").join("；"), "error");
      }
      if (!navigator.onLine) setNotice("離線檢視：顯示上次成功載入的檔案清單。", "offline");
    } catch (error) {
      if (loadId !== state.loadId) return;
      if (options.more) {
        setNotice("無法載入更多檔案：" + error.message, "error");
        return;
      }
      if (!navigator.onLine || error instanceof TypeError) {
        let cached;
        try {
          cached = await getSnapshot(view.provider, view.folderId, view.search);
        } catch (cacheError) {
          console.error("Could not read the offline file snapshot:", cacheError);
          setNotice("無法讀取離線快取：" + cacheError.message, "error");
        }
        if (loadId !== state.loadId) return;
        if (cached) {
          state.items = cached.items;
          state.nextPageToken = {};
          renderItems();
          ui.summary.textContent = "離線快取 · " + state.items.length + " 項";
          ui.summary.hidden = false;
          ui.resultCount.textContent = state.items.length + " 個項目";
          ui.loadMore.hidden = true;
          setNotice("目前離線，這是 " + new Date(cached.savedAt).toLocaleString() + " 的快取清單。", "offline");
          if (!state.items.length) showPanel("離線快取是空的", "重新連線並開啟此資料夾後，清單才會儲存供離線查看。");
        } else {
          state.items = [];
          ui.rows.replaceChildren();
          ui.loadMore.hidden = true;
          showPanel("無法載入檔案", "此資料夾尚無離線快取；請連線後重試。");
          setNotice("離線時沒有可用的檔案清單。", "offline");
        }
      } else {
        state.items = [];
        ui.rows.replaceChildren();
        if (error.statusCode === 401 && error.provider) {
          delete state.providers[error.provider];
          for (const [key, selected] of state.selected) {
            if (selected.provider === error.provider) state.selected.delete(key);
          }
          updateHeader();
          updateSelection();
          try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(state.providers)); } catch (storageError) {
            console.warn("Could not update cached cloud account labels:", storageError);
          }
        }
        setNotice(error.message, "error");
        showPanel("載入失敗", error.message);
      }
    } finally {
      if (loadId === state.loadId) setLoading(false);
    }
  }

  function formatSize(size) {
    if (!size) return "—";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = size;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
    return value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + units[unit];
  }

  function formatUploadSize(size) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = size;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
    return value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + " " + units[unit];
  }

  function formatDate(value) {
    return value ? new Date(value).toLocaleDateString() : "—";
  }

  function fileCategory(item) {
    if (item.isFolder) return "資料夾";
    const mimeType = (item.mimeType || "").toLowerCase();
    const extensionMatch = item.name.match(/\.([^.]+)$/);
    const extension = extensionMatch ? extensionMatch[1].toLowerCase() : "";
    if (mimeType.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp", "svg", "heic", "bmp", "tiff"].includes(extension)) return "圖片";
    if (mimeType.startsWith("video/") || ["mp4", "mov", "m4v", "avi", "mkv", "webm", "mpeg", "mpg"].includes(extension)) return "影片";
    if (mimeType.startsWith("audio/") || ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus"].includes(extension)) return "音訊";
    if (extension === "zip" || mimeType.includes("zip")) return "ZIP";
    if (extension === "rar" || mimeType.includes("rar")) return "RAR";
    if (extension === "7z" || mimeType.includes("7z")) return "7Z";
    if (/compressed|archive|tar|gzip/.test(mimeType) || ["tar", "gz", "bz2", "xz", "tgz"].includes(extension)) return "壓縮檔";
    if (mimeType === "application/pdf" || extension === "pdf") return "PDF";
    if (/spreadsheet|ms-excel|csv/.test(mimeType) || ["xls", "xlsx", "xlsm", "csv", "ods"].includes(extension)) return "試算表";
    if (/presentation|powerpoint/.test(mimeType) || ["ppt", "pptx", "odp"].includes(extension)) return "簡報";
    if (/^text\/|google-apps\.document|msword|wordprocessing|opendocument\.text|rtf/.test(mimeType) || ["doc", "docx", "txt", "rtf", "odt", "md"].includes(extension)) return "文件";
    return "其他";
  }

  function compareItems(first, second) {
    const categoryOrder = FILE_CATEGORIES.indexOf(fileCategory(first)) - FILE_CATEGORIES.indexOf(fileCategory(second));
    return categoryOrder || first.name.localeCompare(second.name, undefined, { sensitivity: "base" });
  }

  function makeButton(label, action, className = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.action = action;
    if (className) button.className = className;
    return button;
  }

  function renderItems() {
    ui.rows.replaceChildren();
    for (const item of state.items) {
      const category = fileCategory(item);
      const row = document.createElement("tr");
      row.dataset.id = item.id;
      row.dataset.provider = item.provider;
      if (item.isFolder) row.className = "folder-row";
      const key = item.provider + ":" + item.id;
      const checkCell = document.createElement("td");
      checkCell.className = "check-cell";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = state.selected.has(key);
      checkbox.setAttribute("aria-label", "選取 " + item.name);
      checkbox.dataset.select = key;
      checkCell.append(checkbox);

      const nameCell = document.createElement("td");
      nameCell.className = "name-cell";
      const nameWrap = document.createElement("div");
      nameWrap.className = "file-name";
      const nameButton = makeButton(item.name, item.isFolder ? "open" : "preview");
      nameButton.dataset.id = item.id;
      nameButton.dataset.provider = item.provider;
      nameButton.title = item.name;
      nameWrap.append(nameButton);
      nameCell.append(nameWrap);

      const typeCell = document.createElement("td");
      typeCell.className = "type-cell";
      typeCell.dataset.label = "類型";
      const typeTag = document.createElement("span");
      typeTag.className = "type-tag";
      typeTag.dataset.category = category;
      typeTag.textContent = typeTag.dataset.category;
      typeCell.append(typeTag);

      const cloudCell = document.createElement("td");
      cloudCell.className = "cloud-cell";
      cloudCell.dataset.label = "雲端";
      const tag = document.createElement("span");
      tag.className = "provider-tag";
      tag.textContent = providerLabel(item.provider);
      cloudCell.append(tag);

      const dateCell = document.createElement("td");
      dateCell.className = "date-cell";
      dateCell.dataset.label = "修改時間";
      dateCell.textContent = formatDate(item.modifiedTime);
      const sizeCell = document.createElement("td");
      sizeCell.className = "size-cell";
      sizeCell.dataset.label = "大小";
      sizeCell.textContent = item.isFolder ? "—" : formatSize(item.size);

      const actionCell = document.createElement("td");
      actionCell.className = "action-cell";
      const actions = document.createElement("div");
      actions.className = "row-actions";
      if (!item.isFolder) {
        const download = makeButton("下載", "download");
        download.dataset.id = item.id;
        download.dataset.provider = item.provider;
        actions.append(download);
      }
      const rename = makeButton("重新命名", "rename");
      const remove = makeButton("刪除", "delete");
      const share = makeButton("分享", "share");
      rename.dataset.id = item.id;
      remove.dataset.id = item.id;
      share.dataset.id = item.id;
      share.dataset.provider = item.provider;
      actions.append(rename, remove, share);
      actionCell.append(actions);

      const previewCell = document.createElement("td");
      previewCell.className = "preview-cell";
      if ((category === "圖片" || category === "影片") && item.thumbnailUrl) {
        const thumbnail = document.createElement("img");
        thumbnail.src = item.thumbnailUrl;
        thumbnail.alt = "";
        thumbnail.loading = "lazy";
        thumbnail.decoding = "async";
        thumbnail.addEventListener("error", () => previewCell.replaceChildren(), { once: true });
        if (category === "圖片") {
          const previewButton = makeButton("", "preview", "preview-thumbnail");
          previewButton.dataset.id = item.id;
          previewButton.dataset.provider = item.provider;
          previewButton.setAttribute("aria-label", "預覽 " + item.name);
          previewButton.append(thumbnail);
          previewCell.append(previewButton);
        } else {
          const thumbnailFrame = document.createElement("span");
          thumbnailFrame.className = "preview-thumbnail";
          thumbnailFrame.append(thumbnail);
          previewCell.append(thumbnailFrame);
        }
      }

      row.append(checkCell, nameCell, typeCell, cloudCell, dateCell, sizeCell, actionCell, previewCell);
      ui.rows.append(row);
    }
    updateSelection();
    ui.panel.hidden = state.items.length > 0;
  }

  function updateBreadcrumbs() {
    ui.breadcrumbs.replaceChildren();
    ui.back.disabled = state.breadcrumbs.length === 0;
    ui.breadcrumbs.hidden = state.breadcrumbs.length === 0;
    state.breadcrumbs.forEach((folder, index) => {
      if (index > 0) {
        const divider = document.createElement("span");
        divider.textContent = "/";
        divider.setAttribute("aria-hidden", "true");
        ui.breadcrumbs.append(divider);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = folder.name;
      button.dataset.depth = String(index);
      ui.breadcrumbs.append(button);
    });
  }

  function cloudUrl(provider, action, id) {
    return "/api/cloud?" + new URLSearchParams({ provider, action, id }).toString();
  }

  function setDownloadProgress(message, percent) {
    ui.downloadProgress.hidden = false;
    ui.downloadProgressText.textContent = message;
    if (Number.isFinite(percent)) {
      ui.downloadProgressBar.value = Math.max(0, Math.min(99.9, percent));
    } else {
      ui.downloadProgressBar.removeAttribute("value");
    }
  }

  function startIndividualDownloads(entries) {
    if (!navigator.onLine) {
      toast("離線時無法下載雲端檔案。", true);
      return;
    }
    for (const entry of entries) {
      const link = document.createElement("a");
      link.href = cloudUrl(entry.provider, "download", entry.id);
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
    }
    toast(entries.length > 1
      ? "已送出 " + entries.length + " 個下載要求；如瀏覽器詢問，請允許多個下載。"
      : "已開始下載。");
  }

  async function fetchDownloadFile(entry, downloadedBytes, onProgress) {
    const response = await fetch(cloudUrl(entry.provider, "download", entry.id), {
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!response.ok) {
      let message = "下載「" + entry.name + "」失敗（" + response.status + "）。";
      if ((response.headers.get("content-type") || "").includes("application/json")) {
        const payload = await response.json();
        if (payload && typeof payload.error === "string") message = payload.error;
      }
      throw new Error(message);
    }
    if (!response.body) throw new Error("下載「" + entry.name + "」時雲端沒有回傳檔案內容。");

    const reader = response.body.getReader();
    const chunks = [];
    let fileSize = 0;
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      if (downloadedBytes + fileSize + result.value.byteLength > ZIP_MAX_SIZE) {
        await reader.cancel().catch((error) => console.warn("Could not stop an oversized download:", error));
        throw new Error("下載檔案合計超過 1 GB，不能打包 ZIP。");
      }
      chunks.push(result.value);
      fileSize += result.value.byteLength;
      onProgress(fileSize);
    }

    const disposition = response.headers.get("content-disposition") || "";
    const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const name = encodedName ? decodeURIComponent(encodedName[1]) : entry.name;
    const type = response.headers.get("content-type") || "application/octet-stream";
    return new File(chunks, name, { type });
  }

  async function collectFolderDownloadEntries(folder, entries) {
    const rootName = String(folder.name || "資料夾");
    const queue = [{ id: folder.id, provider: folder.provider, path: rootName }];
    const visitedFolders = new Set([folder.provider + ":" + folder.id]);
    let visitedItems = 0;
    entries.push({ isDirectory: true, name: rootName, zipName: rootName + "/" });
    if (entries.length > ZIP_MAX_ENTRIES) {
      throw new Error("資料夾內容超過 65,535 個項目，不能打包 ZIP。");
    }

    while (queue.length) {
      const current = queue.shift();
      let pageToken = "";
      do {
        setDownloadProgress("正在整理資料夾「" + rootName + "」… " + entries.length + " 個項目");
        const page = await requestProviderList(current.provider, current.id, "", pageToken);
        for (const item of page.items) {
          visitedItems += 1;
          if (visitedItems > ZIP_MAX_ENTRIES) {
            throw new Error("資料夾內容超過 65,535 個項目，不能打包 ZIP。");
          }
          const itemName = String(item.name || (item.isFolder ? "未命名資料夾" : "未命名檔案"));
          if (item.isFolder) {
            const key = item.provider + ":" + item.id;
            if (visitedFolders.has(key)) continue;
            visitedFolders.add(key);
            const path = current.path + "/" + itemName;
            entries.push({ isDirectory: true, name: itemName, zipName: path + "/" });
            queue.push({ id: item.id, provider: item.provider, path });
          } else {
            entries.push({ ...item, zipName: current.path + "/" + itemName });
          }
          if (entries.length > ZIP_MAX_ENTRIES) {
            throw new Error("資料夾內容超過 65,535 個項目，不能打包 ZIP。");
          }
        }
        pageToken = page.nextPageToken || "";
      } while (pageToken);
    }
  }

  async function prepareSelectedZipDownload(entries, folders, archiveName) {
    const archiveEntries = entries.map((entry) => ({ ...entry, zipName: entry.name }));
    for (const folder of folders) await collectFolderDownloadEntries(folder, archiveEntries);
    if (!archiveEntries.length) throw new Error("沒有可放入 ZIP 的檔案或資料夾。");

    const fileEntries = archiveEntries.filter((entry) => !entry.isDirectory);
    const expectedSize = fileEntries.reduce((total, entry) => total + (Number(entry.size) || 0), 0);
    if (expectedSize > ZIP_MAX_SIZE) throw new Error("所選檔案合計超過 1 GB，不能打包 ZIP。");
    const files = [];
    const entryNames = [];
    let downloadedBytes = 0;
    let downloadedFiles = 0;
    for (const entry of archiveEntries) {
      if (entry.isDirectory) {
        files.push(new File([], "資料夾"));
        entryNames.push(entry.zipName);
        continue;
      }
      downloadedFiles += 1;
      const progressLabel = "正在下載「" + entry.name + "」（" + downloadedFiles + "/" + fileEntries.length + "）…";
      setDownloadProgress(progressLabel, expectedSize ? downloadedBytes / expectedSize * 100 : undefined);
      const file = await fetchDownloadFile(entry, downloadedBytes, (fileBytes) => {
        const percent = expectedSize ? (downloadedBytes + fileBytes) / expectedSize * 100 : undefined;
        setDownloadProgress(progressLabel, percent);
      });
      downloadedBytes += file.size;
      files.push(file);
      const separatorIndex = entry.zipName.lastIndexOf("/");
      const directory = separatorIndex >= 0 ? entry.zipName.slice(0, separatorIndex + 1) : "";
      entryNames.push(directory + (file.name || entry.name));
    }
    if (downloadedBytes > ZIP_MAX_SIZE) throw new Error("下載檔案合計超過 1 GB，不能打包 ZIP。");

    setDownloadProgress("正在建立 ZIP…", 0);
    const archive = await ZipArchive.create(files, (processed, total) => {
      setDownloadProgress("正在建立 ZIP…", total ? processed / total * 100 : 100);
    }, ZIP_MAX_SIZE, entryNames);
    const objectUrl = URL.createObjectURL(archive);
    state.pendingDownload.objectUrl = objectUrl;
    ui.downloadZipLink.href = objectUrl;
    ui.downloadZipLink.download = archiveName || archiveNameForFiles(files);
    ui.downloadZipLink.hidden = false;
    ui.confirmDownload.hidden = true;
    ui.downloadProgressText.textContent = "ZIP 已準備好，請按「下載 ZIP」。";
    ui.downloadProgressBar.value = 100;
  }

  function openSelectedDownloadOptions() {
    if (!navigator.onLine) {
      toast("離線時無法下載雲端檔案。", true);
      return;
    }
    updateSelection();
    const selected = Array.from(state.selected.values());
    const folders = selected.filter((entry) => entry.isFolder);
    const entries = selected.filter((entry) => !entry.isFolder);
    if (!selected.length) return;
    if (!folders.length && entries.length === 1) {
      startIndividualDownloads(entries);
      return;
    }

    const estimatedSize = entries.reduce((total, entry) => total + (Number(entry.size) || 0), 0);
    const zipDisabled = estimatedSize > ZIP_MAX_SIZE || selected.length > ZIP_MAX_ENTRIES;
    state.pendingDownload = {
      entries,
      folders,
      objectUrl: "",
      zipDisabled,
      archiveName: archiveNameForSelection(entries, folders)
    };
    ui.downloadSummary.textContent = folders.length
      ? "已選取 " + entries.length + " 個檔案及 " + folders.length + " 個資料夾；ZIP 會包含資料夾內的檔案和子資料夾。"
      : "已選取 " + entries.length + " 個檔案。";
    ui.downloadHelp.textContent = zipDisabled
      ? "ZIP 下載限制為 1 GB 及 65,535 個項目；目前已超出限制，仍可個別下載檔案。"
      : folders.length
        ? "資料夾會遞迴打包；來源檔案及 ZIP 成品上限各為 1 GB，最多 65,535 個項目，並會暫存於此裝置。"
        : "ZIP 下載上限為 1 GB，會在此裝置暫存檔案；下載完成後需解壓縮才能使用內含檔案。";
    const preferZip = folders.length > 0 && !zipDisabled;
    ui.downloadIndividual.checked = !preferZip;
    ui.downloadIndividual.disabled = entries.length === 0;
    ui.downloadZip.disabled = zipDisabled;
    ui.downloadZip.checked = preferZip;
    ui.downloadProgress.hidden = true;
    ui.downloadProgressText.textContent = "";
    ui.downloadProgressBar.removeAttribute("value");
    ui.confirmDownload.hidden = false;
    ui.confirmDownload.disabled = false;
    ui.confirmDownload.textContent = preferZip ? "準備 ZIP" : "開始下載";
    ui.cancelDownload.disabled = false;
    ui.downloadZipLink.hidden = true;
    ui.downloadZipLink.removeAttribute("href");
    ui.downloadDialog.showModal();
  }

  async function confirmSelectedDownload() {
    const pending = state.pendingDownload;
    if (!pending || state.downloading) return;
    if (!ui.downloadZip.checked) {
      const entries = pending.entries;
      ui.downloadDialog.close();
      startIndividualDownloads(entries);
      return;
    }

    state.downloading = true;
    updateSelection();
    ui.confirmDownload.disabled = true;
    ui.confirmDownload.textContent = "正在準備 ZIP…";
    ui.cancelDownload.disabled = true;
    ui.downloadIndividual.disabled = true;
    ui.downloadZip.disabled = true;
    try {
      await prepareSelectedZipDownload(pending.entries, pending.folders, pending.archiveName);
    } catch (error) {
      setDownloadProgress("ZIP 準備失敗：" + error.message);
      toast(error.message, true);
      ui.confirmDownload.hidden = false;
      ui.confirmDownload.disabled = false;
      ui.confirmDownload.textContent = "重試 ZIP";
      ui.cancelDownload.disabled = false;
      ui.downloadIndividual.disabled = pending.entries.length === 0;
      ui.downloadZip.disabled = pending.zipDisabled;
    } finally {
      state.downloading = false;
      ui.cancelDownload.disabled = false;
      updateSelection();
    }
  }

  function resetDownloadOptions() {
    const pending = state.pendingDownload;
    if (pending && pending.objectUrl) {
      window.setTimeout(() => URL.revokeObjectURL(pending.objectUrl), 60_000);
    }
    state.pendingDownload = null;
    state.downloading = false;
    ui.downloadZipLink.hidden = true;
    ui.downloadZipLink.removeAttribute("href");
    ui.downloadZipLink.removeAttribute("download");
    ui.downloadProgress.hidden = true;
    ui.downloadProgressText.textContent = "";
    ui.downloadProgressBar.removeAttribute("value");
    ui.confirmDownload.hidden = false;
    ui.confirmDownload.disabled = false;
    ui.confirmDownload.textContent = "開始下載";
    ui.cancelDownload.disabled = false;
    ui.downloadIndividual.disabled = false;
    ui.downloadZip.disabled = false;
    updateSelection();
  }

  function selectedItemFromCheckbox(checkbox) {
    const key = checkbox.dataset.select || "";
    const [provider, ...idParts] = key.split(":");
    const id = idParts.join(":");
    const item = state.items.find((entry) => entry.provider === provider && entry.id === id);
    if (item) {
      return {
        id: item.id,
        provider: item.provider,
        name: item.name,
        isFolder: item.isFolder,
        size: Number(item.size) || 0
      };
    }

    const row = checkbox.closest("tr");
    if (!row) return null;
    const nameButton = row.querySelector(".file-name button");
    return {
      id: row.dataset.id || id,
      provider: row.dataset.provider || provider,
      name: nameButton ? nameButton.textContent : "",
      isFolder: row.classList.contains("folder-row"),
      size: 0
    };
  }

  function updateSelection() {
    ui.rows.querySelectorAll("[data-select]:checked").forEach((checkbox) => {
      const item = selectedItemFromCheckbox(checkbox);
      if (item) state.selected.set(checkbox.dataset.select, item);
    });
    ui.selectionCount.textContent = String(state.selected.size);
    const allLoadedSelected = state.items.length > 0 && state.items.every((item) => state.selected.has(item.provider + ":" + item.id));
    ui.selectAll.disabled = state.items.length === 0 || allLoadedSelected;
    ui.clearSelection.disabled = state.selected.size === 0;
    ui.downloadSelected.disabled = state.downloading || state.selected.size === 0;
    const providers = new Set(Array.from(state.selected.values()).map((item) => item.provider));
    const movable = providers.size === 1 && state.provider !== "all" && providers.has(state.provider);
    ui.move.disabled = !movable || state.selected.size === 0 || !state.providers[state.provider];
  }

  function selectAllLoaded() {
    for (const item of state.items) state.selected.set(item.provider + ":" + item.id, {
      id: item.id,
      provider: item.provider,
      name: item.name,
      isFolder: item.isFolder,
      size: Number(item.size) || 0
    });
    ui.rows.querySelectorAll("[data-select]").forEach((checkbox) => { checkbox.checked = true; });
    updateSelection();
  }

  function clearSelection() {
    state.selected.clear();
    ui.rows.querySelectorAll("[data-select]").forEach((checkbox) => { checkbox.checked = false; });
    updateSelection();
  }

  async function mutate(action, payload, provider = state.provider) {
    const data = await callApi("/api/cloud?provider=" + encodeURIComponent(provider) + "&action=" + encodeURIComponent(action), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return data;
  }

  function navigateTo(item) {
    const resetPath = state.provider === "all" || Boolean(state.search);
    state.provider = item.provider;
    if (resetPath) state.breadcrumbs = [];
    state.breadcrumbs.push({ id: item.id, name: item.name });
    state.folderId = item.id;
    state.folderName = item.name;
    state.nextPageToken = null;
    state.search = "";
    ui.search.value = "";
    updateHeader();
    updateBreadcrumbs();
    loadFiles();
  }

  function navigateBreadcrumb(depth) {
    if (depth < 0) {
      state.breadcrumbs = [];
      state.folderId = "root";
      state.folderName = "";
      state.search = "";
      ui.search.value = "";
      if (state.provider === "all") state.selected.clear();
    } else {
      state.breadcrumbs = state.breadcrumbs.slice(0, depth + 1);
      const current = state.breadcrumbs[state.breadcrumbs.length - 1];
      state.folderId = current.id;
      state.folderName = current.name;
    }
    state.nextPageToken = null;
    updateBreadcrumbs();
    loadFiles();
  }

  async function handleItemAction(action, button) {
    const id = button.dataset.id;
    const provider = button.dataset.provider || button.closest("tr").querySelector("[data-select]").dataset.select.split(":")[0];
    const item = state.items.find((entry) => entry.id === id && entry.provider === provider);
    if (action === "open" && item) return navigateTo(item);
    if (action === "preview" && item) return preview(item);
    if (action === "download" && item && !item.isFolder) {
      if (state.selected.has(provider + ":" + id)) {
        openSelectedDownloadOptions();
      } else {
        startIndividualDownloads([{
          id: item.id,
          provider,
          name: item.name,
          size: Number(item.size) || 0
        }]);
      }
      return;
    }
    if (action === "share" && item) {
      if (!window.confirm("建立唯讀公開分享連結？任何持有連結的人都可以檢視「" + item.name + "」。")) return;
      try {
        const result = await mutate("share-link", { id }, provider);
        if (typeof result.url !== "string" || !result.url) throw new Error("雲端服務沒有回傳分享連結。");
        ui.shareLink.value = result.url;
        ui.shareDialog.showModal();
      } catch (error) { toast(error.message, true); }
      return;
    }
    if (action === "rename" && item) {
      const name = window.prompt("輸入新的檔案名稱：", item.name);
      if (!name || name === item.name) return;
      try {
        await mutate("rename", { id, name }, provider);
        toast("已重新命名。");
        await loadFiles();
      } catch (error) { toast(error.message, true); }
      return;
    }
    if (action === "delete" && item) {
      const key = provider + ":" + id;
      const entries = state.selected.has(key) && state.selected.size > 1
        ? Array.from(state.selected.values())
        : [{ id, provider, name: item.name }];
      const confirmation = entries.length > 1
        ? "確定要刪除已選取的 " + entries.length + " 個項目？"
        : "確定要從 " + providerLabel(provider) + " 刪除「" + item.name + "」？";
      if (!window.confirm(confirmation)) return;

      const failures = [];
      let deleted = 0;
      for (const entry of entries) {
        const selectedItem = state.items.find((candidate) => candidate.id === entry.id && candidate.provider === entry.provider);
        try {
          await mutate("delete", { id: entry.id }, entry.provider);
          state.selected.delete(entry.provider + ":" + entry.id);
          deleted += 1;
        } catch (error) {
          failures.push({ name: selectedItem ? selectedItem.name : entry.name || entry.id, error });
        }
      }
      updateSelection();
      await loadFiles();
      await refreshStorageInfo();
      if (failures.length) {
        const failureDetails = failures.map((failure) => "「" + failure.name + "」：" + failure.error.message).join("；");
        const prefix = deleted ? "已刪除 " + deleted + " 個項目；" : "刪除失敗；";
        toast(prefix + failureDetails, true);
      } else {
        toast(deleted > 1 ? deleted + " 個項目已刪除。" : "檔案已刪除。");
      }
    }
  }

  function preview(item) {
    const url = cloudUrl(item.provider, "preview", item.id);
    ui.previewName.textContent = item.name;
    ui.previewDownload.href = cloudUrl(item.provider, "download", item.id);
    ui.previewImage.hidden = fileCategory(item) !== "圖片";
    ui.previewStage.hidden = ui.previewImage.hidden;
    ui.previewImage.alt = item.name;
    ui.previewImage.src = ui.previewImage.hidden ? "" : url;
    ui.previewMessage.textContent = ui.previewImage.hidden ? "此檔案類型不支援直接預覽，請下載檔案。" : "";
    ui.previewZoomControls.hidden = ui.previewImage.hidden;
    resetPreviewZoom();
    ui.preview.showModal();
  }

  function applyPreviewZoom() {
    previewZoom.scale = Math.max(MIN_PREVIEW_SCALE, Math.min(MAX_PREVIEW_SCALE, previewZoom.scale));
    if (previewZoom.scale === MIN_PREVIEW_SCALE) {
      previewZoom.x = 0;
      previewZoom.y = 0;
    }
    const stageWidth = ui.previewStage.clientWidth;
    const stageHeight = ui.previewStage.clientHeight;
    const imageWidth = ui.previewImage.offsetWidth * previewZoom.scale;
    const imageHeight = ui.previewImage.offsetHeight * previewZoom.scale;
    const maxX = Math.max(0, (imageWidth - stageWidth) / 2);
    const maxY = Math.max(0, (imageHeight - stageHeight) / 2);
    previewZoom.x = Math.max(-maxX, Math.min(maxX, previewZoom.x));
    previewZoom.y = Math.max(-maxY, Math.min(maxY, previewZoom.y));
    ui.previewImage.style.transform =
      "translate(" + previewZoom.x + "px, " + previewZoom.y + "px) scale(" + previewZoom.scale + ")";
    ui.zoomOut.disabled = previewZoom.scale <= MIN_PREVIEW_SCALE;
    ui.zoomIn.disabled = previewZoom.scale >= MAX_PREVIEW_SCALE;
    ui.zoomReset.disabled = previewZoom.scale === MIN_PREVIEW_SCALE;
    ui.zoomReset.textContent = Math.round(previewZoom.scale * 100) + "%";
  }

  function resetPreviewZoom() {
    previewZoom.scale = MIN_PREVIEW_SCALE;
    previewZoom.x = 0;
    previewZoom.y = 0;
    previewZoom.pointers.clear();
    previewZoom.pinch = null;
    previewZoom.drag = null;
    if (ui.previewImage) applyPreviewZoom();
  }

  function pointerCenter(first, second) {
    return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
  }

  function pointerDistance(first, second) {
    return Math.hypot(first.x - second.x, first.y - second.y);
  }

  function imagePointAt(center, scale, translateX, translateY) {
    const rect = ui.previewStage.getBoundingClientRect();
    return {
      x: (center.x - rect.left - rect.width / 2 - translateX) / scale,
      y: (center.y - rect.top - rect.height / 2 - translateY) / scale
    };
  }

  function onPreviewPointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    ui.previewStage.setPointerCapture(event.pointerId);
    previewZoom.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (previewZoom.pointers.size === 1) {
      previewZoom.drag = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        translateX: previewZoom.x,
        translateY: previewZoom.y
      };
    } else if (previewZoom.pointers.size === 2) {
      const points = Array.from(previewZoom.pointers.values());
      const center = pointerCenter(points[0], points[1]);
      previewZoom.pinch = {
        distance: pointerDistance(points[0], points[1]),
        scale: previewZoom.scale,
        center,
        imagePoint: imagePointAt(center, previewZoom.scale, previewZoom.x, previewZoom.y)
      };
      previewZoom.drag = null;
    }
    event.preventDefault();
  }

  function onPreviewPointerMove(event) {
    if (!previewZoom.pointers.has(event.pointerId)) return;
    previewZoom.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (previewZoom.pointers.size >= 2 && previewZoom.pinch) {
      const points = Array.from(previewZoom.pointers.values());
      const center = pointerCenter(points[0], points[1]);
      const distance = pointerDistance(points[0], points[1]);
      previewZoom.scale = previewZoom.pinch.scale * distance / Math.max(1, previewZoom.pinch.distance);
      const rect = ui.previewStage.getBoundingClientRect();
      previewZoom.x = center.x - rect.left - rect.width / 2 - previewZoom.pinch.imagePoint.x * previewZoom.scale;
      previewZoom.y = center.y - rect.top - rect.height / 2 - previewZoom.pinch.imagePoint.y * previewZoom.scale;
      applyPreviewZoom();
    } else if (previewZoom.pointers.size === 1 && previewZoom.drag && previewZoom.scale > MIN_PREVIEW_SCALE) {
      previewZoom.x = previewZoom.drag.translateX + event.clientX - previewZoom.drag.x;
      previewZoom.y = previewZoom.drag.translateY + event.clientY - previewZoom.drag.y;
      applyPreviewZoom();
    }
    event.preventDefault();
  }

  function onPreviewPointerUp(event) {
    previewZoom.pointers.delete(event.pointerId);
    previewZoom.pinch = null;
    if (previewZoom.pointers.size === 1) {
      const [pointerId, point] = previewZoom.pointers.entries().next().value;
      previewZoom.drag = {
        pointerId,
        x: point.x,
        y: point.y,
        translateX: previewZoom.x,
        translateY: previewZoom.y
      };
    } else {
      previewZoom.drag = null;
    }
  }

  function zoomPreviewBy(factor) {
    const center = {
      x: ui.previewStage.getBoundingClientRect().left + ui.previewStage.clientWidth / 2,
      y: ui.previewStage.getBoundingClientRect().top + ui.previewStage.clientHeight / 2
    };
    const point = imagePointAt(center, previewZoom.scale, previewZoom.x, previewZoom.y);
    previewZoom.scale = Math.max(MIN_PREVIEW_SCALE, Math.min(MAX_PREVIEW_SCALE, previewZoom.scale * factor));
    const rect = ui.previewStage.getBoundingClientRect();
    previewZoom.x = center.x - rect.left - rect.width / 2 - point.x * previewZoom.scale;
    previewZoom.y = center.y - rect.top - rect.height / 2 - point.y * previewZoom.scale;
    applyPreviewZoom();
  }

  async function createFolder() {
    const name = window.prompt("新資料夾名稱：");
    if (!name || !name.trim()) return;
    try {
      await mutate("create-folder", { name: name.trim(), parentId: state.folderId });
      toast("資料夾已建立。");
      await loadFiles();
    } catch (error) { toast(error.message, true); }
  }

  async function moveSelected() {
    const entries = Array.from(state.selected.values());
    if (!entries.length || state.provider === "all") return;
    const provider = entries[0].provider;
    if (entries.some((entry) => entry.provider !== provider)) {
      toast("一次只能移動同一個雲端的檔案。", true);
      return;
    }
    if (entries.some((entry) => entry.id === state.folderId)) {
      toast("不能將資料夾移入自身。", true);
      return;
    }
    if (!window.confirm("將 " + entries.length + " 個項目移至「" + (state.folderName || "我的檔案") + "」？")) return;
    try {
      for (const entry of entries) await mutate("move", { id: entry.id, parentId: state.folderId }, provider);
      state.selected.clear();
      toast("項目已移動。");
      await loadFiles();
    } catch (error) { toast(error.message, true); }
  }

  function isImageFile(file) {
    return file.type.startsWith("image/") || /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)$/i.test(file.name);
  }

  function isVideoFile(file) {
    return file.type.startsWith("video/") || /\.(?:avi|m4v|mkv|mov|mp4|mpeg|mpg|webm|wmv)$/i.test(file.name);
  }

  function supportsMp4Conversion() {
    try {
      return typeof MediaRecorder !== "undefined" &&
        typeof HTMLMediaElement !== "undefined" &&
        typeof HTMLMediaElement.prototype.captureStream === "function" &&
        typeof MediaRecorder.isTypeSupported === "function" &&
        MediaRecorder.isTypeSupported("video/mp4");
    } catch (error) {
      return false;
    }
  }

  function makeFileName(file, extension) {
    const baseName = file.name.replace(/\.[^.]+$/, "") || file.name;
    return baseName + "." + extension;
  }

  function archiveNameForFiles(files) {
    return makeFileName(files[0], "zip").replace(/\.zip$/i, "") + "-等" + files.length + "個檔案.zip";
  }

  function archiveNameForSelection(entries, folders) {
    if (!folders.length) return archiveNameForFiles(entries);
    const total = entries.length + folders.length;
    const base = String(folders[0].name || "資料夾")
      .replace(/\.zip$/i, "")
      .replace(/[\\/:*?"<>|]/g, "_")
      .trim() || "資料夾";
    return base + (total > 1 ? "-等" + total + "個項目" : "") + ".zip";
  }

  function appendUploadLimit(text, className = "") {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    if (className) paragraph.className = className;
    ui.uploadLimits.append(paragraph);
  }

  function updateUploadFolderOption() {
    const offline = !navigator.onLine;
    ui.createUploadFolder.disabled = offline;
    ui.uploadFolderFields.hidden = !ui.createUploadFolder.checked;
    ui.uploadFolderHelp.hidden = !offline && !ui.createUploadFolder.checked;
    ui.uploadFolderHelp.textContent = offline
      ? "離線時無法建立雲端資料夾；請連線後再選擇此選項。"
      : ui.createUploadFolder.checked
        ? "資料夾會建立在目前位置；所有單檔或 ZIP 上傳內容都會放入其中。"
        : "";
  }

  function openUploadOptions(files, provider, parentId) {
    const maxFileSize = provider === "google" ? GOOGLE_MAX_FILE_SIZE : ONEDRIVE_MAX_FILE_SIZE;
    const acceptedFiles = files.filter((file) => file.size <= maxFileSize);
    const rejectedFiles = files.filter((file) => file.size > maxFileSize);
    const totalSize = files.reduce((total, file) => total + file.size, 0);
    const providerLimit = provider === "google" ? "5 TB" : "250 GB";

    state.pendingUpload = { files: acceptedFiles, provider, parentId };
    ui.uploadFilesSummary.textContent =
      "已選取 " + files.length + " 個檔案（" + formatUploadSize(totalSize) + "）；合規檔案會逐檔上傳，多檔可選擇打包 ZIP。";
    ui.uploadLimits.replaceChildren();
    appendUploadLimit(providerLabel(provider) + " 單一檔案上限：" + providerLimit + "。實際可用容量及組織政策仍以雲端帳戶為準。");
    if (provider === "google") {
      appendUploadLimit("Google Drive 每位使用者每 24 小時有 750 GB 上傳／複製配額；超出配額的單一檔案可能仍會完成，後續檔案則要等配額重設。");
      appendUploadLimit("未完成的 Google 上傳不會建立 Drive 檔案；臨時 session 最遲一週到期。");
    } else {
      appendUploadLimit("OneDrive 未完成的上傳 session 會在失敗時嘗試立即取消；意外關閉頁面時由雲端在 session 到期後清理。");
    }
    appendUploadLimit("上傳進度期間請保持此頁開啟並維持網絡連線；離線佇列另受裝置本機儲存空間限制。");
    if (rejectedFiles.length) {
      appendUploadLimit(rejectedFiles.length + " 個檔案超過 " + providerLimit + " 單檔上限，不會上傳：", "upload-limit-error");
      rejectedFiles.slice(0, 4).forEach((file) => appendUploadLimit(file.name + "（" + formatUploadSize(file.size) + "）", "upload-limit-error"));
      if (rejectedFiles.length > 4) {
        appendUploadLimit("另有 " + (rejectedFiles.length - 4) + " 個超限檔案。", "upload-limit-error");
      }
    }

    const imagesSelected = files.some(isImageFile);
    const imageOption = ui.compressImages.closest("label");
    imageOption.hidden = !imagesSelected;
    ui.compressImages.checked = false;
    ui.compressImages.disabled = typeof createImageBitmap !== "function";
    if (imagesSelected && ui.compressImages.disabled) {
      appendUploadLimit("此瀏覽器不支援圖片轉 JPEG；原始圖片仍可直接上傳。");
    }

    const acceptedTotalSize = acceptedFiles.reduce((total, file) => total + file.size, 0);
    const zipCountExceeded = acceptedFiles.length > 0xffff;
    ui.zipFilesRow.hidden = acceptedFiles.length < 2;
    ui.zipFilesHelp.hidden = acceptedFiles.length < 2;
    ui.zipFiles.checked = false;
    ui.zipFiles.disabled = acceptedFiles.length < 2 || zipCountExceeded || acceptedTotalSize > ZIP_MAX_SIZE;
    ui.zipFilesHelp.textContent = !ui.zipFilesRow.hidden
      ? zipCountExceeded
        ? "ZIP 最多包含 65,535 個檔案；仍可逐檔上傳。"
        : acceptedTotalSize > ZIP_MAX_SIZE
          ? "來源檔案合計的打包上限為 1 GB；目前所選檔案已超出，仍可逐檔上傳。"
          : "最多 1 GB；若同時選擇 JPEG 轉換，會先轉換圖片再打包。" +
            (ZipArchive.supportsDeflate()
              ? "此瀏覽器會使用 ZIP DEFLATE 壓縮。"
              : "此瀏覽器不支援 ZIP 內部壓縮，仍會建立可正常開啟但不縮小內容的 ZIP。")
      : "";
    if (acceptedFiles.length > 1 && (acceptedTotalSize > ZIP_MAX_SIZE || zipCountExceeded)) {
      appendUploadLimit(
        zipCountExceeded ? "檔案數量超過 ZIP 上限，不能打包；仍可逐檔上傳。" : "所選檔案合計超過 1 GB，不能打包成 ZIP；仍可逐檔上傳。",
        "upload-limit-error"
      );
    }

    ui.createUploadFolder.checked = false;
    ui.uploadFolderName.value = "";
    updateUploadFolderOption();

    const videosSelected = files.some(isVideoFile);
    const mp4Supported = videosSelected && supportsMp4Conversion();
    ui.convertVideosRow.hidden = !videosSelected;
    ui.convertVideos.checked = false;
    ui.convertVideos.disabled = !mp4Supported;
    ui.videoConversionHelp.textContent = !videosSelected
      ? ""
      : mp4Supported
        ? "僅支援檔案不超過 100 MB、長度不超過 10 分鐘的影片；超出限制或已是 MP4 的影片會保留原檔。轉碼會即時播放影片並佔用裝置資源。"
        : "此瀏覽器不支援 MP4 錄製；原影片仍可直接上傳。";
    ui.startUpload.disabled = acceptedFiles.length === 0;
    ui.uploadOptions.showModal();
  }

  async function convertImageToJpeg(file) {
    if (typeof createImageBitmap !== "function") {
      throw new Error("此瀏覽器不支援圖片轉換。");
    }
    let bitmap;
    let canvas;
    try {
      bitmap = await createImageBitmap(file);
      if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
        throw new Error("圖片像素超過瀏覽器安全轉換上限（4,000 萬像素）。");
      }
      canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("無法建立圖片轉換畫布。");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0);
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error("瀏覽器無法將此圖片轉為 JPEG。"));
        }, "image/jpeg", JPEG_QUALITY);
      });
      return new File([blob], makeFileName(file, "jpg"), {
        type: "image/jpeg",
        lastModified: file.lastModified
      });
    } catch (error) {
      if (error instanceof Error && /像素超過|無法建立圖片|無法將此圖片/.test(error.message)) throw error;
      throw new Error("無法解碼「" + file.name + "」並轉為 JPEG：" + error.message);
    } finally {
      if (bitmap) bitmap.close();
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }

  async function convertVideoToMp4(file, onProgress) {
    if (!supportsMp4Conversion()) throw new Error("此瀏覽器不支援 MP4 影片轉碼。");
    if (file.size > MAX_VIDEO_CONVERT_SIZE) {
      throw new Error("影片大於 100 MB，為避免佔用過多記憶體，不能在瀏覽器內轉碼。");
    }
    const video = document.createElement("video");
    const objectUrl = URL.createObjectURL(file);
    video.preload = "auto";
    video.playsInline = true;
    video.muted = true;
    video.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;bottom:0;opacity:0;pointer-events:none";
    document.body.append(video);
    let stream;
    let recorder;
    let progressTimer;
    try {
      await new Promise((resolve, reject) => {
        video.addEventListener("loadedmetadata", resolve, { once: true });
        video.addEventListener("error", () => reject(new Error("瀏覽器無法解碼此影片。")), { once: true });
        video.src = objectUrl;
      });
      if (!Number.isFinite(video.duration) || video.duration > MAX_VIDEO_CONVERT_DURATION) {
        throw new Error("影片長度超過 10 分鐘，會保留原檔上傳。");
      }
      stream = video.captureStream();
      if (!stream.getVideoTracks().length) throw new Error("無法讀取影片影像串流。");
      recorder = new MediaRecorder(stream, {
        mimeType: "video/mp4",
        videoBitsPerSecond: 2_500_000,
        audioBitsPerSecond: 128_000
      });
      const chunks = [];
      const recording = new Promise((resolve, reject) => {
        recorder.addEventListener("dataavailable", (event) => {
          if (event.data.size) chunks.push(event.data);
        });
        recorder.addEventListener("error", (event) => {
          reject(event.error || new Error("MP4 影片轉碼失敗。"));
        }, { once: true });
        recorder.addEventListener("stop", () => {
          resolve(new Blob(chunks, { type: "video/mp4" }));
        }, { once: true });
      });
      recording.catch(() => {});
      progressTimer = window.setInterval(() => {
        const progress = video.duration ? video.currentTime / video.duration * 100 : 0;
        onProgress(progress);
      }, 250);
      recorder.start(1000);
      await video.play();
      await Promise.race([
        new Promise((resolve, reject) => {
          video.addEventListener("ended", resolve, { once: true });
          video.addEventListener("error", () => reject(new Error("影片播放中斷。")), { once: true });
        }),
        recording
      ]);
      if (recorder.state !== "inactive") recorder.stop();
      const blob = await recording;
      if (!blob.size) throw new Error("MP4 轉碼沒有產生有效檔案。");
      return new File([blob], makeFileName(file, "mp4"), {
        type: "video/mp4",
        lastModified: file.lastModified
      });
    } finally {
      if (progressTimer) window.clearInterval(progressTimer);
      if (recorder && recorder.state !== "inactive") recorder.stop();
      if (stream) stream.getTracks().forEach((track) => track.stop());
      video.pause();
      video.remove();
      URL.revokeObjectURL(objectUrl);
    }
  }

  function sendUploadChunk(uploadUrl, file, start, end, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", uploadUrl);
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.setRequestHeader("Content-Range", "bytes " + start + "-" + (end - 1) + "/" + file.size);
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable) onProgress(start + event.loaded);
      });
      xhr.addEventListener("load", () => {
        resolve({
          status: xhr.status,
          range: xhr.getResponseHeader("Range"),
          detail: (xhr.responseText || "").slice(0, 180)
        });
      });
      xhr.addEventListener("error", () => reject(new Error("瀏覽器未能取得「" + file.name + "」的雲端上傳回覆。")));
      xhr.addEventListener("abort", () => reject(new Error("「" + file.name + "」的上傳請求已中止。")));
      xhr.send(file.slice(start, end));
    });
  }

  function queryGoogleUploadStatus(uploadUrl, fileSize) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", uploadUrl);
      xhr.setRequestHeader("Content-Range", "bytes */" + fileSize);
      xhr.addEventListener("load", () => {
        resolve({
          status: xhr.status,
          range: xhr.getResponseHeader("Range"),
          detail: (xhr.responseText || "").slice(0, 180)
        });
      });
      xhr.addEventListener("error", () => reject(new Error("瀏覽器未能取得 Google Drive 上傳狀態回覆。")));
      xhr.addEventListener("abort", () => reject(new Error("查詢 Google Drive 上傳狀態已中止。")));
      xhr.send();
    });
  }

  function googleUploadNextOffset(range, fileSize) {
    if (!range) return 0;
    const match = /^(?:bytes\s*=?\s*)?(\d+)-(\d+)$/i.exec(range.trim());
    if (!match) throw new Error("Google Drive 回傳無效的上傳位元組範圍。");
    const firstByte = Number(match[1]);
    const lastByte = Number(match[2]);
    if (firstByte !== 0 || !Number.isSafeInteger(lastByte) || lastByte < 0 || lastByte >= fileSize) {
      throw new Error("Google Drive 回傳超出檔案範圍的上傳位置。");
    }
    return lastByte + 1;
  }

  function uploadResponseError(file, response) {
    return new Error("上傳「" + file.name + "」失敗（" + response.status + "）" +
      (response.detail ? "：" + response.detail : "。"));
  }

  async function googleUploadPosition(uploadUrl, file) {
    const response = await queryGoogleUploadStatus(uploadUrl, file.size);
    if (response.status === 200 || response.status === 201) {
      return { complete: true, nextOffset: file.size };
    }
    if (response.status !== 308) {
      throw new Error("查詢 Google Drive 上傳狀態失敗（" + response.status + "）" +
        (response.detail ? "：" + response.detail : "。"));
    }
    return {
      complete: false,
      nextOffset: googleUploadNextOffset(response.range, file.size)
    };
  }

  async function cancelUploadSession(provider, uploadUrl) {
    if (provider !== "onedrive") return;
    const response = await fetch(uploadUrl, { method: "DELETE" });
    if (!response.ok && response.status !== 404 && response.status !== 410) {
      throw new Error("雲端回應 " + response.status + "。");
    }
  }

  async function uploadFile(file, provider, parentId, fileIndex = 1, fileCount = 1) {
    if (!file.size) {
      setUploadActivity("正在建立空檔案「" + file.name + "」（" + fileIndex + "/" + fileCount + "）…");
      await mutate("upload-empty", { name: file.name, mimeType: file.type || "application/octet-stream", parentId }, provider);
      return;
    }
    const { uploadUrl, chunkSize = CHUNK_SIZE } = await mutate("upload-session", {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      parentId
    }, provider);
    try {
      if (provider === "google") {
        let start = 0;
        let stalledAttempts = 0;
        let complete = false;
        while (!complete && start < file.size) {
          const end = Math.min(start + chunkSize, file.size);
          let response;
          try {
            response = await sendUploadChunk(uploadUrl, file, start, end, (bytesSent) => {
              const percent = bytesSent / file.size * 100;
              const progressText = formatUploadSize(Math.min(bytesSent, file.size)) + " / " + formatUploadSize(file.size) + " · " + Math.floor(percent) + "%";
              setUploadActivity("正在上傳「" + file.name + "」（" + fileIndex + "/" + fileCount + "）", Math.min(99.9, percent), progressText);
            });
          } catch (error) {
            let position;
            try {
              position = await googleUploadPosition(uploadUrl, file);
            } catch (statusError) {
              throw new Error(error.message + "；無法確認 Google Drive 上傳狀態：" + statusError.message);
            }
            if (position.complete) {
              complete = true;
              break;
            }
            if (position.nextOffset <= start) {
              stalledAttempts += 1;
              if (stalledAttempts >= 3) {
                throw new Error(error.message + "；Google Drive 連續 3 次確認沒有收到新資料。");
              }
            } else {
              stalledAttempts = 0;
            }
            start = position.nextOffset;
            continue;
          }

          if (response.status === 200 || response.status === 201) {
            complete = true;
            break;
          }
          let nextOffset;
          if (response.status === 308) {
            nextOffset = googleUploadNextOffset(response.range, file.size);
          } else {
            let position;
            try {
              position = await googleUploadPosition(uploadUrl, file);
            } catch (statusError) {
              throw new Error(uploadResponseError(file, response).message +
                "；無法確認 Google Drive 上傳狀態：" + statusError.message);
            }
            if (position.complete) {
              complete = true;
              break;
            }
            if (response.status < 500 && (response.status < 200 || response.status >= 300)) {
              throw uploadResponseError(file, response);
            }
            nextOffset = position.nextOffset;
          }
          if (nextOffset <= start) {
            stalledAttempts += 1;
            if (stalledAttempts >= 3) {
              throw new Error("Google Drive 連續 3 次確認沒有收到新資料，已停止重試。");
            }
          } else {
            stalledAttempts = 0;
          }
          start = nextOffset;
        }
        if (!complete) {
          const position = await googleUploadPosition(uploadUrl, file);
          if (!position.complete) {
            throw new Error("Google Drive 已收到 " + formatUploadSize(position.nextOffset) +
              " / " + formatUploadSize(file.size) + "，但回報上傳尚未完成。");
          }
        }
      } else {
        for (let start = 0; start < file.size; start += chunkSize) {
          const end = Math.min(start + chunkSize, file.size);
          const response = await sendUploadChunk(uploadUrl, file, start, end, (bytesSent) => {
            const percent = bytesSent / file.size * 100;
            const progressText = formatUploadSize(Math.min(bytesSent, file.size)) + " / " + formatUploadSize(file.size) + " · " + Math.floor(percent) + "%";
            setUploadActivity("正在上傳「" + file.name + "」（" + fileIndex + "/" + fileCount + "）", Math.min(99.9, percent), progressText);
          });
          const isFinalChunk = end === file.size;
          const statusAccepted = response.status >= 200 && response.status < 300;
          if (!((isFinalChunk && statusAccepted && response.status !== 202) ||
              (!isFinalChunk && (statusAccepted || response.status === 308)))) {
            throw uploadResponseError(file, response);
          }
        }
      }
      setUploadActivity("「" + file.name + "」上傳完成", 100);
    } catch (error) {
      const message = error.message.replace(/[。.]$/, "");
      if (provider === "onedrive") {
        try {
          await cancelUploadSession(provider, uploadUrl);
        } catch (cleanupError) {
          throw new Error(message + "；未能立即取消 OneDrive 暫存上傳：" + cleanupError.message.replace(/[。.]$/, "") + "；雲端會於 session 到期後清理。");
        }
        throw new Error(message + "；已要求 OneDrive 取消未完成的暫存上傳。");
      } else {
        throw new Error(message + "；若上傳未完成，Google Drive 不會建立檔案，臨時 session 最遲一週到期。");
      }
    }
  }

  async function queueUpload(file, provider, parentId) {
    return dbRequest("uploads", "readwrite", (store) => store.add({
      name: file.name,
      size: file.size,
      type: file.type,
      blob: file,
      provider,
      parentId,
      queuedAt: Date.now()
    }));
  }

  async function prepareUploadFile(originalFile, options) {
    let file = originalFile;
    if (options.compressImages && isImageFile(file)) {
      setUploadActivity("正在將圖片「" + file.name + "」轉為 JPEG…");
      try {
        file = await convertImageToJpeg(file);
      } catch (error) {
        toast("「" + file.name + "」無法轉為 JPEG，會保留原圖：" + error.message);
      }
    }
    if (options.convertVideos && isVideoFile(file) && !/\.mp4$/i.test(file.name)) {
      if (file.size > MAX_VIDEO_CONVERT_SIZE) {
        toast("「" + file.name + "」超過 100 MB 轉碼上限，會保留原檔。");
      } else {
        try {
          file = await convertVideoToMp4(file, (percent) => {
            setUploadActivity("正在轉換影片「" + file.name + "」為 MP4…", Math.min(99.9, percent));
          });
        } catch (error) {
          toast("「" + file.name + "」無法轉為 MP4，會保留原檔：" + error.message);
        }
      }
    }
    return file;
  }

  async function uploadFilesAsZip(files, provider, parentId, options) {
    const fileLimit = provider === "google" ? GOOGLE_MAX_FILE_SIZE : ONEDRIVE_MAX_FILE_SIZE;
    const totalSize = files.reduce((total, file) => total + file.size, 0);
    if (files.length < 2) throw new Error("請選取至少兩個檔案才能打包 ZIP。");
    if (totalSize > ZIP_MAX_SIZE) throw new Error("所選檔案合計超過 1 GB，不能打包 ZIP。");

    const preparedFiles = [];
    for (const originalFile of files) {
      if (originalFile.size > fileLimit) {
        throw new Error("「" + originalFile.name + "」超過雲端單檔上限，無法放入 ZIP。");
      }
      preparedFiles.push(await prepareUploadFile(originalFile, options));
    }
    if (preparedFiles.reduce((total, file) => total + file.size, 0) > ZIP_MAX_SIZE) {
      throw new Error("轉換後檔案合計超過 1 GB，不能打包 ZIP。");
    }

    setUploadActivity("正在建立 ZIP 壓縮檔…", 0);
    const zipBlob = await ZipArchive.create(preparedFiles, (processed, total) => {
      const percent = total ? processed / total * 100 : 100;
      setUploadActivity("正在建立 ZIP 壓縮檔…", percent);
    }, ZIP_MAX_SIZE);
    if (zipBlob.size > ZIP_MAX_SIZE) throw new Error("建立後的 ZIP 超過 1 GB，未上傳。");

    const name = archiveNameForFiles(files);
    const zipFile = new File([zipBlob], name, { type: "application/zip" });
    if (zipFile.size > fileLimit) throw new Error("ZIP 超過雲端單檔上限，未上傳。");
    if (!navigator.onLine) {
      await queueUpload(zipFile, provider, parentId);
      toast("已將 " + files.length + " 個檔案的 ZIP 加入離線上傳佇列。");
      return;
    }
    await uploadFile(zipFile, provider, parentId);
    setUploadActivity("「" + zipFile.name + "」上傳完成", 100);
    toast(files.length + " 個檔案已打包並上傳為「" + zipFile.name + "」。");
  }

  async function uploadFiles(files, provider, parentId, options) {
    if (!provider || provider === "all" || !state.providers[provider]) {
      toast("請先切換到已連結的雲端帳戶。", true);
      return;
    }
    state.uploading = true;
    updateHeader();
    try {
      let uploadParentId = parentId;
      if (options.createFolder) {
        const folderName = String(options.folderName || "").trim();
        if (!navigator.onLine) {
          toast("建立新資料夾需要網絡連線；請重新連線後再上傳。", true);
          return;
        }
        if (!folderName) {
          toast("請輸入新資料夾名稱。", true);
          return;
        }
        try {
          setUploadActivity("正在建立新資料夾「" + folderName + "」…");
          const folder = await mutate("create-folder", { name: folderName, parentId }, provider);
          if (!folder || typeof folder.id !== "string" || !folder.id) {
            throw new Error("雲端服務沒有回傳新資料夾 ID。");
          }
          uploadParentId = folder.id;
          toast("已建立新資料夾「" + folderName + "」，上傳內容會放入其中。");
        } catch (error) {
          setNotice("");
          toast("無法建立新資料夾，未開始上傳：" + error.message, true);
          return;
        }
      }

      if (options.zipFiles) {
        try {
          await uploadFilesAsZip(files, provider, uploadParentId, options);
        } catch (error) {
          toast(error.message, true);
        }
      } else {
        for (let index = 0; index < files.length; index += 1) {
          const originalFile = files[index];
          const fileLimit = provider === "google" ? GOOGLE_MAX_FILE_SIZE : ONEDRIVE_MAX_FILE_SIZE;
          if (originalFile.size > fileLimit) {
            toast("「" + originalFile.name + "」超過 " + (provider === "google" ? "5 TB" : "250 GB") + " 單檔上限，未上傳。", true);
            continue;
          }
          try {
            const file = await prepareUploadFile(originalFile, options);
            if (!navigator.onLine) {
              await queueUpload(file, provider, uploadParentId);
              toast("「" + file.name + "」已加入離線上傳佇列。");
              continue;
            }
            await uploadFile(file, provider, uploadParentId, index + 1, files.length);
            setUploadActivity("「" + file.name + "」上傳完成（" + (index + 1) + "/" + files.length + "）", 100);
            toast("「" + file.name + "」已上傳。");
          } catch (error) {
            toast(error.message, true);
          }
        }
      }
      setNotice("");
      await loadFiles();
      await refreshStorageInfo();
    } finally {
      state.uploading = false;
      updateHeader();
    }
  }

  async function flushUploadQueue() {
    if (!navigator.onLine || state.uploading) return;
    let uploads;
    try {
      uploads = await dbRequest("uploads", "readonly", (store) => store.getAll());
    } catch (error) {
      setNotice("無法讀取離線上傳佇列：" + error.message, "error");
      return;
    }
    state.uploading = true;
    updateHeader();
    try {
      let failed = false;
      for (const upload of uploads) {
        if (!state.providers[upload.provider]) continue;
        try {
          const file = new File([upload.blob], upload.name, { type: upload.type || "application/octet-stream" });
          setNotice("恢復上傳「" + upload.name + "」…");
          await uploadFile(file, upload.provider, upload.parentId);
          await dbRequest("uploads", "readwrite", (store) => store.delete(upload.id));
          toast("「" + upload.name + "」已完成離線上傳。");
        } catch (error) {
          setNotice("離線佇列中的「" + upload.name + "」上傳失敗：" + error.message, "error");
          failed = true;
          break;
        }
      }
      if (!failed) setNotice("");
      if (uploads.length) await loadFiles();
      if (uploads.length && !failed) await refreshStorageInfo();
    } finally {
      state.uploading = false;
      updateHeader();
    }
  }

  async function refreshSession() {
    try {
      const data = await callApi("/api/auth/session");
      state.providers = data.providers || {};
      try {
        localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(state.providers));
      } catch (storageError) {
        console.warn("Could not cache connected cloud account labels:", storageError);
      }
      updateHeader();
      updateBreadcrumbs();
      const storageRequest = refreshStorageInfo();
      await loadFiles();
      await storageRequest;
      await flushUploadQueue();
    } catch (error) {
      let cachedAccounts = null;
      try { cachedAccounts = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "null"); } catch (parseError) {
        console.error("Could not read the cached account list:", parseError);
      }
      if ((!navigator.onLine || error instanceof TypeError) && cachedAccounts) {
        state.providers = cachedAccounts;
        updateHeader();
        await refreshStorageInfo();
        await loadFiles();
      } else {
        setNotice("無法讀取帳戶狀態：" + error.message, "error");
        showPanel("無法連接服務", "請確認部署已設定 Vercel Functions，並重新整理。");
      }
    }
  }

  document.querySelectorAll(".provider-button").forEach((button) => {
    button.addEventListener("click", () => {
      state.provider = button.dataset.provider;
      state.folderId = "root";
      state.folderName = "";
      state.breadcrumbs = [];
      state.search = "";
      state.nextPageToken = null;
      state.selected.clear();
      ui.search.value = "";
      updateHeader();
      updateBreadcrumbs();
      loadFiles();
    });
  });
  ui.connect.addEventListener("click", () => {
    if (state.provider === "google") window.location.assign("/api/auth/google/start");
    if (state.provider === "onedrive") window.location.assign("/api/auth/onedrive/start");
  });
  ui.refresh.addEventListener("click", () => {
    loadFiles();
    refreshStorageInfo();
  });
  ui.disconnect.addEventListener("click", async () => {
    if (!window.confirm("中斷 " + providerLabel(state.provider) + " 連結？")) return;
    try {
      await callApi("/api/auth/logout?provider=" + encodeURIComponent(state.provider), { method: "POST" });
      delete state.providers[state.provider];
      try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(state.providers)); } catch (storageError) {
        console.warn("Could not update cached cloud account labels:", storageError);
      }
      state.selected.clear();
      updateHeader();
      await loadFiles();
      toast("帳戶已中斷連結。");
    } catch (error) { toast(error.message, true); }
  });
  ui.upload.addEventListener("click", () => {
    state.uploadProvider = state.provider === "all" ? ui.uploadProvider.value : state.provider;
    ui.picker.click();
  });
  ui.picker.addEventListener("change", () => {
    const files = Array.from(ui.picker.files || []);
    ui.picker.value = "";
    if (files.length) openUploadOptions(files, state.uploadProvider, state.folderId);
  });
  document.addEventListener("dragenter", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    fileDragDepth += 1;
    ui.dropOverlay.hidden = false;
  });
  document.addEventListener("dragover", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    ui.dropOverlay.hidden = false;
  });
  document.addEventListener("dragleave", (event) => {
    if (!isFileDrag(event)) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0) ui.dropOverlay.hidden = true;
  });
  document.addEventListener("drop", (event) => {
    const files = Array.from(event.dataTransfer && event.dataTransfer.files || []);
    if (!isFileDrag(event) && !files.length) return;
    event.preventDefault();
    fileDragDepth = 0;
    ui.dropOverlay.hidden = true;
    if (!files.length) {
      toast("請拖入檔案；目前不支援拖入資料夾。", true);
      return;
    }
    if (ui.uploadOptions.open) {
      toast("請先完成或取消目前的上傳設定，再拖入其他檔案。", true);
      return;
    }
    if (state.uploading) {
      toast("目前有上傳作業進行中，請完成後再拖入檔案。", true);
      return;
    }
    const provider = state.provider === "all" ? ui.uploadProvider.value : state.provider;
    if (!provider || provider === "all" || !state.providers[provider]) {
      toast(state.provider === "all"
        ? "請先連結雲端帳戶並選擇上傳目標。"
        : "請先連結 " + providerLabel(state.provider) + "。", true);
      return;
    }
    openUploadOptions(files, provider, state.folderId);
  });
  ui.cancelUpload.addEventListener("click", () => ui.uploadOptions.close());
  ui.uploadOptions.addEventListener("close", () => { state.pendingUpload = null; });
  ui.createUploadFolder.addEventListener("change", updateUploadFolderOption);
  ui.startUpload.addEventListener("click", () => {
    const pending = state.pendingUpload;
    if (!pending) return;
    const createFolder = ui.createUploadFolder.checked;
    const folderName = ui.uploadFolderName.value.trim();
    if (createFolder && !folderName) {
      ui.uploadFolderName.focus();
      toast("請輸入新資料夾名稱。", true);
      return;
    }
    if (createFolder && !navigator.onLine) {
      toast("建立新資料夾需要網絡連線；請重新連線後再上傳。", true);
      return;
    }
    const options = {
      compressImages: ui.compressImages.checked,
      zipFiles: ui.zipFiles.checked,
      createFolder,
      folderName,
      convertVideos: ui.convertVideos.checked
    };
    ui.uploadOptions.close();
    uploadFiles(pending.files, pending.provider, pending.parentId, options);
  });
  ui.newFolder.addEventListener("click", createFolder);
  ui.move.addEventListener("click", moveSelected);
  ui.selectAll.addEventListener("click", selectAllLoaded);
  ui.clearSelection.addEventListener("click", clearSelection);
  ui.downloadSelected.addEventListener("click", openSelectedDownloadOptions);
  ui.downloadDialog.addEventListener("close", resetDownloadOptions);
  ui.downloadDialog.addEventListener("cancel", (event) => {
    if (state.downloading) event.preventDefault();
  });
  ui.cancelDownload.addEventListener("click", () => ui.downloadDialog.close());
  ui.confirmDownload.addEventListener("click", confirmSelectedDownload);
  ui.downloadIndividual.addEventListener("change", () => {
    if (ui.downloadIndividual.checked && !ui.confirmDownload.hidden) ui.confirmDownload.textContent = "開始下載";
  });
  ui.downloadZip.addEventListener("change", () => {
    if (ui.downloadZip.checked && !ui.confirmDownload.hidden) ui.confirmDownload.textContent = "準備 ZIP";
  });
  ui.downloadZipLink.addEventListener("click", () => {
    window.setTimeout(() => {
      if (ui.downloadDialog.open) ui.downloadDialog.close();
    }, 0);
  });
  ui.back.addEventListener("click", () => {
    if (state.breadcrumbs.length) navigateBreadcrumb(state.breadcrumbs.length - 2);
  });
  $("#refreshButton").addEventListener("click", () => loadFiles());
  $("#loadMoreButton").addEventListener("click", () => loadFiles({ more: true }));
  ui.search.addEventListener("input", () => {
    window.clearTimeout(ui.search.timer);
    ui.search.timer = window.setTimeout(() => {
      state.search = ui.search.value.trim();
      state.nextPageToken = null;
      state.selected.clear();
      state.folderId = "root";
      state.folderName = "";
      state.breadcrumbs = [];
      updateBreadcrumbs();
      loadFiles();
    }, 250);
  });
  ui.rows.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (button) {
      handleItemAction(button.dataset.action, button);
      return;
    }
    if (event.target.closest("[data-select]")) return;
    const row = event.target.closest("tr");
    if (!row) return;
    const item = state.items.find((entry) => entry.id === row.dataset.id && entry.provider === row.dataset.provider);
    if (item && item.isFolder) navigateTo(item);
  });
  ui.rows.addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-select]");
    if (!checkbox) return;
    const key = checkbox.dataset.select;
    if (checkbox.checked) {
      const item = selectedItemFromCheckbox(checkbox);
      if (item) state.selected.set(key, item);
    } else state.selected.delete(key);
    updateSelection();
  });
  ui.breadcrumbs.addEventListener("click", (event) => {
    const button = event.target.closest("[data-depth]");
    if (button) navigateBreadcrumb(Number(button.dataset.depth));
  });
  ui.preview.addEventListener("click", (event) => {
    if (event.target === ui.preview) ui.preview.close();
  });
  $("#copyShareLinkButton").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(ui.shareLink.value);
      toast("已複製唯讀分享連結。");
    } catch (error) {
      ui.shareLink.focus();
      ui.shareLink.select();
      toast("無法自動複製，請手動複製已選取的連結。");
    }
  });
  ui.previewStage.addEventListener("pointerdown", onPreviewPointerDown);
  ui.previewStage.addEventListener("pointermove", onPreviewPointerMove);
  ui.previewStage.addEventListener("pointerup", onPreviewPointerUp);
  ui.previewStage.addEventListener("pointercancel", onPreviewPointerUp);
  ui.previewStage.addEventListener("lostpointercapture", onPreviewPointerUp);
  ui.previewImage.addEventListener("load", applyPreviewZoom);
  ui.previewImage.addEventListener("error", () => {
    ui.previewMessage.textContent = "無法預覽此檔案，請下載後開啟。";
  });
  ui.zoomIn.addEventListener("click", () => zoomPreviewBy(1.5));
  ui.zoomOut.addEventListener("click", () => zoomPreviewBy(1 / 1.5));
  ui.zoomReset.addEventListener("click", resetPreviewZoom);
  ui.preview.addEventListener("close", () => {
    resetPreviewZoom();
  });
  document.addEventListener("gesturestart", (event) => {
    if (event.cancelable) event.preventDefault();
  }, { passive: false });
  document.addEventListener("gesturechange", (event) => {
    if (event.cancelable) event.preventDefault();
  }, { passive: false });
  window.addEventListener("resize", applyPreviewZoom);
  window.addEventListener("online", () => {
    updateHeader();
    updateUploadFolderOption();
    refreshStorageInfo();
    flushUploadQueue();
    loadFiles();
  });
  window.addEventListener("offline", () => {
    updateHeader();
    updateUploadFolderOption();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((error) => console.error("Service worker registration failed:", error));
  }
  const authError = new URLSearchParams(window.location.search).get("authError");
  if (authError) {
    toast("帳戶連結失敗，請檢查 OAuth 設定後再試。", true);
    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  }
  updateHeader();
  updateBreadcrumbs();
  refreshSession();

  function isFileDrag(event) {
    return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files"));
  }
})();
