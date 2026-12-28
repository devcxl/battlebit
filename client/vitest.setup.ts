import '@testing-library/jest-dom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModelCatalog } from './src/models/catalog';
import { setDefaultModelCatalogForTests } from './src/models/default-catalog';

const clientDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(clientDir, 'public');
const bakedModelsPath = path.resolve(clientDir, '../shared/models/baked/models.baked.json');

// Preload the baked model catalog synchronously for unit tests; production
// clients fetch the compact gzip asset on demand instead.
const bakedModels = JSON.parse(fs.readFileSync(bakedModelsPath, 'utf8'));
setDefaultModelCatalogForTests(createModelCatalog(bakedModels));


function ensureLocalStorage(): void {
  let existing: Storage | undefined;
  try {
    existing = globalThis.localStorage;
  } catch {
    existing = undefined;
  }
  if (existing) return;
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  }
}

ensureLocalStorage();

const originalFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

// Compact map/model assets live in client/public after `build-client-data`.
// Serve them from disk for unit tests so loaders exercise the same fetch +
// DecompressionStream + binary decode paths as production.
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.pathname
        : input.url;
  if (url.startsWith('/maps/') || url.startsWith('/models/')) {
    const relative = decodeURIComponent(url.split('?')[0].replace(/^\/+/, ''));
    const filePath = path.join(publicDir, relative);
    if (!filePath.startsWith(publicDir + path.sep) || !fs.existsSync(filePath)) {
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    }
    const bytes = fs.readFileSync(filePath);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { 'content-length': String(bytes.length) },
    });
  }
  if (/^https?:/.test(url) && originalFetch) {
    return originalFetch(input as RequestInfo, init);
  }
  return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
}) as typeof fetch;

beforeEach(() => {
  try {
    globalThis.localStorage?.clear();
  } catch {
    // localStorage may be unavailable in some environments.
  }
});
