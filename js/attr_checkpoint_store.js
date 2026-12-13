/**
 * Sparkle Attributes Storage & Checkpoints (RAM / IndexedDB)
 * Strictly follows the #attributes RAM | Disk switch:
 * - RAM mode (default): zero disk writes; partial/final results live in memory only.
 * - Disk mode: saves batch checkpoints to IndexedDB for resume after reload,
 *   auto-deletes checkpoints upon completion, and stores only the final table in IndexedDB.
 */

export const ATTR_PERSIST_KEY = 'sparkle_attr_persist';
const ATTR_IDB_NAME = 'sparkle_attributes_db';
const ATTR_IDB_VERSION = 1;
const STORE_CHECKPOINTS = 'checkpoints';
const STORE_RESULT = 'last_result';
const ACTIVE_KEY = 'current';

export function readAttrPersistFlag() {
  try {
    return localStorage.getItem(ATTR_PERSIST_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeAttrPersistFlag(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(ATTR_PERSIST_KEY, '1');
    } else {
      localStorage.removeItem(ATTR_PERSIST_KEY);
    }
  } catch { /* ignore */ }
}

function openAttrIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен в этом браузере.'));
      return;
    }
    const req = indexedDB.open(ATTR_IDB_NAME, ATTR_IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CHECKPOINTS)) {
        db.createObjectStore(STORE_CHECKPOINTS);
      }
      if (!db.objectStoreNames.contains(STORE_RESULT)) {
        db.createObjectStore(STORE_RESULT);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Не удалось открыть IndexedDB.'));
  });
}

async function idbPut(storeName, value) {
  const db = await openAttrIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value, ACTIVE_KEY);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

async function idbGet(storeName) {
  const db = await openAttrIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(ACTIVE_KEY);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function idbDelete(storeName) {
  const db = await openAttrIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(ACTIVE_KEY);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function saveAttrCheckpointToDisk(checkpoint) {
  if (!checkpoint) return;
  try {
    await idbPut(STORE_CHECKPOINTS, { ...checkpoint, updatedAt: Date.now() });
  } catch (err) {
    console.warn('[Attributes] Failed to save checkpoint to IndexedDB:', err);
  }
}

export async function loadAttrCheckpointFromDisk() {
  try {
    return await idbGet(STORE_CHECKPOINTS);
  } catch {
    return null;
  }
}

export async function clearAttrCheckpointFromDisk() {
  try {
    await idbDelete(STORE_CHECKPOINTS);
  } catch { /* ignore */ }
}

export async function saveAttrResultToDisk(resultRecord) {
  if (!resultRecord) return;
  try {
    await idbPut(STORE_RESULT, { ...resultRecord, updatedAt: Date.now() });
  } catch (err) {
    console.warn('[Attributes] Failed to save final result to IndexedDB:', err);
  }
}

export async function loadAttrResultFromDisk() {
  try {
    return await idbGet(STORE_RESULT);
  } catch {
    return null;
  }
}

export async function clearAttrResultFromDisk() {
  try {
    await idbDelete(STORE_RESULT);
  } catch { /* ignore */ }
}

export async function clearAllAttrDiskData() {
  await Promise.all([
    clearAttrCheckpointFromDisk(),
    clearAttrResultFromDisk()
  ]);
}
