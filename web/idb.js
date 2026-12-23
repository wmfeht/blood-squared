// IndexedDB cache for user-supplied Blood asset files.

const DB_NAME = "blood-squared-assets";
const DB_VERSION = 1;
const DB_STORE = "files";

let dbAvailable = true;

export function isIdbAvailable() {
  return dbAvailable;
}

function openAssetDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser context."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: "name" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB."));
  });
}

export async function idbPutFiles(entries) {
  if (!dbAvailable || entries.length === 0) return dbAvailable;
  let db = null;
  try {
    db = await openAssetDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      const store = tx.objectStore(DB_STORE);
      for (const entry of entries) {
        store.put(entry);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB write aborted."));
    });
    return true;
  } catch (err) {
    dbAvailable = false;
    console.warn("IndexedDB write skipped:", err);
    return false;
  } finally {
    if (db) db.close();
  }
}

export async function idbGetAllFiles() {
  if (!dbAvailable) return [];
  let db = null;
  try {
    db = await openAssetDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error("IndexedDB read failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB read aborted."));
    });
  } catch (err) {
    dbAvailable = false;
    console.warn("IndexedDB read skipped:", err);
    return [];
  } finally {
    if (db) db.close();
  }
}

export async function idbClearFiles() {
  if (!dbAvailable) return false;
  let db = null;
  try {
    db = await openAssetDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB clear failed."));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB clear aborted."));
    });
    return true;
  } catch (err) {
    console.warn("IndexedDB clear failed:", err);
    return false;
  } finally {
    if (db) db.close();
  }
}
