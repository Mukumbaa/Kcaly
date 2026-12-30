import { exportSnapshot, mergeSnapshot, getMeta, updateMeta } from "./storage.js";
import { getLocalDateStr } from "./utils.js";

const IDB_NAME = "macrotrack_fs_v1";
const IDB_STORE = "handles";
const HANDLE_KEY = "sync_dir_handle";
const SYNC_FILENAME = "macrotrack-db.json";

let dirHandle = null;
let status = "disconnected"; // disconnected | pending | ok | syncing | error
let onStatusChange = null;
let onDataMerged = null;
let debounceTimer = null;
let isWriting = false;
let needsRewrite = false;

export function isFolderSyncSupported() {
  return typeof window.showDirectoryPicker === "function";
}

export function setSyncCallbacks({ onStatus, onMerged }) {
  onStatusChange = onStatus;
  onDataMerged = onMerged;
}

export function getSyncState() {
  const meta = getMeta();
  return {
    supported: isFolderSyncSupported(),
    status,
    folderName: dirHandle ? dirHandle.name : "",
    autoSyncEnabled: meta.autoSyncEnabled,
    lastSyncAt: meta.lastSyncAt
  };
}

function emitStatus(nextStatus) {
  status = nextStatus;
  if (typeof onStatusChange === "function") {
    onStatusChange(getSyncState());
  }
}

// IndexedDB minimale per salvare il FileSystemDirectoryHandle
function openIdb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("No IndexedDB"));
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveStoredHandle(handle) {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(handle, HANDLE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadStoredHandle() {
  try {
    const db = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (_) {
    return null;
  }
}

async function clearStoredHandle() {
  try {
    const db = await openIdb();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch (_) {}
}

async function readFileFromDir(handle) {
  try {
    const fileHandle = await handle.getFileHandle(SYNC_FILENAME, { create: false });
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch (err) {
    if (err && err.name === "NotFoundError") return null;
    throw err;
  }
}

async function writeFileToDir(handle) {
  const fileHandle = await handle.getFileHandle(SYNC_FILENAME, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(exportSnapshot(), null, 2));
  await writable.close();
  updateMeta({ lastSyncAt: new Date().toISOString() });
}

export async function initPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persisted === "function") {
      const already = await navigator.storage.persisted();
      if (already) return true;
      if (typeof navigator.storage.persist === "function") {
        return await navigator.storage.persist();
      }
    }
  } catch (_) {}
  return false;
}

// Auto-import opzionale da ./data/db.json nel repository GitHub
export async function checkRepoSeedDb() {
  if (!navigator.onLine) return false;
  try {
    const res = await fetch(`./data/db.json?ts=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data || typeof data !== "object") return false;
    const hasFoods = data.foods && Object.keys(data.foods).length > 0;
    const hasLogs = data.logs && Object.keys(data.logs).length > 0;
    if (!hasFoods && !hasLogs) return false;

    const { changed } = mergeSnapshot(data);
    if (changed && typeof onDataMerged === "function") {
      onDataMerged();
    }
    return changed;
  } catch (_) {
    return false;
  }
}

export async function initFolderSync() {
  if (!isFolderSyncSupported()) {
    emitStatus("disconnected");
    return;
  }

  dirHandle = await loadStoredHandle();
  if (!dirHandle) {
    emitStatus("disconnected");
    return;
  }

  try {
    const perm = await dirHandle.queryPermission({ mode: "readwrite" });
    if (perm === "granted") {
      await syncNow({ silent: true });
    } else {
      emitStatus("pending");
    }
  } catch (_) {
    emitStatus("pending");
  }
}

export async function connectFolder() {
  if (!isFolderSyncSupported()) {
    throw new Error("UNSUPPORTED");
  }
  const handle = await window.showDirectoryPicker({ mode: "readwrite" });
  dirHandle = handle;
  await saveStoredHandle(handle);
  updateMeta({ autoSyncEnabled: true });
  return await syncNow();
}

export async function resumeFolderPermission() {
  if (!dirHandle) return false;
  const perm = await dirHandle.requestPermission({ mode: "readwrite" });
  if (perm === "granted") {
    await syncNow();
    return true;
  }
  emitStatus("pending");
  return false;
}

export async function disconnectFolder() {
  clearTimeout(debounceTimer);
  dirHandle = null;
  await clearStoredHandle();
  emitStatus("disconnected");
}

export function setAutoSyncEnabled(enabled) {
  updateMeta({ autoSyncEnabled: Boolean(enabled) });
  emitStatus(status);
}

export async function syncNow({ silent = false } = {}) {
  if (!dirHandle) {
    emitStatus("disconnected");
    return { ok: false };
  }

  try {
    const perm = await dirHandle.queryPermission({ mode: "readwrite" });
    if (perm !== "granted") {
      if (silent) {
        emitStatus("pending");
        return { ok: false, pending: true };
      }
      const req = await dirHandle.requestPermission({ mode: "readwrite" });
      if (req !== "granted") {
        emitStatus("pending");
        return { ok: false, pending: true };
      }
    }

    emitStatus("syncing");
    const remoteData = await readFileFromDir(dirHandle);
    let mergedChanged = false;
    if (remoteData) {
      const res = mergeSnapshot(remoteData);
      mergedChanged = res.changed;
    }

    await writeFileToDir(dirHandle);
    emitStatus("ok");

    if (mergedChanged && typeof onDataMerged === "function") {
      onDataMerged();
    }
    return { ok: true, mergedChanged };
  } catch (_) {
    emitStatus("error");
    return { ok: false };
  }
}

export function scheduleAutoSync() {
  const meta = getMeta();
  if (!dirHandle || !meta.autoSyncEnabled) return;

  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    if (isWriting) {
      needsRewrite = true;
      return;
    }
    try {
      const perm = await dirHandle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") {
        emitStatus("pending");
        return;
      }
      isWriting = true;
      emitStatus("syncing");
      do {
        needsRewrite = false;
        await writeFileToDir(dirHandle);
      } while (needsRewrite);
      emitStatus("ok");
    } catch (_) {
      emitStatus("error");
    } finally {
      isWriting = false;
    }
  }, 550);
}

export function downloadManualBackup() {
  const blob = new Blob([JSON.stringify(exportSnapshot(), null, 2)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `macrotrack-backup-${getLocalDateStr()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function importManualBackup(file) {
  const text = await file.text();
  const data = JSON.parse(text);
  const { changed } = mergeSnapshot(data);
  if (typeof onDataMerged === "function") onDataMerged();
  scheduleAutoSync();
  return changed;
}