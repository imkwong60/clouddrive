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
  const FILE_CATEGORIES = ["資料夾", "圖片", "影片", "音訊", "ZIP", "PDF", "文件", "試算表", "簡報", "其他"];
  const state = {
    viewAccountId: "all",
    uploadAccountId: "",
    providers: [],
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
    storage: {},
    sortBy: "type",
    sortDir: 1,
    typeFilter: "",
    albumMode: false,
    albumSelecting: false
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
    deleteSelected: $("#deleteSelectedButton"),
    sortSelect: $("#sortSelect"),
    typeFilterSelect: $("#typeFilterSelect"),
    loadMore: $("#loadMoreButton"),
    back: $("#backButton"),
    title: $("#providerTitle"),
    providerList: $("#providerList"),
    toast: $("#toastRegion"),
    scrollTop: $("#scrollTopButton"),
    preview: $("#previewDialog"),
    previewName: $("#previewName"),
    previewStage: $("#previewStage"),
    previewImage: $("#previewImage"),
    previewVideo: $("#previewVideo"),
    previewAudio: $("#previewAudio"),
    previewPdf: $("#previewPdf"),
    previewDocFrame: $("#previewDocFrame"),
    previewSheet: $("#previewSheet"),
    sheetTabs: $("#sheetTabs"),
    sheetScroll: $("#sheetScroll"),
    previewMessage: $("#previewMessage"),
    previewDownload: $("#previewDownload"),
    previewZoomControls: $("#previewZoomControls"),
    zoomOut: $("#zoomOutButton"),
    zoomReset: $("#zoomResetButton"),
    zoomIn: $("#zoomInButton"),
    shareDialog: $("#shareDialog"),
    shareLink: $("#shareLinkInput"),
    confirmDialog: $("#confirmDialog"),
    confirmDialogTitle: $("#confirmDialogTitle"),
    confirmDialogMessage: $("#confirmDialogMessage"),
    confirmDialogOk: $("#confirmDialogOk"),
    confirmDialogCancel: $("#confirmDialogCancel"),
    accountActions: $("#accountActionsDialog"),
    accountActionsName: $("#accountActionsName"),
    reauthorizeAccount: $("#reauthorizeAccountButton"),
    unlinkAccount: $("#unlinkAccountButton"),
    cancelAccountActions: $("#cancelAccountActions"),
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
    downloadZipLink: $("#downloadZipLink"),
    albumModeButton: $("#albumModeButton"),
    albumGrid: $("#albumGrid"),
    fileTable: $("#fileTable") || document.querySelector("table.file-table") || document.querySelector(".file-table"),
    toolbarExtra: $("#toolbarExtra")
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
  let accountActionTarget = null;
  let accountPress = null;
  let suppressAccountClick = false;
  let suppressAccountPointerId = null;
  let albumPress = null;
  let suppressAlbumClick = false;
  let suppressAlbumPointerId = null;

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

  function friendlyErrorMessage(message) {
    const text = String(message || "").trim();
    if (!text) return "發生未知錯誤，請稍後再試。";
    if (/substrate search/i.test(text)) return "搜尋服務暫時忙碌，請稍後再試或換個關鍵字。";
    if (/rate limit|too many requests|429/i.test(text)) return "請求太頻繁，請稍等幾秒再試。";
    if (/network|failed to fetch|load failed|typeerror/i.test(text)) return "網絡連線不穩，請檢查網絡後重試。";
    if (/unauthorized|401|invalid.?token|expired/i.test(text)) return "登入已過期，請重新授權雲端帳戶。";
    if (/forbidden|403/i.test(text)) return "沒有權限執行此操作。";
    if (/not found|404/i.test(text)) return "找不到檔案或資料夾，可能已被移動或刪除。";
    return text;
  }

  function toast(message, error = false) {
    const node = document.createElement("div");
    node.className = "toast" + (error ? " error" : "");
    node.textContent = error ? friendlyErrorMessage(message) : message;
    ui.toast.append(node);
    // Keep a few toasts stacked; older ones fall off naturally.
    while (ui.toast.childElementCount > 3) ui.toast.firstElementChild.remove();
    window.setTimeout(() => node.remove(), error ? 5600 : 4200);
  }

  function appConfirm(message, options = {}) {
    if (!ui.confirmDialog) {
      return Promise.resolve(window.confirm(message));
    }
    return new Promise((resolve) => {
      const title = options.title || "請確認";
      const okLabel = options.okLabel || "確定";
      const cancelLabel = options.cancelLabel || "取消";
      const danger = Boolean(options.danger);
      ui.confirmDialogTitle.textContent = title;
      ui.confirmDialogMessage.textContent = message;
      ui.confirmDialogOk.textContent = okLabel;
      ui.confirmDialogCancel.textContent = cancelLabel;
      ui.confirmDialogOk.classList.toggle("button-danger", danger);
      ui.confirmDialogOk.classList.toggle("button-primary", !danger);

      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        ui.confirmDialogOk.removeEventListener("click", onOk);
        ui.confirmDialogCancel.removeEventListener("click", onCancel);
        ui.confirmDialog.removeEventListener("cancel", onCancel);
        ui.confirmDialog.removeEventListener("close", onClose);
        if (ui.confirmDialog.open) ui.confirmDialog.close();
        resolve(value);
      };
      const onOk = () => finish(true);
      const onCancel = () => finish(false);
      const onClose = () => finish(false);
      ui.confirmDialogOk.addEventListener("click", onOk);
      ui.confirmDialogCancel.addEventListener("click", onCancel);
      ui.confirmDialog.addEventListener("cancel", onCancel);
      ui.confirmDialog.addEventListener("close", onClose);
      ui.confirmDialog.showModal();
    });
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

  function connectedAccounts() {
    return Array.isArray(state.providers) ? state.providers.filter((account) => account && account.id) : [];
  }

  function findAccount(accountId) {
    return connectedAccounts().find((account) => account.id === accountId) || null;
  }

  function providerLabel(provider) {
    return provider === "google" ? "Google Drive" : provider === "onedrive" ? "OneDrive" : String(provider || "");
  }

  function accountDisplayName(account) {
    if (!account) return "";
    return account.email || account.name || account.id || "已連結";
  }

  function accountButtonLabel(account) {
    return providerLabel(account.provider) + " · " + accountDisplayName(account);
  }

  function selectionKey(accountId, fileId) {
    return accountId + ":" + fileId;
  }

  function parseSelectionKey(key) {
    const separator = String(key || "").indexOf(":");
    if (separator < 0) return { accountId: "", id: "" };
    return { accountId: key.slice(0, separator), id: key.slice(separator + 1) };
  }

  function normalizeProviders(raw) {
    if (Array.isArray(raw)) {
      return raw
        .filter((account) => account && (account.id || account.email || account.provider))
        .map((account, index) => {
          const provider = account.provider === "onedrive" ? "onedrive" : "google";
          const email = account.email || account.name || "";
          const id = String(account.id || (provider + ":" + (email || index)));
          return {
            id,
            provider,
            email: account.email || "",
            name: account.name || account.email || ""
          };
        });
    }
    // Backward compatibility: old object shape { google: {...}, onedrive: {...} }
    if (raw && typeof raw === "object") {
      const list = [];
      for (const provider of ["google", "onedrive"]) {
        const account = raw[provider];
        if (!account) continue;
        const email = account.email || account.name || "";
        list.push({
          id: String(account.id || (provider + ":" + (email || provider))),
          provider,
          email: account.email || "",
          name: account.name || account.email || ""
        });
      }
      return list;
    }
    return [];
  }

  function formatCapacity(value) {
    if (value === null || !Number.isFinite(value)) return "未知";
    if (value === 0) return "0 B";
    return formatSize(value);
  }

  function renderAccountStorage(account, storageNode) {
    if (!storageNode) return;
    const storage = state.storage[account.id];
    if (!storage) {
      storageNode.textContent = navigator.onLine ? "讀取容量中…" : "離線，容量未更新";
      storageNode.title = "";
      storageNode.hidden = false;
      return;
    }
    storageNode.hidden = false;
    storageNode.textContent = storage.total === null || storage.remaining === null
      ? "容量資訊未完整提供"
      : "剩餘 " + formatCapacity(storage.remaining) + " / " + formatCapacity(storage.total);
    storageNode.title = "總容量 " + formatCapacity(storage.total) +
      " · 已用 " + formatCapacity(storage.used) +
      " · 剩餘 " + formatCapacity(storage.remaining);
  }

  async function loadStorageInfo(account) {
    if (!account || !findAccount(account.id)) return;
    if (!navigator.onLine) {
      state.storage[account.id] = state.storage[account.id] || null;
      return;
    }
    try {
      const params = cloudQueryParams(account.id, { action: "storage" });
      const data = await callApi("/api/cloud?" + params.toString());
      const values = [data && data.total, data && data.used, data && data.remaining];
      if (!data || values.some((value) => value !== null &&
          (typeof value !== "number" || !Number.isFinite(value) || value < 0))) {
        throw new Error("容量資訊格式不正確。");
      }
      if (!findAccount(account.id)) return;
      state.storage[account.id] = {
        total: data.total,
        used: data.used,
        remaining: data.remaining
      };
    } catch (error) {
      if (!findAccount(account.id)) return;
      state.storage[account.id] = null;
      console.warn("Storage info unavailable for", account.id, error);
    }
    renderProviderList();
  }

  async function refreshStorageInfo() {
    await Promise.all(connectedAccounts().map(loadStorageInfo));
  }

  function startAccountAuth(provider, options = {}) {
    const params = new URLSearchParams();
    if (options.accountId) params.set("accountId", options.accountId);
    if (options.reauth) params.set("reauth", "1");
    if (options.email) params.set("login_hint", options.email);
    const query = params.toString();
    window.location.assign("/api/auth/" + provider + "/start" + (query ? "?" + query : ""));
  }

  function linkNewAccount(provider) {
    const existing = connectedAccounts().filter((account) => account.provider === provider);
    if (existing.length) {
      const emails = existing.map((account) => account.email || account.name || account.id).join("、");
      const message = "你已連結 " + existing.length + " 個 " + providerLabel(provider) +
        " 帳戶（" + emails + "）。\n\n繼續將新增另一個帳戶；若要用同一個 Email 重新授權，請在該帳戶按鈕上選擇重新授權。";
      if (!window.confirm(message)) return;
    }
    startAccountAuth(provider);
  }

  function reauthorizeAccount(account) {
    if (!account) return;
    const label = account.email || account.name || account.id;
    if (!window.confirm("帳戶「" + label + "」已經存在。是否重新授權此帳戶？")) return;
    startAccountAuth(account.provider, { accountId: account.id, reauth: true, email: account.email || "" });
  }

  function clearTextSelection() {
    try {
      const selection = window.getSelection && window.getSelection();
      if (selection && selection.removeAllRanges) selection.removeAllRanges();
    } catch (error) {
      /* ignore */
    }
  }

  function showAccountActions(account) {
    if (!account || ui.accountActions.open) return;
    clearTextSelection();
    accountActionTarget = account;
    ui.accountActionsName.textContent = accountButtonLabel(account);
    ui.accountActions.showModal();
  }

  function suppressLongPressClick(pointerId) {
    suppressAccountClick = true;
    suppressAccountPointerId = pointerId;
    window.setTimeout(() => {
      if (suppressAccountPointerId === pointerId) {
        suppressAccountClick = false;
        suppressAccountPointerId = null;
      }
    }, 1000);
  }

  async function unlinkAccount(account) {
    if (state.uploading) {
      toast("目前有上傳作業，請完成後再解除連結。", true);
      return;
    }
    const label = accountDisplayName(account);
    const params = new URLSearchParams({ provider: account.provider, accountId: account.id });
    try {
      await callApi("/api/auth/logout?" + params.toString(), { method: "POST" });
      removeAccountFromState(account.id);
      updateHeader();
      updateSelection();
      updateBreadcrumbs();
      toast("已解除「" + label + "」的連結。");
      await loadFiles();
      await refreshStorageInfo();
    } catch (error) {
      toast("解除帳戶連結失敗：" + error.message, true);
    }
  }

  function removeAccountFromState(accountId) {
    state.providers = connectedAccounts().filter((account) => account.id !== accountId);
    delete state.storage[accountId];
    for (const [key, selected] of state.selected) {
      if (selected.accountId === accountId) state.selected.delete(key);
    }
    ui.rows.querySelectorAll("[data-select]").forEach((checkbox) => {
      if (parseSelectionKey(checkbox.dataset.select).accountId === accountId) checkbox.checked = false;
    });
    if (state.viewAccountId === accountId) {
      state.viewAccountId = "all";
      state.folderId = "root";
      state.folderName = "";
      state.breadcrumbs = [];
    }
    if (state.uploadAccountId === accountId) state.uploadAccountId = "";
    try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(state.providers)); } catch (storageError) {
      console.warn("Could not update cached cloud account labels:", storageError);
    }
  }

  function renderProviderList() {
    const accounts = connectedAccounts();
    const list = ui.providerList;
    if (!list) return;
    list.replaceChildren();

    const actions = document.createElement("div");
    actions.className = "provider-actions";
    const accountList = document.createElement("div");
    accountList.className = "connected-accounts";

    const allButton = document.createElement("button");
    allButton.type = "button";
    allButton.className = "provider-button all-button" + (state.viewAccountId === "all" ? " active" : "");
    allButton.dataset.accountId = "all";
    allButton.innerHTML = '<span class="provider-mark all-mark">☁</span><span class="provider-details"><strong>所有雲端</strong><small>統一檢視與搜尋</small></span>';
    actions.append(allButton);

    for (const account of accounts) {
      const card = document.createElement("div");
      card.className = "connected-account";

      const button = document.createElement("button");
      button.type = "button";
      button.className = "provider-button" + (state.viewAccountId === account.id ? " active" : "");
      button.dataset.accountId = account.id;
      button.dataset.provider = account.provider;
      button.title = "長按或按右鍵管理帳戶";
      const markClass = account.provider === "google" ? "google-mark" : "ms-mark";
      const markText = account.provider === "google" ? "G" : "◩";
      const storage = document.createElement("small");
      storage.className = "storage-info";
      storage.dataset.accountId = account.id;
      storage.setAttribute("aria-live", "polite");
      renderAccountStorage(account, storage);

      const details = document.createElement("span");
      details.className = "provider-details";
      const strong = document.createElement("strong");
      strong.textContent = providerLabel(account.provider);
      const emailLine = document.createElement("small");
      emailLine.textContent = accountDisplayName(account);
      details.append(strong, emailLine, storage);

      const mark = document.createElement("span");
      mark.className = "provider-mark " + markClass;
      mark.textContent = markText;

      button.append(mark, details);
      card.append(button);
      accountList.append(card);
    }

    const addGoogle = document.createElement("button");
    addGoogle.type = "button";
    addGoogle.className = "provider-button add-account-button";
    addGoogle.dataset.action = "link";
    addGoogle.dataset.provider = "google";
    addGoogle.innerHTML = '<span class="provider-mark google-mark">＋</span><span class="provider-details"><strong>連結 Google</strong><small>新增帳戶</small></span>';
    actions.append(addGoogle);

    const addOneDrive = document.createElement("button");
    addOneDrive.type = "button";
    addOneDrive.className = "provider-button add-account-button";
    addOneDrive.dataset.action = "link";
    addOneDrive.dataset.provider = "onedrive";
    addOneDrive.innerHTML = '<span class="provider-mark ms-mark">＋</span><span class="provider-details"><strong>連結 OneDrive</strong><small>新增帳戶</small></span>';
    actions.append(addOneDrive);
    list.append(actions);
    if (accounts.length) list.append(accountList);
  }

  function updateHeader() {
    const accounts = connectedAccounts();
    const currentAccount = state.viewAccountId === "all" ? null : findAccount(state.viewAccountId);
    ui.title.textContent = currentAccount
      ? accountButtonLabel(currentAccount)
      : "所有雲端";
    ui.upload.disabled = state.uploading || accounts.length === 0 || (state.viewAccountId !== "all" && !currentAccount);
    ui.refresh.disabled = state.uploading;
    ui.uploadProvider.hidden = state.viewAccountId !== "all" || accounts.length === 0;
    if (ui.uploadProvider.hidden) {
      state.uploadAccountId = currentAccount ? currentAccount.id : (accounts[0] ? accounts[0].id : "");
    } else {
      const optionIds = accounts.map((account) => account.id);
      const currentOptions = Array.from(ui.uploadProvider.options).map((option) => option.value);
      if (currentOptions.join("|") !== optionIds.join("|")) {
        ui.uploadProvider.replaceChildren(...accounts.map((account) => {
          const option = document.createElement("option");
          option.value = account.id;
          option.textContent = accountButtonLabel(account);
          return option;
        }));
      }
      if (!optionIds.includes(state.uploadAccountId)) state.uploadAccountId = optionIds[0] || "";
      ui.uploadProvider.value = state.uploadAccountId;
    }
    ui.newFolder.disabled = state.albumMode || state.viewAccountId === "all" || !currentAccount;
    if (ui.albumModeButton) {
      ui.albumModeButton.classList.toggle("active", state.albumMode);
      ui.albumModeButton.setAttribute("aria-pressed", state.albumMode ? "true" : "false");
    }
    document.body.classList.toggle("album-mode", state.albumMode);
    document.body.classList.toggle("album-selecting", state.albumMode && state.albumSelecting);
    renderProviderList();
  }

  function showPanel(title, description) {
    ui.panel.hidden = false;
    ui.panelTitle.textContent = title;
    ui.panelDescription.textContent = description;
  }

  function setLoading(loading) {
    state.loading = loading;
    ui.loading.hidden = !loading;
    if (state.albumMode) {
      if (ui.rows) ui.rows.hidden = true;
      if (ui.fileTable) ui.fileTable.hidden = true;
      if (ui.albumGrid) ui.albumGrid.hidden = loading;
    } else {
      if (ui.rows) ui.rows.hidden = loading;
      if (ui.fileTable) ui.fileTable.hidden = false;
      if (ui.albumGrid) ui.albumGrid.hidden = true;
    }
    if (loading) ui.panel.hidden = true;
  }

  function enterAlbumMode() {
    if (state.albumMode) return;
    state.albumMode = true;
    state.albumSelecting = false;
    state.viewAccountId = "all";
    state.folderId = "root";
    state.folderName = "";
    state.breadcrumbs = [];
    state.search = "";
    state.typeFilter = "圖片";
    state.sortBy = "date";
    state.sortDir = -1;
    state.selected.clear();
    state.nextPageToken = null;
    if (ui.search) ui.search.value = "";
    if (ui.typeFilterSelect) ui.typeFilterSelect.value = "圖片";
    if (ui.sortSelect) ui.sortSelect.value = "date";
    updateHeader();
    updateBreadcrumbs();
    updateSelection();
    loadFiles();
  }

  function exitAlbumMode() {
    if (!state.albumMode) return;
    state.albumMode = false;
    state.albumSelecting = false;
    state.typeFilter = "";
    state.sortBy = "type";
    state.sortDir = 1;
    state.selected.clear();
    state.nextPageToken = null;
    if (ui.typeFilterSelect) ui.typeFilterSelect.value = "";
    if (ui.sortSelect) ui.sortSelect.value = "type";
    updateHeader();
    updateSelection();
    loadFiles();
  }

  function toggleAlbumMode() {
    if (state.albumMode) exitAlbumMode();
    else enterAlbumMode();
  }

  function isImageItem(item) {
    return item && !item.isFolder && fileCategory(item) === "圖片";
  }

  function getAlbumItems() {
    return getVisibleItems().filter(isImageItem);
  }

  function renderAlbumGrid() {
    if (!ui.albumGrid) return;
    const items = getAlbumItems();
    ui.albumGrid.replaceChildren();
    if (!items.length) {
      ui.albumGrid.hidden = state.loading;
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of items) {
      const account = findAccount(item.accountId) || { provider: item.provider, id: item.accountId };
      const key = selectionKey(item.accountId, item.id);
      const selected = state.selected.has(key);

      const card = document.createElement("article");
      card.className = "album-card" + (selected ? " selected" : "");
      card.dataset.id = item.id;
      card.dataset.accountId = item.accountId;
      card.dataset.provider = account.provider || item.provider || "";
      card.dataset.select = key;
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("aria-label", item.name);

      const media = document.createElement("div");
      media.className = "album-card-media";

      if (item.thumbnailUrl) {
        const img = document.createElement("img");
        img.src = item.thumbnailUrl;
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.addEventListener("error", () => {
          media.classList.add("no-thumb");
          img.remove();
        }, { once: true });
        media.append(img);
      } else {
        media.classList.add("no-thumb");
        media.textContent = "🖼";
      }

      const check = document.createElement("span");
      check.className = "album-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = selected ? "✓" : "";

      const meta = document.createElement("div");
      meta.className = "album-card-meta";
      const name = document.createElement("strong");
      name.className = "album-card-name";
      name.textContent = item.name;
      const cloud = document.createElement("small");
      cloud.className = "album-card-cloud";
      cloud.textContent = accountButtonLabel(account) || providerLabel(item.provider);
      meta.append(name, cloud);

      card.append(media, check, meta);
      frag.append(card);
    }
    ui.albumGrid.append(frag);
    ui.albumGrid.hidden = false;
    if (ui.rows) ui.rows.hidden = true;
    if (ui.fileTable) ui.fileTable.hidden = true;
  }

  function setAlbumSelecting(on) {
    state.albumSelecting = Boolean(on);
    document.body.classList.toggle("album-selecting", state.albumMode && state.albumSelecting);
    if (!state.albumSelecting) {
      // keep selection until cleared; only exit selection mode
    }
    updateSelection();
  }

  function toggleAlbumCardSelection(card) {
    if (!card) return;
    const key = card.dataset.select;
    if (!key) return;
    if (state.selected.has(key)) {
      state.selected.delete(key);
      card.classList.remove("selected");
      const check = card.querySelector(".album-check");
      if (check) check.textContent = "";
    } else {
      const item = state.items.find((entry) => entry.id === card.dataset.id && entry.accountId === card.dataset.accountId);
      if (item) {
        state.selected.set(key, {
          id: item.id,
          accountId: item.accountId,
          provider: item.provider || card.dataset.provider || "",
          name: item.name,
          isFolder: false,
          size: Number(item.size) || 0
        });
        card.classList.add("selected");
        const check = card.querySelector(".album-check");
        if (check) check.textContent = "✓";
      }
    }
    if (state.selected.size === 0) setAlbumSelecting(false);
    else setAlbumSelecting(true);
    updateSelection();
  }

  function resolveAccountMeta(accountId) {
    const account = findAccount(accountId);
    if (account) {
      return { accountId: account.id, provider: account.provider };
    }
    // Fallback for composite ids like "google:email@x.com"
    const raw = String(accountId || "");
    if (raw.startsWith("google:") || raw === "google") {
      return { accountId: raw, provider: "google" };
    }
    if (raw.startsWith("onedrive:") || raw === "onedrive") {
      return { accountId: raw, provider: "onedrive" };
    }
    return { accountId: raw, provider: "" };
  }

  function cloudQueryParams(accountId, extra = {}) {
    const meta = resolveAccountMeta(accountId);
    const params = new URLSearchParams();
    // Send both for compatibility: new backends use accountId; current backend still requires provider.
    if (meta.accountId) params.set("accountId", meta.accountId);
    if (meta.provider) params.set("provider", meta.provider);
    for (const [key, value] of Object.entries(extra)) {
      if (value === undefined || value === null || value === "") continue;
      params.set(key, value);
    }
    return params;
  }

  function apiListUrl(accountId, folderId, query, pageToken) {
    const params = cloudQueryParams(accountId, { action: "list", folderId });
    if (query) params.set("q", query);
    if (pageToken) params.set("pageToken", pageToken);
    return "/api/cloud?" + params.toString();
  }

  async function requestAccountList(accountId, folderId, query, pageToken = "") {
    const account = findAccount(accountId);
    const data = await callApi(apiListUrl(accountId, folderId, query, pageToken));
    return {
      items: data.items.map((item) => ({
        ...item,
        accountId,
        provider: account ? account.provider : item.provider
      })),
      nextPageToken: data.nextPageToken
    };
  }

  // 類型篩選會同時查多個副檔名；分頁 token 以 JSON 記錄每個副檔名各自的下一頁。
  async function requestAccountListMulti(accountId, folderId, queries, pageToken = "") {
    if (queries.length <= 1) return requestAccountList(accountId, folderId, queries[0] || "", pageToken);
    let tokens = {};
    if (pageToken) {
      try { tokens = JSON.parse(pageToken) || {}; } catch (error) { tokens = {}; }
    }
    const active = pageToken ? queries.filter((query) => tokens[query]) : queries;
    const settled = await Promise.allSettled(
      active.map((query) => requestAccountList(accountId, folderId, query, pageToken ? tokens[query] : ""))
    );
    const fulfilled = settled.filter((result) => result.status === "fulfilled");
    if (!fulfilled.length) throw settled[0].reason;
    const seen = new Set();
    const items = [];
    const next = {};
    settled.forEach((result, index) => {
      if (result.status !== "fulfilled") return;
      result.value.items.forEach((item) => {
        if (seen.has(item.id)) return;
        seen.add(item.id);
        items.push(item);
      });
      if (result.value.nextPageToken) next[active[index]] = result.value.nextPageToken;
    });
    return { items, nextPageToken: Object.keys(next).length ? JSON.stringify(next) : null };
  }

  async function loadFiles(options = {}) {
    const loadId = ++state.loadId;
    const listQuery = effectiveListQuery();
    const listQueries = effectiveListQueries();
    const view = {
      viewAccountId: state.viewAccountId,
      folderId: state.folderId,
      search: listQuery,
      typeFilter: state.typeFilter
    };
    const firstPage = !options.more;
    if (firstPage) {
      state.items = [];
      state.nextPageToken = null;
      ui.rows.replaceChildren();
      ui.loadMore.hidden = true;
    }

    const accounts = connectedAccounts();
    if (view.viewAccountId !== "all" && !findAccount(view.viewAccountId)) {
      state.items = [];
      ui.rows.replaceChildren();
      setLoading(false);
      ui.summary.textContent = "連結帳戶即可開始";
      ui.summary.hidden = true;
      ui.resultCount.textContent = "—";
      showPanel("尚未連結此帳戶", "點選上方「連結 Google」或「連結 OneDrive」開始連結，並授權檔案存取。");
      return;
    }
    if (view.viewAccountId === "all" && accounts.length === 0) {
      state.items = [];
      ui.rows.replaceChildren();
      setLoading(false);
      ui.summary.textContent = "連結帳戶即可開始";
      ui.summary.hidden = true;
      ui.resultCount.textContent = "—";
      showPanel("先連結一個雲端帳戶", "點選上方「連結 Google」或「連結 OneDrive」開始連結，登入後即可在同一個介面瀏覽檔案。");
      return;
    }

    if (firstPage) setLoading(true);
    setNotice("");
    try {
      const targetAccounts = view.viewAccountId === "all"
        ? accounts
        : [findAccount(view.viewAccountId)].filter(Boolean);
      const listFolderId = view.viewAccountId === "all" ? "root" : view.folderId;
      const requestedAccounts = options.more
        ? targetAccounts.filter((account) => state.nextPageToken && state.nextPageToken[account.id])
        : targetAccounts;
      const results = await Promise.all(requestedAccounts.map(async (account) => {
        try {
          return {
            account,
            page: await requestAccountListMulti(
              account.id,
              listFolderId,
              listQueries,
              options.more ? state.nextPageToken[account.id] : ""
            )
          };
        } catch (error) {
          error.accountId = account.id;
          error.provider = account.provider;
          return { account, error };
        }
      }));
      if (loadId !== state.loadId) return;
      const failed = results.filter((result) => result.error);
      const expiredAccounts = failed.filter((result) => result.error.statusCode === 401).map((result) => result.account);
      if (expiredAccounts.length) {
        expiredAccounts.forEach((account) => removeAccountFromState(account.id));
        updateHeader();
        updateSelection();
      }
      const successful = results.filter((result) => result.page);
      if (!successful.length && failed.length) throw failed[0].error;
      const pages = successful.map((result) => result.page);
      const incoming = pages.flatMap((page) => page.items);
      const nextTokens = options.more ? { ...state.nextPageToken } : {};
      successful.forEach((result) => { nextTokens[result.account.id] = result.page.nextPageToken || null; });
      // Failed accounts should not keep a broken page token (esp. OneDrive search).
      failed.forEach((result) => {
        if (result.account && result.account.id) nextTokens[result.account.id] = null;
      });
      state.nextPageToken = nextTokens;
      state.items = options.more ? state.items.concat(incoming) : incoming;
      state.items.sort(compareItems);
      try {
        await saveSnapshot(view.viewAccountId, view.folderId, view.search, state.items);
      } catch (error) {
        console.error("Could not save an offline file snapshot:", error);
        setNotice("檔案已載入，但無法儲存離線快取：" + error.message, "error");
      }
      if (loadId !== state.loadId) return;
      renderItems();
      const totalPagesAvailable = Object.values(state.nextPageToken).some(Boolean);
      ui.loadMore.hidden = !totalPagesAvailable;
      const isSearchLike = Boolean(listQuery);
      const visibleCount = getVisibleItems().length;
      ui.summary.textContent = (isSearchLike ? "搜尋結果" : "目前資料夾") + " · " + visibleCount + " 項";
      ui.summary.hidden = false;
      if (!state.items.length) {
        showPanel(
          isSearchLike ? "找不到符合的檔案" : "這裡目前是空的",
          isSearchLike ? "試試其他關鍵字，或清除類型篩選。" : "你可以上傳檔案或建立資料夾。"
        );
      } else if (state.typeFilter && visibleCount === 0) {
        showPanel(
          "目前結果沒有「" + state.typeFilter + "」類型",
          listQuery
            ? "已依類型關鍵字搜尋；可改搜尋副檔名（例如 .mp3、.mp4）或清除類型篩選。"
            : "目前資料夾／頁面沒有此類型。可搜尋副檔名，或開啟其他資料夾。"
        );
      } else if (visibleCount === 0) {
        showPanel(
          "找不到名稱符合的檔案",
          searchTerms().length
            ? "雲端回傳了 " + state.items.length + " 筆結果，但檔名都不含「" + state.search + "」。可按「載入更多」或換個關鍵字。"
            : "目前項目的大小未知或為 0，已隱藏。"
        );
      } else {
        ui.panel.hidden = true;
      }
      if (failed.length) {
        const substrate = failed.some((result) => /substrate search/i.test(String(result.error && result.error.message || "")));
        if (options.more && substrate) {
          toast("部分帳戶的搜尋分頁無法繼續（OneDrive 限制）。已顯示目前載入的結果。", true);
        } else if (options.more) {
          toast("部分雲端無法載入更多：" + failed.map((result) => accountButtonLabel(result.account)).join("、"), true);
        } else {
          setNotice("部分雲端暫時無法載入：" + failed.map((result) => {
            const label = accountButtonLabel(result.account);
            return label + "（" + friendlyErrorMessage(result.error.message) + "）";
          }).join("；"), "error");
        }
      }
      if (!navigator.onLine) setNotice("離線檢視：顯示上次成功載入的檔案清單。", "offline");
    } catch (error) {
      if (loadId !== state.loadId) return;
      if (options.more) {
        // OneDrive search pagination often fails with "Error Calling Substrate Search"
        // from Microsoft Graph — not a local list bug. Stop offering load-more.
        const msg = String(error && error.message || "");
        state.nextPageToken = {};
        ui.loadMore.hidden = true;
        if (/substrate search/i.test(msg)) {
          toast("搜尋結果已到目前可載入的上限（OneDrive 搜尋分頁限制）。可換關鍵字或進入資料夾瀏覽。", true);
        } else {
          toast("無法載入更多：" + friendlyErrorMessage(msg), true);
        }
        return;
      }
      if (!navigator.onLine || error instanceof TypeError) {
        let cached;
        try {
          cached = await getSnapshot(view.viewAccountId, view.folderId, view.search);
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
          ui.loadMore.hidden = true;
          setNotice("目前離線，這是 " + new Date(cached.savedAt).toLocaleString() + " 的快取清單。", "offline");
          if (!state.items.length) showPanel("離線快取是空的", "重新連線並開啟此資料夾後，清單才會儲存供離線查看。");
          else if (state.typeFilter && getVisibleItems().length === 0) {
            showPanel("離線快取中沒有「" + state.typeFilter + "」類型", "連線後重新篩選可取得較新結果。");
          } else if (getVisibleItems().length === 0) {
            showPanel("離線快取中沒有符合的檔案", "連線後重新搜尋可取得較新結果。");
          } else {
            ui.panel.hidden = true;
          }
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
        if (error.statusCode === 401 && error.accountId) {
          removeAccountFromState(error.accountId);
          updateHeader();
          updateSelection();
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

  function fileExtension(item) {
    const fromName = String(item && item.name || "").match(/\.([^.]+)$/);
    if (fromName) return fromName[1].toLowerCase();
    const fromField = String(item && (item.fileExtension || item.extension) || "").replace(/^\./, "").toLowerCase();
    return fromField;
  }

  function fileCategory(item) {
    if (item.isFolder) return "資料夾";
    const mimeType = String(item.mimeType || item.mime || "").toLowerCase();
    const extension = fileExtension(item);
    // Prefer extension when mime is generic/empty so filters find files from both providers.
    const genericMime = !mimeType || mimeType === "application/octet-stream" || mimeType === "binary/octet-stream" || mimeType === "application/octetstream";
    if (
      (!genericMime && (mimeType.startsWith("image/") || /image|jpeg|png|gif|webp|heic|tiff|bmp|svg/.test(mimeType))) ||
      ["jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "svg", "svgz", "heic", "heif", "bmp", "dib", "tif", "tiff", "avif", "ico", "raw", "cr2", "nef", "arw", "dng", "orf", "rw2"].includes(extension)
    ) return "圖片";
    if (
      (!genericMime && (mimeType.startsWith("video/") || /video|mp4|quicktime|matroska|webm|x-msvideo|x-matroska/.test(mimeType))) ||
      ["mp4", "m4v", "mov", "qt", "avi", "mkv", "webm", "mpeg", "mpg", "mpe", "mp2", "wmv", "flv", "f4v", "3gp", "3g2", "ts", "mts", "m2ts", "vob", "ogv", "asf", "rm", "rmvb"].includes(extension)
    ) return "影片";
    if (
      (!genericMime && (mimeType.startsWith("audio/") || /audio|mpeg|mp3|m4a|aac|wav|flac|ogg|opus|x-wav|x-flac/.test(mimeType))) ||
      ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma", "aiff", "aif", "alac", "mid", "midi", "amr", "oga", "caf", "ape"].includes(extension)
    ) return "音訊";
    if (
      ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "lz", "lzma", "z", "cab", "iso", "jar", "apk"].includes(extension) ||
      /zip|x-rar|rar|7z|compress|archive|x-tar|gzip|x-xz|x-bzip|x-7z/.test(mimeType)
    ) return "ZIP";
    if (mimeType === "application/pdf" || /pdf/.test(mimeType) || extension === "pdf") return "PDF";
    if (/spreadsheet|ms-excel|csv/.test(mimeType) || ["xls", "xlsx", "xlsm", "csv", "ods"].includes(extension)) return "試算表";
    if (/presentation|powerpoint/.test(mimeType) || ["ppt", "pptx", "odp"].includes(extension)) return "簡報";
    if (/^text\/|google-apps\.document|msword|wordprocessing|opendocument\.text|rtf/.test(mimeType) || ["doc", "docx", "txt", "rtf", "odt", "md"].includes(extension)) return "文件";
    return "其他";
  }

  // When only a type filter is active (no user search), query the API with common
  // extensions so results are not limited to the current folder page.
  // Leading dot matches the search behaviour that already works in this app (.mp3).
  const TYPE_FILTER_EXTENSIONS = {
    "圖片": ["jpg", "jpeg", "png", "gif", "webp", "heic", "bmp", "svg", "tif", "avif"],
    "影片": ["mp4", "mov", "mkv", "avi", "webm", "m4v", "wmv", "3gp"],
    "音訊": ["mp3", "m4a", "wav", "flac", "aac", "ogg", "opus"],
    "ZIP": ["zip", "rar", "7z", "tar", "gz"],
    "PDF": ["pdf"],
    "文件": ["docx", "doc", "txt", "md", "rtf", "odt"],
    "試算表": ["xlsx", "xls", "csv", "ods"],
    "簡報": ["pptx", "ppt", "odp"]
  };

  // 每個副檔名各查一次再合併（Drive / OneDrive 一次只能搜一個關鍵字）。
  function typeFilterQueries(type) {
    return (TYPE_FILTER_EXTENSIONS[type] || []).map((extension) => "." + extension);
  }

  function typeFilterSearchQuery(type) {
    return typeFilterQueries(type).join(" ");
  }

  function effectiveListQueries() {
    const userQuery = String(state.search || "").trim();
    return userQuery ? [userQuery] : typeFilterQueries(state.typeFilter);
  }

  function effectiveListQuery() {
    const userQuery = String(state.search || "").trim();
    if (userQuery) return userQuery;
    return typeFilterSearchQuery(state.typeFilter);
  }

  function compareItems(first, second) {
    const dir = state.sortDir < 0 ? -1 : 1;
    const byName = () => first.name.localeCompare(second.name, undefined, { sensitivity: "base" });
    if (state.sortBy === "type") {
      const categoryOrder = FILE_CATEGORIES.indexOf(fileCategory(first)) - FILE_CATEGORIES.indexOf(fileCategory(second));
      return categoryOrder || byName();
    }
    if (state.sortBy === "name") return byName() * dir;
    if (state.sortBy === "date") {
      const a = first.modifiedTime ? new Date(first.modifiedTime).getTime() : 0;
      const b = second.modifiedTime ? new Date(second.modifiedTime).getTime() : 0;
      return ((a - b) || byName()) * dir;
    }
    if (state.sortBy === "size") {
      const a = first.isFolder ? -1 : (Number(first.size) || 0);
      const b = second.isFolder ? -1 : (Number(second.size) || 0);
      return ((a - b) || byName()) * dir;
    }
    return byName();
  }

  function hasDisplayableSize(item) {
    if (!item || item.isFolder) return true;
    // Hide non-folder items with unknown/zero size — they usually cannot be opened usefully.
    const raw = item.size;
    if (raw === null || raw === undefined || raw === "") return false;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0;
  }

  function normalizeSearchText(value) {
    return String(value || "").normalize("NFKC").toLocaleLowerCase();
  }

  // 雲端 API 的 q 參數可能做全文／斷詞搜尋（例如 "search.txt" 會被拆成 search 與 txt），
  // 所以前端再以「檔名必須包含每個關鍵字」過濾一次，避免出現無關檔案。
  // 只在使用者自己輸入搜尋字時過濾；類型篩選自動帶入的 .jpg 等關鍵字不受影響。
  function searchTerms() {
    return normalizeSearchText(state.search).split(/\s+/).filter(Boolean);
  }

  function getVisibleItems() {
    let items = state.items.filter(hasDisplayableSize);
    const terms = searchTerms();
    if (terms.length) {
      items = items.filter((item) => {
        const name = normalizeSearchText(item.name);
        return terms.every((term) => name.includes(term));
      });
    }
    if (state.typeFilter) {
      items = items.filter((item) => fileCategory(item) === state.typeFilter);
    }
    return items;
  }

  function applySortAndRender() {
    state.items.sort(compareItems);
    renderItems();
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
    const visible = getVisibleItems();
    if (state.albumMode) {
      const albumItems = visible.filter(isImageItem);
      ui.resultCount.textContent = albumItems.length
        ? albumItems.length + " 張圖片／GIF"
        : (state.loading ? "載入中…" : "—");
      if (ui.summary) {
        ui.summary.textContent = "相簿模式 · 所有雲端的圖片與 GIF";
        ui.summary.hidden = false;
      }
      renderAlbumGrid();
      updateSelection();
      ui.panel.hidden = albumItems.length > 0 || state.loading;
      return;
    }
    if (ui.albumGrid) ui.albumGrid.hidden = true;
    if (ui.fileTable) ui.fileTable.hidden = false;
    if (ui.rows) ui.rows.hidden = false;
    if (state.typeFilter || searchTerms().length) {
      ui.resultCount.textContent = visible.length + " / " + state.items.length + " 個項目";
    } else {
      ui.resultCount.textContent = state.items.length ? state.items.length + " 個項目" : "—";
    }
    for (const item of visible) {
      const category = fileCategory(item);
      const account = findAccount(item.accountId) || { id: item.accountId, provider: item.provider, email: "" };
      const row = document.createElement("tr");
      row.dataset.id = item.id;
      row.dataset.accountId = item.accountId;
      row.dataset.provider = account.provider || item.provider || "";
      if (item.isFolder) row.className = "folder-row";
      const key = selectionKey(item.accountId, item.id);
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
      nameButton.dataset.accountId = item.accountId;
      nameButton.dataset.provider = account.provider || item.provider || "";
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
      tag.textContent = account.email
        ? providerLabel(account.provider) + " · " + account.email
        : providerLabel(account.provider || item.provider);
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
        download.dataset.accountId = item.accountId;
        download.dataset.provider = account.provider || item.provider || "";
        actions.append(download);
      }
      const rename = makeButton("重新命名", "rename");
      const remove = makeButton("刪除", "delete");
      const share = makeButton("分享", "share");
      rename.dataset.id = item.id;
      rename.dataset.accountId = item.accountId;
      remove.dataset.id = item.id;
      remove.dataset.accountId = item.accountId;
      share.dataset.id = item.id;
      share.dataset.accountId = item.accountId;
      share.dataset.provider = account.provider || item.provider || "";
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
        const previewButton = makeButton("", "preview", "preview-thumbnail");
        previewButton.dataset.id = item.id;
        previewButton.dataset.accountId = item.accountId;
        previewButton.dataset.provider = account.provider || item.provider || "";
        previewButton.setAttribute("aria-label", "預覽 " + item.name);
        previewButton.append(thumbnail);
        previewCell.append(previewButton);
      }

      row.append(checkCell, nameCell, typeCell, cloudCell, dateCell, sizeCell, actionCell, previewCell);
      ui.rows.append(row);
    }
    updateSelection();
    ui.panel.hidden = visible.length > 0;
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

  function cloudUrl(accountId, action, id) {
    return "/api/cloud?" + cloudQueryParams(accountId, { action, id }).toString();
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
      link.href = cloudUrl(entry.accountId, "download", entry.id);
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
    const response = await fetch(cloudUrl(entry.accountId, "download", entry.id), {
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
    const queue = [{ id: folder.id, accountId: folder.accountId, path: rootName }];
    const visitedFolders = new Set([folder.accountId + ":" + folder.id]);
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
        const page = await requestAccountList(current.accountId, current.id, "", pageToken);
        for (const item of page.items) {
          visitedItems += 1;
          if (visitedItems > ZIP_MAX_ENTRIES) {
            throw new Error("資料夾內容超過 65,535 個項目，不能打包 ZIP。");
          }
          const itemName = String(item.name || (item.isFolder ? "未命名資料夾" : "未命名檔案"));
          if (item.isFolder) {
            const key = item.accountId + ":" + item.id;
            if (visitedFolders.has(key)) continue;
            visitedFolders.add(key);
            const path = current.path + "/" + itemName;
            entries.push({ isDirectory: true, name: itemName, zipName: path + "/" });
            queue.push({ id: item.id, accountId: item.accountId, path });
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
    const { accountId, id } = parseSelectionKey(key);
    const item = state.items.find((entry) => entry.accountId === accountId && entry.id === id);
    if (item) {
      return {
        id: item.id,
        accountId: item.accountId,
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
      accountId: row.dataset.accountId || accountId,
      provider: row.dataset.provider || "",
      name: nameButton ? nameButton.textContent : "",
      isFolder: row.classList.contains("folder-row"),
      size: 0
    };
  }

  function updateSelection() {
    if (!state.albumMode) {
      // Rebuild selection from currently rendered checkboxes + keep keys still checked
      ui.rows.querySelectorAll("[data-select]").forEach((checkbox) => {
        const key = checkbox.dataset.select;
        if (checkbox.checked) {
          const item = selectedItemFromCheckbox(checkbox);
          if (item) state.selected.set(key, item);
        } else {
          state.selected.delete(key);
        }
      });
    } else if (ui.albumGrid) {
      ui.albumGrid.querySelectorAll(".album-card").forEach((card) => {
        const key = card.dataset.select;
        const selected = state.selected.has(key);
        card.classList.toggle("selected", selected);
        const check = card.querySelector(".album-check");
        if (check) check.textContent = selected ? "✓" : "";
      });
    }
    ui.selectionCount.textContent = String(state.selected.size);
    const visible = state.albumMode ? getAlbumItems() : getVisibleItems();
    const allVisibleSelected = visible.length > 0 && visible.every((item) => state.selected.has(selectionKey(item.accountId, item.id)));
    ui.selectAll.disabled = visible.length === 0 || allVisibleSelected;
    ui.clearSelection.disabled = state.selected.size === 0;
    ui.downloadSelected.disabled = state.downloading || state.selected.size === 0;
    if (ui.deleteSelected) {
      ui.deleteSelected.disabled = state.uploading || state.downloading || state.selected.size === 0;
    }
    const accountIds = new Set(Array.from(state.selected.values()).map((item) => item.accountId));
    const movable = !state.albumMode && accountIds.size === 1 && state.viewAccountId !== "all" && accountIds.has(state.viewAccountId);
    ui.move.disabled = !movable || state.selected.size === 0 || !findAccount(state.viewAccountId);
  }

  async function deleteSelectedItems() {
    const entries = Array.from(state.selected.values());
    if (!entries.length) {
      toast("請先勾選要刪除的項目。", true);
      return;
    }
    if (!(await appConfirm(
      "確定要刪除已選取的 " + entries.length + " 個項目？此操作可能無法復原。",
      { title: "刪除項目", okLabel: "刪除", danger: true }
    ))) return;
    const failures = [];
    let deleted = 0;
    for (const entry of entries) {
      try {
        await mutate("delete", { id: entry.id }, entry.accountId);
        state.selected.delete(selectionKey(entry.accountId, entry.id));
        deleted += 1;
      } catch (error) {
        failures.push({ name: entry.name || entry.id, error });
      }
    }
    updateSelection();
    await loadFiles();
    await refreshStorageInfo();
    if (failures.length) {
      toast((deleted ? "已刪除 " + deleted + " 個；" : "刪除失敗；") + failures.map((f) => "「" + f.name + "」：" + f.error.message).join("；"), true);
    } else {
      toast(deleted > 1 ? deleted + " 個項目已刪除。" : "檔案已刪除。");
    }
  }

  function selectAllLoaded() {
    const source = state.albumMode ? getAlbumItems() : getVisibleItems();
    for (const item of source) {
      state.selected.set(selectionKey(item.accountId, item.id), {
        id: item.id,
        accountId: item.accountId,
        provider: item.provider,
        name: item.name,
        isFolder: item.isFolder,
        size: Number(item.size) || 0
      });
    }
    if (state.albumMode) {
      setAlbumSelecting(true);
      renderAlbumGrid();
    } else {
      ui.rows.querySelectorAll("[data-select]").forEach((checkbox) => { checkbox.checked = true; });
    }
    updateSelection();
  }

  function clearSelection() {
    state.selected.clear();
    if (state.albumMode) {
      setAlbumSelecting(false);
      if (ui.albumGrid) {
        ui.albumGrid.querySelectorAll(".album-card").forEach((card) => {
          card.classList.remove("selected");
          const check = card.querySelector(".album-check");
          if (check) check.textContent = "";
        });
      }
    } else {
      ui.rows.querySelectorAll("[data-select]").forEach((checkbox) => { checkbox.checked = false; });
    }
    updateSelection();
  }

  async function mutate(action, payload, accountId = state.viewAccountId) {
    if (!accountId || accountId === "all") {
      throw new Error("請先選擇要操作的雲端帳戶。");
    }
    const params = cloudQueryParams(accountId, { action });
    const data = await callApi("/api/cloud?" + params.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    return data;
  }

  function navigateTo(item) {
    const resetPath = state.viewAccountId === "all" || Boolean(state.search);
    state.viewAccountId = item.accountId;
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
      if (state.viewAccountId === "all") state.selected.clear();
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
    const accountId = button.dataset.accountId || (button.closest("tr") && button.closest("tr").dataset.accountId) || "";
    const item = state.items.find((entry) => entry.id === id && entry.accountId === accountId);
    if (action === "open" && item) return navigateTo(item);
    if (action === "preview" && item) return preview(item);
    if (action === "download" && item && !item.isFolder) {
      if (state.selected.has(selectionKey(accountId, id))) {
        openSelectedDownloadOptions();
      } else {
        startIndividualDownloads([{
          id: item.id,
          accountId,
          provider: item.provider,
          name: item.name,
          size: Number(item.size) || 0
        }]);
      }
      return;
    }
    if (action === "share" && item) {
      if (!(await appConfirm(
        "建立唯讀公開分享連結？任何持有連結的人都可以檢視「" + item.name + "」。",
        { title: "分享檔案", okLabel: "建立連結" }
      ))) return;
      try {
        const result = await mutate("share-link", { id }, accountId);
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
        await mutate("rename", { id, name }, accountId);
        toast("已重新命名。");
        await loadFiles();
      } catch (error) { toast(error.message, true); }
      return;
    }
    if (action === "delete" && item) {
      const key = selectionKey(accountId, id);
      const entries = state.selected.has(key) && state.selected.size > 1
        ? Array.from(state.selected.values())
        : [{ id, accountId, name: item.name }];
      const account = findAccount(accountId);
      const confirmation = entries.length > 1
        ? "確定要刪除已選取的 " + entries.length + " 個項目？此操作可能無法復原。"
        : "確定要從 " + (account ? accountButtonLabel(account) : providerLabel(item.provider)) + " 刪除「" + item.name + "」？";
      if (!(await appConfirm(confirmation, { title: "刪除項目", okLabel: "刪除", danger: true }))) return;

      const failures = [];
      let deleted = 0;
      for (const entry of entries) {
        const selectedItem = state.items.find((candidate) => candidate.id === entry.id && candidate.accountId === entry.accountId);
        try {
          await mutate("delete", { id: entry.id }, entry.accountId);
          state.selected.delete(selectionKey(entry.accountId, entry.id));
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

  let previewPlayer = null;
  let previewToken = 0;
  let previewCurrentItem = null;
  let previewSwipe = null;

  function destroyPreviewPlayer() {
    if (!previewPlayer) return;
    try {
      previewPlayer.destroy();
    } catch (error) {
      console.warn("Plyr destroy failed:", error);
    }
    previewPlayer = null;
  }

  function stripPlyrWrappers() {
    if (!ui.previewStage) return;
    // Plyr may leave wrapper nodes; ensure only raw media elements remain.
    ui.previewStage.querySelectorAll(".plyr").forEach((wrapper) => {
      const media = wrapper.querySelector("video, audio");
      if (media && wrapper.parentNode) {
        wrapper.parentNode.insertBefore(media, wrapper);
      }
      wrapper.remove();
    });
  }

  function stopPreviewMedia() {
    previewCurrentItem = null;
    previewSwipe = null;
    destroyPreviewPlayer();
    stripPlyrWrappers();
    if (ui.previewVideo) {
      try { ui.previewVideo.pause(); } catch (error) { /* ignore */ }
      ui.previewVideo.removeAttribute("src");
      ui.previewVideo.removeAttribute("controls");
      try { ui.previewVideo.load(); } catch (error) { /* ignore */ }
      ui.previewVideo.hidden = true;
    }
    if (ui.previewAudio) {
      try { ui.previewAudio.pause(); } catch (error) { /* ignore */ }
      ui.previewAudio.removeAttribute("src");
      ui.previewAudio.removeAttribute("controls");
      try { ui.previewAudio.load(); } catch (error) { /* ignore */ }
      ui.previewAudio.hidden = true;
    }
    if (ui.previewImage) {
      ui.previewImage.removeAttribute("src");
      ui.previewImage.hidden = true;
    }
    if (ui.previewPdf) {
      try { ui.previewPdf.src = "about:blank"; } catch (error) { /* ignore */ }
      ui.previewPdf.removeAttribute("src");
      ui.previewPdf.hidden = true;
    }
    previewToken += 1; // 讓尚未完成的 Word / Excel 載入結果失效
    if (ui.previewDocFrame) {
      ui.previewDocFrame.removeAttribute("srcdoc");
      ui.previewDocFrame.hidden = true;
    }
    if (ui.previewSheet) {
      ui.previewSheet.hidden = true;
      ui.sheetTabs.replaceChildren();
      ui.sheetScroll.replaceChildren();
    }
    if (ui.previewStage) {
      ui.previewStage.classList.remove("media-audio", "media-pdf", "media-video", "media-image", "media-doc");
    }
    ui.preview.classList.remove("is-doc");
  }

  function createPreviewPlayer(media, mediaType) {
    if (typeof Plyr === "undefined") {
      media.setAttribute("controls", "");
      return null;
    }
    return new Plyr(media, {
      controls: mediaType === "audio"
        ? ["play-large", "play", "progress", "current-time", "duration", "mute", "volume"]
        : ["play-large", "play", "progress", "current-time", "duration", "mute", "volume", "fullscreen"],
      hideControls: mediaType === "video",
      resetOnEnd: true,
      keyboard: { focused: true, global: false },
      tooltips: { controls: true, seek: true },
      i18n: {
        play: "播放",
        pause: "暫停",
        mute: "靜音",
        unmute: "取消靜音",
        enterFullscreen: "全螢幕",
        exitFullscreen: "離開全螢幕",
        currentTime: "目前時間",
        duration: "總時長"
      }
    });
  }

  // ---- Word / Excel 預覽（函式庫於第一次需要時才載入）----
  const OFFICE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
  const TEXT_PREVIEW_MAX_CHARS = 200000;
  const SHEET_MAX_ROWS = 1000;
  const SHEET_MAX_COLS = 60;
  const scriptLoaders = {};

  function loadScriptOnce(src) {
    if (!scriptLoaders[src]) {
      scriptLoaders[src] = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.onload = resolve;
        script.onerror = () => {
          delete scriptLoaders[src];
          script.remove();
          reject(new Error("無法載入預覽元件（" + src + "）。"));
        };
        document.head.append(script);
      });
    }
    return scriptLoaders[src];
  }

  function officeKind(item) {
    const extension = fileExtension(item);
    const mimeType = String(item.mimeType || item.mime || "").toLowerCase();
    if (["txt", "text", "log", "md", "json", "xml", "ini", "yaml", "yml"].includes(extension) ||
        mimeType === "text/plain" || mimeType === "text/markdown") return "text";
    if (extension === "docx" || mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
    if (["xlsx", "xlsm", "xls", "csv", "ods"].includes(extension) ||
        mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
        mimeType === "application/vnd.ms-excel" || mimeType === "text/csv") return "sheet";
    return "";
  }

  function isMobileViewport() {
    return window.matchMedia("(max-width: 680px)").matches;
  }

  async function fetchPreviewBuffer(item, downloadUrl) {
    if (Number(item.size) > OFFICE_PREVIEW_MAX_BYTES) {
      throw new Error("檔案超過 25 MB，請下載後開啟。");
    }
    const response = await fetch(downloadUrl, { credentials: "same-origin" });
    if (!response.ok) throw new Error("讀取檔案失敗（" + response.status + "）。");
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > OFFICE_PREVIEW_MAX_BYTES) throw new Error("檔案超過 25 MB，請下載後開啟。");
    return buffer;
  }

  async function renderText(item, downloadUrl, token) {
    const buffer = await fetchPreviewBuffer(item, downloadUrl);
    if (token !== previewToken) return;
    const bytes = new Uint8Array(buffer);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      try { text = new TextDecoder("big5").decode(bytes); }
      catch (error2) { text = new TextDecoder("utf-8").decode(bytes); }
    }
    text = text.replace(/^\uFEFF/, "");
    let truncated = false;
    if (text.length > TEXT_PREVIEW_MAX_CHARS) {
      text = text.slice(0, TEXT_PREVIEW_MAX_CHARS);
      truncated = true;
    }
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    ui.previewDocFrame.srcdoc =
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<style>body{margin:0;padding:16px;background:#fff;color:#17243b}' +
      'pre{margin:0;font:13px/1.65 ui-monospace,SFMono-Regular,Menlo,Consolas,"Noto Sans TC","Microsoft JhengHei",monospace;white-space:pre-wrap;overflow-wrap:anywhere}</style>' +
      "<pre>" + (escaped || "（檔案是空的）") + "</pre>";
    ui.previewDocFrame.hidden = false;
    ui.previewMessage.textContent = truncated
      ? "僅顯示前 " + TEXT_PREVIEW_MAX_CHARS.toLocaleString() + " 字，完整內容請下載。"
      : "";
  }

  async function renderDocx(item, downloadUrl, token) {
    const [buffer] = await Promise.all([
      fetchPreviewBuffer(item, downloadUrl),
      loadScriptOnce("./mammoth.browser.min.js")
    ]);
    if (token !== previewToken) return;
    if (typeof mammoth === "undefined") throw new Error("Word 預覽元件載入失敗。");
    const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
    if (token !== previewToken) return;
    // 放進沒有任何權限的 sandbox iframe：文件內容無法執行程式，樣式也不會影響本頁。
    ui.previewDocFrame.srcdoc =
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<style>body{margin:0;padding:20px;background:#fff;color:#17243b;font:15px/1.7 system-ui,-apple-system,"Noto Sans TC","Microsoft JhengHei",sans-serif;overflow-wrap:anywhere}' +
      'img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid #ccd3df;padding:4px 8px;vertical-align:top}' +
      'h1,h2,h3{line-height:1.35}a{color:#496bea}</style>' +
      (result.value || "<p>（此文件沒有可顯示的內容）</p>");
    ui.previewDocFrame.hidden = false;
    ui.previewMessage.textContent = result.messages && result.messages.length
      ? "部分格式已簡化顯示；完整排版請下載後開啟。"
      : "簡化預覽，完整排版請下載後開啟。";
  }

  function showSheet(workbook, index) {
    const name = workbook.SheetNames[index];
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: false, defval: "", blankrows: false });
    const table = document.createElement("table");
    table.className = "sheet-table";
    const shownRows = rows.slice(0, SHEET_MAX_ROWS);
    const colCount = Math.min(SHEET_MAX_COLS, shownRows.reduce((max, row) => Math.max(max, row.length), 0));
    shownRows.forEach((row, rowIndex) => {
      const tr = document.createElement("tr");
      const head = document.createElement("th");
      head.textContent = rowIndex + 1;
      tr.append(head);
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement("td");
        td.textContent = row[c] == null ? "" : String(row[c]);
        tr.append(td);
      }
      table.append(tr);
    });
    ui.sheetScroll.replaceChildren(table);
    ui.sheetScroll.scrollTo(0, 0);
    ui.sheetTabs.querySelectorAll("button").forEach((button, i) => {
      button.setAttribute("aria-selected", String(i === index));
    });
    const clipped = rows.length > SHEET_MAX_ROWS || rows.some((row) => row.length > SHEET_MAX_COLS);
    ui.previewMessage.textContent = (clipped
      ? "僅顯示前 " + SHEET_MAX_ROWS + " 列、" + SHEET_MAX_COLS + " 欄；"
      : "") + "簡化預覽（只顯示儲存格文字），完整內容請下載後開啟。";
  }

  async function renderSheet(item, downloadUrl, token) {
    const [buffer] = await Promise.all([
      fetchPreviewBuffer(item, downloadUrl),
      loadScriptOnce("./xlsx.full.min.js")
    ]);
    if (token !== previewToken) return;
    if (typeof XLSX === "undefined") throw new Error("Excel 預覽元件載入失敗。");
    let workbook;
    if (fileExtension(item) === "csv" || String(item.mimeType || "").toLowerCase() === "text/csv") {
      const text = new TextDecoder("utf-8").decode(buffer).replace(/^\uFEFF/, "");
      workbook = XLSX.read(text, { type: "string" });
    } else {
      workbook = XLSX.read(buffer, { type: "array" });
    }
    if (token !== previewToken) return;
    if (!workbook.SheetNames.length) throw new Error("此檔案沒有工作表。");
    workbook.SheetNames.forEach((sheetName, index) => {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "sheet-tab";
      tab.setAttribute("role", "tab");
      tab.textContent = sheetName;
      tab.addEventListener("click", () => showSheet(workbook, index));
      ui.sheetTabs.append(tab);
    });
    ui.sheetTabs.hidden = workbook.SheetNames.length < 2;
    ui.previewSheet.hidden = false;
    showSheet(workbook, 0);
  }

  function preview(item) {
    previewCurrentItem = item || null;
    const category = fileCategory(item);
    const office = officeKind(item);
    const isImage = category === "圖片";
    const isVideo = category === "影片";
    const isAudio = category === "音訊";
    const isPdf = category === "PDF";
    const canPreview = isImage || isVideo || isAudio || isPdf || Boolean(office);

    // 手機上不支援預覽的檔案：不開全螢幕視窗，直接提示。
    if (!canPreview && isMobileViewport()) {
      toast("「" + item.name + "」不支援預覽，請改用下載。");
      return;
    }

    const url = cloudUrl(item.accountId, "preview", item.id);
    const downloadUrl = cloudUrl(item.accountId, "download", item.id);
    ui.previewName.textContent = item.name;
    ui.previewDownload.href = downloadUrl;
    stopPreviewMedia();
    resetPreviewZoom();

    ui.previewStage.hidden = !canPreview;
    ui.previewZoomControls.hidden = !isImage;
    ui.previewMessage.textContent = canPreview
      ? (isPdf ? "可在視窗內閱讀 PDF；若無法顯示請改下載。" : (isVideo || isAudio ? "若無法播放，請改以下載檔案開啟。" : ""))
      : "此檔案類型不支援直接預覽，請下載檔案。";

    if (isImage) {
      ui.previewStage.classList.add("media-image");
      ui.previewImage.hidden = false;
      ui.previewImage.alt = item.name;
      ui.previewImage.src = url;
    } else if (isVideo) {
      ui.previewStage.classList.add("media-video");
      ui.previewVideo.hidden = false;
      ui.previewVideo.src = url;
      previewPlayer = createPreviewPlayer(ui.previewVideo, "video");
    } else if (isAudio) {
      ui.previewStage.classList.add("media-audio");
      ui.previewAudio.hidden = false;
      ui.previewAudio.src = url;
      previewPlayer = createPreviewPlayer(ui.previewAudio, "audio");
    } else if (isPdf) {
      // PDF uses only the iframe — never video/audio/Plyr.
      ui.previewStage.classList.add("media-pdf");
      ui.previewPdf.hidden = false;
      ui.previewPdf.src = url;
    } else if (office) {
      ui.previewStage.classList.add("media-doc");
      ui.preview.classList.add("is-doc");
      ui.previewMessage.textContent = "正在載入預覽…";
      const token = previewToken;
      const task = office === "text" ? renderText : (office === "docx" ? renderDocx : renderSheet);
      task(item, downloadUrl, token).catch((error) => {
        if (token !== previewToken) return;
        ui.previewStage.hidden = true;
        ui.previewMessage.textContent = "無法預覽此檔案：" + (error && error.message ? error.message : "未知錯誤") + " 請下載後開啟。";
      });
    }

    ui.preview.showModal();
  }


  function getPreviewImageList() {
    if (state.albumMode) return getAlbumItems();
    return getVisibleItems().filter(isImageItem);
  }

  function findPreviewImageIndex(item) {
    if (!item) return -1;
    const list = getPreviewImageList();
    return list.findIndex((entry) => entry.id === item.id && entry.accountId === item.accountId);
  }

  function previewAdjacentImage(delta) {
    if (!previewCurrentItem) return false;
    if (previewZoom.scale > MIN_PREVIEW_SCALE + 0.01) return false;
    const list = getPreviewImageList();
    if (list.length < 2) return false;
    const index = findPreviewImageIndex(previewCurrentItem);
    if (index < 0) return false;
    const next = list[(index + delta + list.length) % list.length];
    if (!next || (next.id === previewCurrentItem.id && next.accountId === previewCurrentItem.accountId)) return false;
    preview(next);
    return true;
  }

  function applyPreviewZoom() {
    if (!ui.previewImage || ui.previewImage.hidden) return;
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
    if (!ui.previewImage || ui.previewImage.hidden) return;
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
      if (previewZoom.scale <= MIN_PREVIEW_SCALE + 0.01) {
        previewSwipe = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY
        };
      } else {
        previewSwipe = null;
      }
    } else if (previewZoom.pointers.size === 2) {
      previewSwipe = null;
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
    const swipe = previewSwipe && previewSwipe.pointerId === event.pointerId ? previewSwipe : null;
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
    if (swipe && previewZoom.scale <= MIN_PREVIEW_SCALE + 0.01) {
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (absX > 56 && absX > absY * 1.35) {
        previewAdjacentImage(dx < 0 ? 1 : -1);
      }
    }
    if (!previewSwipe || previewSwipe.pointerId === event.pointerId) previewSwipe = null;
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
    if (state.viewAccountId === "all" || !findAccount(state.viewAccountId)) {
      toast("請先選擇單一帳戶再建資料夾。", true);
      return;
    }
    const name = window.prompt("新資料夾名稱：");
    if (!name || !name.trim()) return;
    try {
      await mutate("create-folder", { name: name.trim(), parentId: state.folderId }, state.viewAccountId);
      toast("資料夾已建立。");
      await loadFiles();
    } catch (error) { toast(error.message, true); }
  }

  async function moveSelected() {
    const entries = Array.from(state.selected.values());
    if (!entries.length || state.viewAccountId === "all") return;
    const accountId = entries[0].accountId;
    if (entries.some((entry) => entry.accountId !== accountId)) {
      toast("一次只能移動同一個帳戶的檔案。", true);
      return;
    }
    if (entries.some((entry) => entry.id === state.folderId)) {
      toast("不能將資料夾移入自身。", true);
      return;
    }
    if (!(await appConfirm(
      "將 " + entries.length + " 個項目移至「" + (state.folderName || "我的檔案") + "」？",
      { title: "移動項目", okLabel: "移動" }
    ))) return;
    try {
      for (const entry of entries) await mutate("move", { id: entry.id, parentId: state.folderId }, accountId);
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

  function openUploadOptions(files, accountId, parentId) {
    const account = findAccount(accountId);
    const provider = account ? account.provider : "";
    const maxFileSize = provider === "google" ? GOOGLE_MAX_FILE_SIZE : ONEDRIVE_MAX_FILE_SIZE;
    const acceptedFiles = files.filter((file) => file.size <= maxFileSize);
    const rejectedFiles = files.filter((file) => file.size > maxFileSize);
    const totalSize = files.reduce((total, file) => total + file.size, 0);
    const providerLimit = provider === "google" ? "5 TB" : "250 GB";
    const accountLabel = account ? accountButtonLabel(account) : providerLabel(provider);

    state.pendingUpload = { files: acceptedFiles, accountId, parentId };
    ui.uploadFilesSummary.textContent =
      "已選取 " + files.length + " 個檔案（" + formatUploadSize(totalSize) + "）；合規檔案會逐檔上傳，多檔可選擇打包 ZIP。";
    ui.uploadLimits.replaceChildren();
    appendUploadLimit(accountLabel + " 單一檔案上限：" + providerLimit + "。實際可用容量及組織政策仍以雲端帳戶為準。");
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

  function queryGoogleUploadStatus(uploadUrl, fileSize, accountId) {
    return mutate("upload-status", { uploadUrl, size: fileSize }, accountId);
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

  async function googleUploadPosition(uploadUrl, file, accountId) {
    const response = await queryGoogleUploadStatus(uploadUrl, file.size, accountId);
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

  async function uploadFile(file, accountId, parentId, fileIndex = 1, fileCount = 1) {
    if (!file.size) {
      setUploadActivity("正在建立空檔案「" + file.name + "」（" + fileIndex + "/" + fileCount + "）…");
      await mutate("upload-empty", { name: file.name, mimeType: file.type || "application/octet-stream", parentId }, accountId);
      return;
    }
    const account = findAccount(accountId);
    const provider = account ? account.provider : "";
    const { uploadUrl, chunkSize = CHUNK_SIZE } = await mutate("upload-session", {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      parentId
    }, accountId);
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
              position = await googleUploadPosition(uploadUrl, file, accountId);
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
              position = await googleUploadPosition(uploadUrl, file, accountId);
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
          const position = await googleUploadPosition(uploadUrl, file, accountId);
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

  async function queueUpload(file, accountId, parentId) {
    return dbRequest("uploads", "readwrite", (store) => store.add({
      name: file.name,
      size: file.size,
      type: file.type,
      blob: file,
      accountId,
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

  async function uploadFilesAsZip(files, accountId, parentId, options) {
    const account = findAccount(accountId);
    const provider = account ? account.provider : "";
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
      await queueUpload(zipFile, accountId, parentId);
      toast("已將 " + files.length + " 個檔案的 ZIP 加入離線上傳佇列。");
      return;
    }
    await uploadFile(zipFile, accountId, parentId);
    setUploadActivity("「" + zipFile.name + "」上傳完成", 100);
    toast(files.length + " 個檔案已打包並上傳為「" + zipFile.name + "」。");
  }

  async function uploadFiles(files, accountId, parentId, options) {
    if (!accountId || accountId === "all" || !findAccount(accountId)) {
      toast("請先切換到已連結的雲端帳戶。", true);
      return;
    }
    const account = findAccount(accountId);
    const provider = account.provider;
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
          const folder = await mutate("create-folder", { name: folderName, parentId }, accountId);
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
          await uploadFilesAsZip(files, accountId, uploadParentId, options);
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
              await queueUpload(file, accountId, uploadParentId);
              toast("「" + file.name + "」已加入離線上傳佇列。");
              continue;
            }
            await uploadFile(file, accountId, uploadParentId, index + 1, files.length);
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
        const accountId = upload.accountId || upload.provider;
        if (!findAccount(accountId)) continue;
        try {
          const file = new File([upload.blob], upload.name, { type: upload.type || "application/octet-stream" });
          setNotice("恢復上傳「" + upload.name + "」…");
          await uploadFile(file, accountId, upload.parentId);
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
      const incoming = normalizeProviders(data.providers || data.accounts || []);
      // Append / merge by id; do not wipe unrelated accounts client-side beyond server truth
      state.providers = incoming;
      // Drop storage for accounts no longer present
      for (const key of Object.keys(state.storage)) {
        if (!findAccount(key)) delete state.storage[key];
      }
      if (state.viewAccountId !== "all" && !findAccount(state.viewAccountId)) {
        state.viewAccountId = "all";
        state.folderId = "root";
        state.folderName = "";
        state.breadcrumbs = [];
      }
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
        state.providers = normalizeProviders(cachedAccounts);
        updateHeader();
        await refreshStorageInfo();
        await loadFiles();
      } else {
        setNotice("無法讀取帳戶狀態：" + error.message, "error");
        showPanel("無法連接服務", "請確認部署已設定 Vercel Functions，並重新整理。");
      }
    }
  }

  ui.providerList.addEventListener("click", async (event) => {
    const accountButton = event.target.closest(".connected-account .provider-button");
    if (suppressAccountClick && accountButton) {
      suppressAccountClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const button = event.target.closest(".provider-button");
    if (!button || !ui.providerList.contains(button)) return;
    if (button.dataset.action === "link") {
      linkNewAccount(button.dataset.provider);
      return;
    }
    const accountId = button.dataset.accountId;
    if (!accountId) return;
    // Shift/Alt+click existing account to re-authorize
    if (accountId !== "all" && (event.shiftKey || event.altKey)) {
      const account = findAccount(accountId);
      if (account) reauthorizeAccount(account);
      return;
    }
    state.viewAccountId = accountId;
    state.folderId = "root";
    state.folderName = "";
    state.breadcrumbs = [];
    state.search = "";
    state.nextPageToken = null;
    state.selected.clear();
    state.albumSelecting = false;
    if (state.albumMode) state.typeFilter = "圖片";
    ui.search.value = "";
    updateHeader();
    updateBreadcrumbs();
    loadFiles();
  });
  ui.providerList.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || event.button !== 0) return;
    const button = event.target.closest(".connected-account .provider-button");
    const account = button && findAccount(button.dataset.accountId);
    if (!account) return;
    if (accountPress) window.clearTimeout(accountPress.timer);
    clearTextSelection();
    const press = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, timer: 0 };
    press.timer = window.setTimeout(() => {
      if (accountPress !== press) return;
      accountPress = null;
      clearTextSelection();
      suppressLongPressClick(press.pointerId);
      showAccountActions(account);
    }, 650);
    accountPress = press;
  });
  // Prevent iOS/Android long-press text selection / callout on account cards.
  ui.providerList.addEventListener("selectstart", (event) => {
    if (event.target.closest(".connected-account .provider-button")) event.preventDefault();
  });
  document.addEventListener("pointermove", (event) => {
    if (!accountPress || event.pointerId !== accountPress.pointerId) return;
    if (Math.hypot(event.clientX - accountPress.x, event.clientY - accountPress.y) > 12) {
      window.clearTimeout(accountPress.timer);
      accountPress = null;
    }
  });
  for (const eventName of ["pointerup", "pointercancel"]) {
    document.addEventListener(eventName, (event) => {
      if (accountPress && event.pointerId === accountPress.pointerId) {
        window.clearTimeout(accountPress.timer);
        accountPress = null;
      }
      if (suppressAccountPointerId === event.pointerId) {
        window.setTimeout(() => {
          if (suppressAccountPointerId === event.pointerId) {
            suppressAccountClick = false;
            suppressAccountPointerId = null;
          }
        }, 0);
      }
    });
  }
  ui.providerList.addEventListener("contextmenu", (event) => {
    const button = event.target.closest(".connected-account .provider-button");
    if (!button || !ui.providerList.contains(button)) return;
    event.preventDefault();
    if (accountPress) {
      suppressLongPressClick(accountPress.pointerId);
      window.clearTimeout(accountPress.timer);
      accountPress = null;
    }
    const account = findAccount(button.dataset.accountId);
    if (!account) return;
    showAccountActions(account);
  });
  ui.providerList.addEventListener("keydown", (event) => {
    const button = event.target.closest(".connected-account .provider-button");
    if (!button || (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey))) return;
    event.preventDefault();
    const account = findAccount(button.dataset.accountId);
    if (account) showAccountActions(account);
  });
  ui.accountActions.addEventListener("close", () => { accountActionTarget = null; });
  ui.cancelAccountActions.addEventListener("click", () => ui.accountActions.close());
  ui.reauthorizeAccount.addEventListener("click", () => {
    const account = accountActionTarget;
    ui.accountActions.close();
    if (account) startAccountAuth(account.provider, { accountId: account.id, reauth: true, email: account.email || "" });
  });
  ui.unlinkAccount.addEventListener("click", async () => {
    const account = accountActionTarget;
    ui.accountActions.close();
    if (account) await unlinkAccount(account);
  });
  ui.refresh.addEventListener("click", () => {
    loadFiles();
    refreshStorageInfo();
  });
  ui.upload.addEventListener("click", () => {
    state.uploadAccountId = state.viewAccountId === "all" ? ui.uploadProvider.value : state.viewAccountId;
    ui.picker.click();
  });
  ui.picker.addEventListener("change", () => {
    const files = Array.from(ui.picker.files || []);
    ui.picker.value = "";
    if (files.length) openUploadOptions(files, state.uploadAccountId, state.folderId);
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
    const accountId = state.viewAccountId === "all" ? ui.uploadProvider.value : state.viewAccountId;
    if (!accountId || accountId === "all" || !findAccount(accountId)) {
      toast(state.viewAccountId === "all"
        ? "請先連結雲端帳戶並選擇上傳目標。"
        : "請先連結此雲端帳戶。", true);
      return;
    }
    openUploadOptions(files, accountId, state.folderId);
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
    uploadFiles(pending.files, pending.accountId, pending.parentId, options);
  });
  ui.newFolder.addEventListener("click", createFolder);
  ui.move.addEventListener("click", moveSelected);
  ui.selectAll.addEventListener("click", selectAllLoaded);
  ui.clearSelection.addEventListener("click", clearSelection);
  ui.downloadSelected.addEventListener("click", openSelectedDownloadOptions);
  if (ui.deleteSelected) ui.deleteSelected.addEventListener("click", () => { deleteSelectedItems(); });
  if (ui.albumModeButton) {
    ui.albumModeButton.addEventListener("click", () => toggleAlbumMode());
  }
  if (ui.albumGrid) {
    ui.albumGrid.addEventListener("click", (event) => {
      const card = event.target.closest(".album-card");
      if (!card || !ui.albumGrid.contains(card)) return;
      if (suppressAlbumClick) {
        suppressAlbumClick = false;
        event.preventDefault();
        return;
      }
      if (state.albumSelecting) {
        toggleAlbumCardSelection(card);
        return;
      }
      const item = state.items.find((entry) => entry.id === card.dataset.id && entry.accountId === card.dataset.accountId);
      if (item) preview(item);
    });
    ui.albumGrid.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const card = event.target.closest(".album-card");
      if (!card) return;
      if (albumPress) window.clearTimeout(albumPress.timer);
      const press = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        card,
        timer: 0
      };
      press.timer = window.setTimeout(() => {
        if (albumPress !== press) return;
        albumPress = null;
        suppressAlbumClick = true;
        suppressAlbumPointerId = press.pointerId;
        window.setTimeout(() => {
          if (suppressAlbumPointerId === press.pointerId) {
            suppressAlbumClick = false;
            suppressAlbumPointerId = null;
          }
        }, 800);
        setAlbumSelecting(true);
        if (!state.selected.has(card.dataset.select)) toggleAlbumCardSelection(card);
        if (navigator.vibrate) try { navigator.vibrate(12); } catch (e) { /* ignore */ }
      }, 520);
      albumPress = press;
    });
    ui.albumGrid.addEventListener("contextmenu", (event) => {
      const card = event.target.closest(".album-card");
      if (!card) return;
      event.preventDefault();
      if (albumPress) {
        window.clearTimeout(albumPress.timer);
        albumPress = null;
      }
      setAlbumSelecting(true);
      if (!state.selected.has(card.dataset.select)) toggleAlbumCardSelection(card);
    });
  }
  document.addEventListener("pointermove", (event) => {
    if (!albumPress || event.pointerId !== albumPress.pointerId) return;
    if (Math.hypot(event.clientX - albumPress.x, event.clientY - albumPress.y) > 14) {
      window.clearTimeout(albumPress.timer);
      albumPress = null;
    }
  });
  for (const eventName of ["pointerup", "pointercancel"]) {
    document.addEventListener(eventName, (event) => {
      if (albumPress && event.pointerId === albumPress.pointerId) {
        window.clearTimeout(albumPress.timer);
        albumPress = null;
      }
    });
  }
  if (ui.sortSelect) {
    ui.sortSelect.value = state.sortBy;
    ui.sortSelect.addEventListener("change", () => {
      state.sortBy = ui.sortSelect.value || "type";
      state.sortDir = state.sortBy === "date" || state.sortBy === "size" ? -1 : 1;
      applySortAndRender();
    });
  }
  if (ui.typeFilterSelect) {
    ui.typeFilterSelect.value = state.typeFilter;
    ui.typeFilterSelect.addEventListener("change", () => {
      const next = ui.typeFilterSelect.value || "";
      if (state.albumMode && next !== "圖片") {
        // Leaving image filter exits album mode back to list view.
        state.albumMode = false;
        state.albumSelecting = false;
        document.body.classList.remove("album-mode", "album-selecting");
        if (ui.albumModeButton) {
          ui.albumModeButton.classList.remove("active");
          ui.albumModeButton.setAttribute("aria-pressed", "false");
        }
      }
      state.typeFilter = next;
      state.selected.clear();
      // Type filter used to only hide rows in the current page, so audio/video
      // files outside the loaded folder never appeared. When a type maps to a
      // search keyword and the user has not typed a query, search from root.
      const typeQuery = typeFilterSearchQuery(state.typeFilter);
      if (typeQuery && !String(state.search || "").trim()) {
        state.folderId = "root";
        state.folderName = "";
        state.breadcrumbs = [];
        updateBreadcrumbs();
      }
      updateHeader();
      updateSelection();
      loadFiles();
    });
  }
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
  let searchComposing = false;
  ui.search.addEventListener("compositionstart", () => { searchComposing = true; });
  ui.search.addEventListener("compositionend", () => {
    searchComposing = false;
    ui.search.dispatchEvent(new Event("input"));
  });
  ui.search.addEventListener("input", (event) => {
    // 注音／拼音／倉頡輸入選字中不要送出搜尋，否則會用「ㄅㄠ」之類的半成品去查。
    if (searchComposing || (event && event.isComposing)) return;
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
    const item = state.items.find((entry) => entry.id === row.dataset.id && entry.accountId === row.dataset.accountId);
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
    stopPreviewMedia();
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

  document.addEventListener("keydown", (event) => {
    if (!ui.preview || !ui.preview.open) return;
    if (event.key === "ArrowLeft") {
      if (previewAdjacentImage(-1)) event.preventDefault();
    } else if (event.key === "ArrowRight") {
      if (previewAdjacentImage(1)) event.preventDefault();
    }
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((error) => console.error("Service worker registration failed:", error));
  }
  const authError = new URLSearchParams(window.location.search).get("authError");
  if (authError) {
    toast("帳戶連結失敗，請檢查 OAuth 設定後再試。", true);
    window.history.replaceState({}, document.title, window.location.pathname + window.location.hash);
  }
  if (ui.scrollTop) {
    const updateScrollTopButton = () => {
      const scrolled = window.scrollY > 280 || document.documentElement.scrollTop > 280;
      ui.scrollTop.hidden = !scrolled;
    };
    ui.scrollTop.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    window.addEventListener("scroll", updateScrollTopButton, { passive: true });
    updateScrollTopButton();
  }
  updateHeader();
  updateBreadcrumbs();
  refreshSession();

  function isFileDrag(event) {
    return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes("Files"));
  }
})();
