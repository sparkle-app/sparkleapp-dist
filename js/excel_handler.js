/**
 * Sparkle Client-Side Excel Handler
 * HTML5 FileReader (readAsArrayBuffer -> Uint8Array) and dataset management.
 */

import { runWasmAnalytics } from './wasm_loader.js?v=3.58.28';

let currentDatasetBundle = null;
let currentFileName = '';

export function getCurrentDataset() {
  return currentDatasetBundle;
}

export function getCurrentFileName() {
  return currentFileName;
}

export function setCurrentDataset(bundle, fileName = '') {
  currentDatasetBundle = bundle;
  if (!bundle) {
    currentFileName = '';
  } else if (fileName) {
    currentFileName = fileName;
  }
}

/**
 * Read File object as Uint8Array
 */
export function readFileAsUint8Array(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const buffer = e.target.result;
      resolve(new Uint8Array(buffer));
    };
    reader.onerror = (err) => reject(err);
    reader.readAsArrayBuffer(file);
  });
}

const sampleBytesCache = new Map();

/**
 * Fetch a local sample Excel file as Uint8Array (deduplicated & cached in memory)
 */
export function fetchSampleAsUint8Array(url) {
  if (sampleBytesCache.has(url)) return sampleBytesCache.get(url);
  const pending = (async () => {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch ${url}`);
    const buffer = await resp.arrayBuffer();
    return new Uint8Array(buffer);
  })().catch((err) => {
    sampleBytesCache.delete(url);
    throw err;
  });
  sampleBytesCache.set(url, pending);
  return pending;
}

/**
 * Fetch precomputed demo JSON (for fallback demonstration only)
 */
export async function fetchPrecomputedDemo(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Failed to fetch ${url}`);
  return await resp.json();
}

/**
 * Process Excel file: strictly runs Wasm analytics on bytes
 * @param {Uint8Array} bytes 
 * @param {string} fileName 
 * @param {object} [options] 
 */
export async function processExcelData(bytes, fileName, options = {}) {
  currentFileName = fileName;

  // Real in-memory parsing via WebAssembly calamine crate
  const resultBundle = await runWasmAnalytics(bytes, options.topCategories || 2);
  if (!resultBundle) {
    throw new Error('WebAssembly не смог рассчитать аналитику для переданного файла.');
  }

  currentDatasetBundle = resultBundle;
  window.dispatchEvent(new CustomEvent('sparkle:data_ready', {
    detail: { bundle: resultBundle, fileName }
  }));

  return resultBundle;
}
