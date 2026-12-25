/**
 * Sparkle WebAssembly Module Loader
 * Handles dynamic import of wasm_core bindings with strict contract validation.
 */

let wasmEngine = null;
let isWasmLoaded = false;
let wasmInitPromise = null;

export async function initWasmEngine() {
  if (wasmInitPromise) return wasmInitPromise;

  wasmInitPromise = (async () => {
    // Relative paths from /js/wasm_loader.js to wasm distribution
    const candidatePaths = [
      '../pkg/wasm_core.js?v=3.58.28',
      './pkg/wasm_core.js?v=3.58.28'
    ];

    for (const path of candidatePaths) {
      try {
        const module = await import(path);
        
        // 1. Initialize wasm memory (bust cache in sync with wrapper version)
        if (typeof module.default === 'function') {
          const wasmUrl = new URL(path.replace('.js', '_bg.wasm'), import.meta.url);
          await module.default({ module_or_path: wasmUrl });
        }

        // 2. Strict validation of SparkleEngine class
        let engine = null;
        if (typeof module.SparkleEngine === 'function') {
          engine = new module.SparkleEngine();
        } else if (typeof module.analyzeExcel === 'function') {
          engine = module;
        }

        // 3. Verify analyzeExcel function presence
        if (engine && typeof engine.analyzeExcel === 'function') {
          wasmEngine = engine;
          isWasmLoaded = true;
          window.sparkleWasmReady = true;
          window.sparkleEngine = wasmEngine;
          console.log(`[Sparkle Wasm] Successfully initialized SparkleEngine from: ${path}`);
          dispatchWasmStatusEvent(true, path);
          return wasmEngine;
        } else {
          console.warn(`[Sparkle Wasm] Module at ${path} lacks SparkleEngine / analyzeExcel. Skipping.`);
        }
      } catch (err) {
        // Try next candidate path
      }
    }

    console.error('[Sparkle Wasm] Critical: Genuine WebAssembly module could not be initialized.');
    isWasmLoaded = false;
    wasmEngine = null;
    window.sparkleWasmReady = false;
    dispatchWasmStatusEvent(false, null);
    return null;
  })();

  return wasmInitPromise;
}

export function isWasmReady() {
  return isWasmLoaded && wasmEngine !== null;
}

export function getWasmEngine() {
  return wasmEngine;
}

export function clearWasmEngineCache() {
  if (!isWasmLoaded || !wasmEngine) return;
  try {
    if (typeof wasmEngine.clearCache === 'function') {
      wasmEngine.clearCache();
    }
  } catch (err) {
    console.warn('[Sparkle Wasm] clearCache warning:', err);
  }
}

function dispatchWasmStatusEvent(ready, path) {
  window.dispatchEvent(new CustomEvent('sparkle:wasm_status', {
    detail: { ready, path }
  }));
}

/**
 * High-level wrapper to run Excel analytics via Wasm
 * @param {Uint8Array} fileBytes 
 * @param {number} [topCategories=2] 
 * @returns {Promise<object>} parsed JSON analytics
 */
export async function inspectWasmExcel(fileBytes) {
  if (!isWasmReady()) {
    await initWasmEngine();
  }
  if (!wasmEngine || typeof wasmEngine.inspectExcel !== 'function') {
    throw new Error('WebAssembly модуль не поддерживает предпросмотр колонок Excel.');
  }
  const res = wasmEngine.inspectExcel(fileBytes);
  return typeof res === 'string' ? JSON.parse(res) : res;
}

export async function runWasmAnalyticsWithMap(fileBytes, topCategories = 2, colMap = null) {
  if (!isWasmReady()) {
    await initWasmEngine();
  }
  if (!wasmEngine) {
    throw new Error('WebAssembly модуль недоступен или не скомпилирован.');
  }
  try {
    if (colMap && typeof wasmEngine.analyzeExcelWithMap === 'function') {
      const res = wasmEngine.analyzeExcelWithMap(fileBytes, topCategories, JSON.stringify(colMap));
      return typeof res === 'string' ? JSON.parse(res) : res;
    }
    const res = wasmEngine.analyzeExcel(fileBytes, topCategories);
    return typeof res === 'string' ? JSON.parse(res) : res;
  } catch (err) {
    console.error('[Sparkle Wasm] Analytics calculation error:', err);
    throw err;
  }
}

export async function runWasmAnalytics(fileBytes, topCategories = 2) {
  return runWasmAnalyticsWithMap(fileBytes, topCategories, null);
}

/**
 * High-level wrapper to run Risk Matrix calculation via Wasm
 * @param {Array<object>} risks 
 * @returns {object|null}
 */
export function runWasmRiskMatrix(risks) {
  if (!isWasmReady() || !wasmEngine) return null;
  try {
    if (typeof wasmEngine.calculateRiskMatrix === 'function') {
      const res = wasmEngine.calculateRiskMatrix(JSON.stringify({ risks }));
      return typeof res === 'string' ? JSON.parse(res) : res;
    }
  } catch (err) {
    console.error('[Sparkle Wasm] Risk matrix calculation error:', err);
  }
  return null;
}

/**
 * High-level wrapper to run RICE Prioritization ranking via Wasm
 * @param {Array<object>} initiatives
 * @returns {object|null}
 */
export function runWasmRicePrioritization(initiatives) {
  if (!isWasmReady() || !wasmEngine) return null;
  try {
    if (typeof wasmEngine.calculateRicePrioritization === 'function') {
      const res = wasmEngine.calculateRicePrioritization(JSON.stringify({ initiatives }));
      return typeof res === 'string' ? JSON.parse(res) : res;
    }
  } catch (err) {
    console.error('[Sparkle Wasm] RICE prioritization error:', err);
  }
  return null;
}

/**
 * Fast in-memory VMPC-INO recomputation on cached parsed Excel rows for active Dashboard filters
 * @param {Array<number>|'all'} years
 * @param {Array<string>|'all'} cats
 * @param {Array<string>|'all'} skus
 * @returns {{ ok: boolean, data?: object, error?: string }}
 */
export function runWasmVmpcFiltered(years = 'all', cats = 'all', skus = 'all') {
  if (!isWasmReady() || !wasmEngine || typeof wasmEngine.computeVmpcFiltered !== 'function') {
    return { ok: false, error: 'Wasm-ядро не готово для пересчёта VMPC-INO.' };
  }
  try {
    const yJson = years === 'all' ? 'all' : JSON.stringify(years);
    const cJson = cats === 'all' ? 'all' : JSON.stringify(cats);
    const sJson = skus === 'all' ? 'all' : JSON.stringify(skus);
    const res = wasmEngine.computeVmpcFiltered(yJson, cJson, sJson);
    const parsed = typeof res === 'string' ? JSON.parse(res) : res;
    return { ok: true, data: parsed };
  } catch (err) {
    return { ok: false, error: typeof err === 'string' ? err : (err?.message || String(err)) };
  }
}

/**
 * Run Market Analytics & Price-Pack Architecture (PPA) + What-If handoff in Rust Wasm
 * @param {object} payload { rows, filters }
 * @returns {Promise<object>}
 */
export async function runWasmMarketAnalysis(payload) {
  if (!isWasmReady()) {
    await initWasmEngine();
  }
  if (!wasmEngine || typeof wasmEngine.analyzeMarketJson !== 'function') {
    throw new Error('Wasm-модуль аналитики рынка не загружен.');
  }
  const raw = wasmEngine.analyzeMarketJson(JSON.stringify(payload));
  return typeof raw === 'string' ? JSON.parse(raw) : raw;
}
