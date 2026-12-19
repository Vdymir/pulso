import type { StorageAdapter } from "./types.js";

export function mmkvStorage(store: {
  getString(key: string): string | undefined;
  set(key: string, value: string): unknown;
  remove(key: string): unknown;
}): StorageAdapter {
  return {
    getItem: (key) => store.getString(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.remove(key);
    },
  };
}

export const memoryStorage = (): StorageAdapter => {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
};

export const defaultStorage = (): StorageAdapter => {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) {
      const probe = "__pulso_probe__";
      ls.setItem(probe, "1");
      ls.removeItem(probe);
      return ls;
    }
  } catch {
    // localStorage bloqueado (modo privado, SSR…)
  }
  return memoryStorage();
};

export const readJson = async (storage: StorageAdapter, key: string): Promise<unknown> => {
  try {
    const raw = await storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

/**
 * Escrituras en serie: cada una se ejecuta tras la anterior y con el valor vigente al escribir,
 * así una escritura lenta no pisa a otra más nueva.
 */
export const createWriter = (storage: StorageAdapter, log: (...args: unknown[]) => void) => {
  let chain: Promise<void> = Promise.resolve();
  const enqueue = (key: string, run: () => void | Promise<void>): Promise<void> => {
    chain = chain.then(run).catch((e) => log("no se pudo escribir en el storage", key, e));
    return chain;
  };
  return {
    enqueue,
    json: (key: string, value: () => unknown) => enqueue(key, () => storage.setItem(key, JSON.stringify(value()))),
    raw: (key: string, value: string) => enqueue(key, () => storage.setItem(key, value)),
    remove: (key: string) => enqueue(key, () => (storage.removeItem ? storage.removeItem(key) : storage.setItem(key, ""))),
    /** Escritura inmediata y síncrona cuando el storage lo es (crash fatal: el proceso puede morir ya). */
    now: (key: string, value: unknown) => {
      try {
        const pending = storage.setItem(key, JSON.stringify(value));
        void Promise.resolve(pending).catch(() => undefined);
      } catch (e) {
        log("no se pudo escribir en el storage", key, e);
      }
    },
  };
};

export type Writer = ReturnType<typeof createWriter>;
