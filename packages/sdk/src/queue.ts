import type { SendResult } from "./transport.js";
import type { StorageAdapter } from "./types.js";
import { randomId, backoff, byteLength, unref, within } from "./util.js";

const LOAD_TIMEOUT_MS = 4_000;
import { readJson, type Writer } from "./storage.js";

export interface QueueOptions<T extends { id: string }> {
  storage: StorageAdapter;
  writer: Writer;
  /** Clave de la cola persistida. */
  key: string;
  /** Clave para escrituras de emergencia antes de cargar (crash al arrancar). */
  emergencyKey: string;
  maxItems: number;
  batchSize: number;
  flushDelayMs: number;
  persistDelayMs: number;
  retryBaseMs: number;
  retryMaxMs: number;
  /** `fetch` con keepalive rechaza cuerpos de más de 64 KiB: se deja margen. */
  keepaliveMaxBytes: number;
  send: (batch: T[], keepalive: boolean) => Promise<SendResult>;
  /** Al desbordar se descarta primero el elemento más antiguo de menor prioridad. */
  priority?: (item: T) => number;
  /** Se aplica a los elementos restaurados del disco (p. ej. completar el sessionId). */
  restore?: (item: T) => T | null;
  log: (...args: unknown[]) => void;
  /** Milliseconds during which the server asked not to be sent anything, or 0. */
  holdMs?: () => number;
}

/**
 * Cola persistente con envío en lotes:
 *  - sobrevive a reinicios (se guarda agrupando escrituras) y a crashes (`push(…, { urgent })`)
 *  - un solo envío a la vez; lo que llega durante el envío va en el siguiente lote
 *  - reintentos con backoff exponencial y jitter
 *  - un 400/413/422 se reintenta elemento a elemento para descartar solo los inválidos
 */
export class PersistentQueue<T extends { id: string }> {
  private items: T[] = [];
  private blocks: { key: string; items: T[] }[] = [];
  private generation = 0;
  private incompleteRead = false;
  // The previous run's emergency copy. Its read starts in the constructor, before any write, and every
  // emergency write carries what it returned: an unread copy may hold the crash that ended that run.
  private emergencyRead: Promise<void>;
  private emergencyKnown = false;
  private emergencyFound = false;
  /** Items of the emergency copy read before `load`, which merges them. */
  private carry: T[] = [];
  /** The emergency key was written before its read answered, so the disk copy may lack the old items. */
  private clobbered = false;
  private sending = new Set<T>();
  private loaded = false;
  private wroteEmergency = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private inflight: Promise<void> | null = null;
  private closed = false;
  private paused = false;

  private readonly o: QueueOptions<T>;
  constructor(o: QueueOptions<T>) {
    this.o = o;
    this.emergencyRead = this.readEmergency();
  }

  get size(): number {
    return this.items.length;
  }

  snapshot(): readonly T[] {
    return this.items;
  }

  private loading: Promise<void> | null = null;

  /** Mezcla lo guardado en disco con lo que llegó antes de cargar. Nunca falla. */
  load(): Promise<void> {
    this.loading ??= this.doLoad();
    return this.loading;
  }

  /**
   * Reads the saved index. `ok` is false when storage threw or did not answer in time: that is not an
   * empty queue, and treating it as one would overwrite the index and lose the previous run's events.
   */
  private readIndex(): Promise<{ ok: boolean; value: unknown }> {
    const read = Promise.resolve()
      .then(() => this.o.storage.getItem(this.o.key))
      .then((raw) => {
        try {
          return { ok: true, value: raw ? (JSON.parse(raw) as unknown) : null };
        } catch {
          // Unreadable JSON cannot be recovered on a later attempt either: start a fresh index.
          return { ok: true, value: null };
        }
      });
    return within(read, LOAD_TIMEOUT_MS, { ok: false, value: null });
  }

  private async doLoad(): Promise<void> {
    // A slow emergency read does not block the queue: `acceptEmergency` merges it when it answers.
    const [index] = await Promise.all([this.readIndex(), within(this.emergencyRead, LOAD_TIMEOUT_MS, undefined)]);
    // Keep the old index and its blocks untouched for the next run; this run persists to the emergency key.
    if (!index.ok) this.incompleteRead = true;
    const stored = index.value;
    let saved: T[] = Array.isArray(stored) ? stored : [];
    const manifest = (stored as { blocks?: unknown } | null)?.blocks;
    if (Array.isArray(manifest)) {
      const keys = manifest
        .filter((k): k is string => typeof k === "string" && k.startsWith(this.o.key + ":"))
        .slice(0, this.o.maxItems);
      this.blocks = await Promise.all(
        keys.map(async (key) => {
          const data = await within(readJson(this.o.storage, key), LOAD_TIMEOUT_MS, null);
          if (!Array.isArray(data)) this.incompleteRead = true;
          return { key, items: Array.isArray(data) ? (data as T[]) : [] };
        }),
      );
      saved = this.blocks.flatMap((b) => b.items);
    }
    const restored = [...saved, ...this.carry];
    this.carry = [];
    const fresh = this.merge(restored);
    this.loaded = true;
    if (this.emergencyFound) this.wroteEmergency = true;
    if (restored.length > 0 || this.items.length > 0) void this.persist();
    if (this.items.length > 0) this.schedule(fresh.length > 0 ? 0 : this.o.flushDelayMs);
  }

  /** Adds items read back from disk that are not queued yet, through `restore`. Returns the ones added. */
  private merge(restored: T[]): T[] {
    const seen = new Set(this.items.map((e) => e.id));
    const fresh: T[] = [];
    for (const raw of restored) {
      if (!raw || typeof raw.id !== "string" || seen.has(raw.id)) continue;
      seen.add(raw.id);
      const item = this.o.restore ? this.o.restore(raw) : raw;
      if (item) fresh.push(item);
    }
    this.items = [...fresh, ...this.items];
    this.trim();
    return fresh;
  }

  /**
   * Starts reading the emergency copy. Synchronous storage answers at once; asynchronous storage that runs
   * requests in order (AsyncStorage) answers with the copy from before this run's writes.
   */
  private readEmergency(): Promise<void> {
    let raw: string | null | Promise<string | null>;
    try {
      raw = this.o.storage.getItem(this.o.emergencyKey);
    } catch {
      raw = null;
    }
    if (typeof (raw as Promise<unknown> | null)?.then !== "function") {
      this.acceptEmergency(raw as string | null);
      return Promise.resolve();
    }
    return (raw as Promise<string | null>).then(
      (value) => this.acceptEmergency(value),
      // A read that fails cannot be recovered through this storage either: there is nothing to keep.
      () => this.acceptEmergency(null),
    );
  }

  private acceptEmergency(raw: string | null): void {
    let parsed: unknown;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    const found = Array.isArray(parsed) ? (parsed as T[]) : [];
    const rewrite = this.clobbered;
    this.emergencyKnown = true;
    this.emergencyFound = Array.isArray(parsed);
    this.clobbered = false;
    if (this.loaded && !this.closed) {
      if (!this.emergencyFound && !rewrite) return;
      // The read missed the load timeout: queue what it found now, put back on disk what an earlier write
      // replaced, and keep a persist that snapshotted before this merge from removing the copy.
      const fresh = this.merge(found);
      this.generation++;
      this.wroteEmergency = true;
      this.writeEmergency();
      void this.persist();
      if (fresh.length > 0) this.schedule(0);
      return;
    }
    // Before load (or after close), `load` merges the items; a replaced copy is put back on disk now.
    this.carry = found;
    if (rewrite) this.writeEmergency();
  }

  /** Synchronous write of the emergency copy, which keeps what an earlier run left there and was not loaded yet. */
  private writeEmergency(): void {
    if (!this.emergencyKnown) this.clobbered = true;
    const seen = new Set<string>();
    const copy = [...this.carry, ...this.items].filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
    this.o.writer.now(this.o.emergencyKey, copy);
  }

  push(item: T, opts: { urgent?: boolean } = {}): void {
    if (this.closed) return;
    this.items.push(item);
    this.trim();
    if (opts.urgent) {
      this.persistNow();
      void this.flush();
      return;
    }
    this.schedulePersist();
    if (!this.paused && !this.inflight && !this.retries && this.items.length >= this.o.batchSize) {
      this.clearFlushTimer();
      this.schedule(0);
    } else this.schedule();
  }

  /** Modifica en memoria los elementos que cumplan `match` (p. ej. asignar sessionId). */
  patch(fn: (item: T) => T): void {
    this.items = this.items.map((item) => (this.sending.has(item) ? item : fn(item)));
  }

  /** Borra (memoria y disco) los elementos que cumplan `match`; sin argumento, todos. */
  clear(match: (item: T) => boolean = () => true): void {
    this.items = this.items.filter((item) => !match(item));
    this.carry = this.carry.filter((item) => !match(item));
    if (this.wroteEmergency) this.writeEmergency();
    if (this.items.length === 0) {
      this.retries = 0;
      this.clearFlushTimer();
    }
    void this.persist();
  }

  /** Mientras está en pausa no envía (sigue aceptando y guardando). */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused && this.items.length > 0) this.schedule();
  }

  flush(keepalive = false): Promise<void> {
    this.clearFlushTimer();
    if (this.closed || this.paused) {
      if (!this.closed && !keepalive) return this.persist();
      if (keepalive && !this.closed) this.persistNow();
      return Promise.resolve();
    }
    const hold = this.holdMs();
    if (!this.inflight && hold) {
      if (keepalive) this.persistNow();
      // The remainder is passed on: it may run out before `schedule` reads it again.
      if (this.items.length > 0) this.schedule(hold);
      return keepalive ? Promise.resolve() : this.persist();
    }
    // Al cerrar la página no se espera a nada: se guarda ya y se envía lo que no esté en vuelo.
    if (keepalive) {
      this.persistNow();
      if (!this.loaded) return Promise.resolve();
      return this.sendAll(true).then(() => {
        const left = this.holdMs();
        if (left && this.items.length > 0) this.schedule(left);
        return this.persist();
      });
    }
    if (this.inflight) return this.inflight;
    // Antes de cargar no se envía (los eventos aún no tienen el contexto completo, p. ej. el id
    // anónimo): lo urgente ya está a salvo en disco y se enviará en cuanto cargue.
    if (!this.loading) {
      this.schedule();
      return Promise.resolve();
    }
    const run = (async () => {
      await this.loading;
      const done = await this.sendAll(false);
      await this.persist();
      // Throttled: wait what the server asked, without growing the backoff. `schedule` uses that time.
      const left = this.holdMs();
      if (left) {
        this.clearFlushTimer();
        if (this.items.length > 0) this.schedule(left);
        return;
      }
      if (!done) {
        this.retries++;
        this.clearFlushTimer();
        this.schedule(backoff(this.retries, this.o.retryBaseMs, this.o.retryMaxMs));
        return;
      }
      this.retries = 0;
      if (this.items.length > 0) this.schedule();
    })().finally(() => {
      this.inflight = null;
    });
    this.inflight = run;
    return run;
  }

  close(): void {
    if (this.closed) return;
    if (this.persistTimer) void this.persist();
    this.closed = true;
    this.clearFlushTimer();
  }

  // ───────── internos ─────────

  private trim(): void {
    const { maxItems, priority } = this.o;
    while (this.items.length > maxItems) {
      let drop = 0;
      if (priority) {
        let lowest = Number.POSITIVE_INFINITY;
        this.items.forEach((item, i) => {
          const p = priority(item);
          if (p < lowest && !this.sending.has(item)) {
            lowest = p;
            drop = i;
          }
        });
      }
      this.items.splice(drop, 1);
    }
  }

  /** Hasta cargar, escribir la cola sobrescribiría la guardada: `load` persiste al final. */
  private persist(): Promise<void> {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    if (!this.loaded) return Promise.resolve();
    if (this.incompleteRead) {
      // El índice anterior es la única referencia a bloques temporalmente inaccesibles.
      // Nothing urgent is pending here: until the emergency read answers (and writes the copy itself),
      // writing would replace a copy this run has not read.
      if (this.emergencyKnown) this.writeEmergency();
      return Promise.resolve();
    }
    const { storage, key, writer } = this.o;
    return writer.enqueue(key, async () => {
      const generation = this.generation;
      const snapshot = this.items.slice();
      const next: typeof this.blocks = [];
      const width = 25;
      for (let i = 0; i < snapshot.length; i += width) {
        const items = snapshot.slice(i, i + width);
        const old = this.blocks.find((b) => b.items.length === items.length && items.every((v, j) => v === b.items[j]));
        if (old) {
          next.push(old);
          continue;
        }
        const block = { key: key + ":" + randomId(), items };
        await storage.setItem(block.key, JSON.stringify(items));
        next.push(block);
      }
      const remove = (k: string) => (storage.removeItem ? storage.removeItem(k) : storage.setItem(k, ""));
      if (generation !== this.generation) {
        for (const b of next) if (!this.blocks.includes(b)) await remove(b.key);
        return;
      }
      // Publicar el índice sólo después de escribir todos sus bloques.
      await storage.setItem(key, JSON.stringify({ blocks: next.map((b) => b.key) }));
      const prev = this.blocks;
      this.blocks = next;
      for (const b of prev) if (!next.includes(b)) await remove(b.key);
      // An emergency copy that was never read may hold items this index lacks.
      if (generation === this.generation && this.wroteEmergency && this.emergencyKnown) {
        this.wroteEmergency = false;
        await remove(this.o.emergencyKey);
      }
    });
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = unref(
      setTimeout(() => {
        this.persistTimer = null;
        void this.persist();
      }, this.o.persistDelayMs),
    );
  }

  /** Escritura síncrona: un crash puede matar el proceso en cuanto vuelve el handler. */
  private persistNow(): void {
    this.generation++;
    this.wroteEmergency = true;
    this.writeEmergency();
    if (this.loaded) void this.persist();
  }

  private holdMs(): number {
    return this.o.holdMs?.() ?? 0;
  }

  private schedule(delay = this.o.flushDelayMs): void {
    if (this.flushTimer || this.closed || this.paused) return;
    const wait = this.holdMs() || delay;
    this.flushTimer = unref(
      setTimeout(() => {
        this.flushTimer = null;
        void this.flush();
      }, wait),
    );
  }

  private clearFlushTimer(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private nextBatch(pending: Set<T>, keepalive: boolean): T[] {
    const candidates = this.items.filter((e) => pending.has(e) && !this.sending.has(e)).slice(0, this.o.batchSize);
    if (!keepalive) return candidates;
    let size = 0;
    const overflow = candidates.findIndex((item) => {
      size += byteLength(JSON.stringify(item)) + 1;
      return size > this.o.keepaliveMaxBytes;
    });
    return overflow === -1 ? candidates : candidates.slice(0, Math.max(overflow, 1));
  }

  private forget(sent: T[]): void {
    const done = new Set(sent);
    this.items = this.items.filter((e) => !done.has(e));
  }

  private async post(batch: T[], keepalive: boolean): Promise<SendResult> {
    for (const e of batch) this.sending.add(e);
    try {
      return await this.o.send(batch, keepalive);
    } catch (e) {
      this.o.log("send failed, retrying later", e);
      return "retry";
    } finally {
      for (const e of batch) this.sending.delete(e);
    }
  }

  /** Devuelve false si toca reintentar más tarde. */
  private async sendAll(keepalive: boolean): Promise<boolean> {
    const pending = new Set(this.items);
    const active = () => !this.closed && !this.paused;
    while (active()) {
      // Another queue may have been throttled meanwhile.
      if (this.holdMs()) return false;
      const batch = this.nextBatch(pending, keepalive);
      if (batch.length === 0) return true;
      for (const e of batch) pending.delete(e);
      const result = await this.post(batch, keepalive);
      if (result === "retry") return false;
      if (result !== "invalid" || batch.length === 1) {
        if (result !== "sent") this.o.log(`server rejected ${batch.length} event(s), dropping them`);
        this.forget(batch);
        continue;
      }
      for (const item of batch) {
        if (!active()) return true;
        // A keepalive flush may already be sending it: one post per event at a time.
        if (!this.items.includes(item) || this.sending.has(item)) continue;
        if ((await this.post([item], keepalive)) === "retry") return false;
        this.forget([item]);
      }
    }
    return true;
  }
}
