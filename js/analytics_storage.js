/**
 * IndexedDB persistence helpers for Analytics / Dashboard active dataset cache.
 */

export const AN_PERSIST_KEY = 'sparkle_an_persist';
const AN_IDB_NAME = 'sparkle_analytics_cache_db';
const AN_IDB_STORE = 'active_dataset';

export function readAnalyticsPersistFlag() {
  try {
    return localStorage.getItem(AN_PERSIST_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeAnalyticsPersistFlag(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(AN_PERSIST_KEY, '1');
    } else {
      localStorage.removeItem(AN_PERSIST_KEY);
    }
  } catch { /* ignore */ }
}

export function openAnalyticsIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен в этом браузере.'));
      return;
    }
    const req = indexedDB.open(AN_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AN_IDB_STORE)) {
        db.createObjectStore(AN_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Не удалось открыть IndexedDB.'));
  });
}

export async function saveAnalyticsRecordToDisk(record) {
  if (!record?.bundle) return;
  try {
    const db = await openAnalyticsIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(AN_IDB_STORE, 'readwrite');
      tx.objectStore(AN_IDB_STORE).put(record, 'current');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch (err) {
    console.warn('[Analytics] Failed to persist dataset in IndexedDB:', err);
  }
}

export async function loadAnalyticsRecordFromDisk() {
  try {
    const db = await openAnalyticsIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AN_IDB_STORE, 'readonly');
      const req = tx.objectStore(AN_IDB_STORE).get('current');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

export async function clearAnalyticsDiskCache() {
  try {
    const db = await openAnalyticsIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(AN_IDB_STORE, 'readwrite');
      tx.objectStore(AN_IDB_STORE).delete('current');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch { /* ignore */ }
}

export const MKT_PERSIST_KEY = 'sparkle_mkt_persist';

export function readMarketPersistFlag() {
  try {
    return localStorage.getItem(MKT_PERSIST_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeMarketPersistFlag(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(MKT_PERSIST_KEY, '1');
    } else {
      localStorage.removeItem(MKT_PERSIST_KEY);
    }
  } catch { /* ignore */ }
}

export async function saveMarketRecordToDisk(record) {
  if (!record?.matrix) return;
  try {
    const db = await openAnalyticsIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(AN_IDB_STORE, 'readwrite');
      tx.objectStore(AN_IDB_STORE).put(record, 'market_current');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch (err) {
    console.warn('[Market] Failed to persist dataset in IndexedDB:', err);
  }
}

export async function loadMarketRecordFromDisk() {
  try {
    const db = await openAnalyticsIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AN_IDB_STORE, 'readonly');
      const req = tx.objectStore(AN_IDB_STORE).get('market_current');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
}

export async function clearMarketDiskCache() {
  try {
    const db = await openAnalyticsIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(AN_IDB_STORE, 'readwrite');
      tx.objectStore(AN_IDB_STORE).delete('market_current');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  } catch { /* ignore */ }
}
