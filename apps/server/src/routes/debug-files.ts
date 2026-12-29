import { Effect } from "effect";
import { z } from "zod";
import { json as toJson } from "../db.ts";
import { isDsym, parseElf, parseMachO, parseR8 } from "../native.ts";
import type { Services } from "../services.ts";
import { json, noContent } from "./http.ts";
import type { Router } from "./router.ts";

/** JavaScript source maps and native debug files, uploaded from CI with the sourcemaps scope. */
export const debugFileRoutes = ({ add, requireApp, scoped }: Router, { db, symbols }: Services) => {
  add(
    "PUT",
    "/api/apps/:appId/maps",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const schema = z.object({
          release: z.string().min(1),
          platform: z.string().min(1),
          file: z.string().regex(/^[^/]+$/),
          map: z.object({
            version: z.literal(3),
            sources: z.array(z.string()),
            names: z.array(z.string()).default([]),
            mappings: z.string(),
            sourceRoot: z.string().optional(),
          }),
        });
        const result = schema.safeParse((yield* c.body) ?? null);
        if (!result.success) return json({ error: "A flat v3 source map is required" }, 400);
        const { release, platform, file, map } = result.data;
        db.prepare("INSERT OR REPLACE INTO source_maps VALUES (?,?,?,?,?)").run(a.id, release, platform, file, toJson(map));
        c.audit.details = { release, platform, file };
        return noContent();
      }),
    { limit: 25_000_000, guard: "sourcemaps", audit: "sourcemap.upload", stores: true },
  );

  scoped("debug-files", (_c, a) => json({ files: symbols.list(a.id), toolchain: symbols.toolchain }));

  // Debug files come from CI with the sourcemaps scope, like JavaScript source maps.
  const debugName = z.string().trim().min(1).max(200);
  const buildPart = z.string().trim().min(1).max(80);

  add(
    "PUT",
    "/api/apps/:appId/debug-files/r8",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const release = buildPart.safeParse(c.query("release"));
        const build = buildPart.safeParse(c.query("build"));
        if (!release.success || !build.success)
          return json({ error: "release and build must name the exact app version and build number" }, 400);
        const bytes = yield* c.bytes;
        const mapping = parseR8(new TextDecoder().decode(bytes));
        if (!mapping) return json({ error: "An R8 or ProGuard mapping file is required" }, 400);
        const id = symbols.save(a.id, {
          kind: "r8",
          name: debugName.safeParse(c.query("name")).data ?? "mapping.txt",
          release: release.data,
          build: build.data,
          mapId: mapping.mapId,
          payload: bytes,
        });
        c.audit.details = { kind: "r8", release: release.data, build: build.data };
        c.audit.target = id;
        return json({ files: [{ id, kind: "r8", release: release.data, build: build.data, mapId: mapping.mapId }] });
      }),
    { limit: 200_000_000, guard: "sourcemaps", audit: "debugfile.upload", stores: true },
  );

  add(
    "PUT",
    "/api/apps/:appId/debug-files/dsym",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const slices = parseMachO(yield* c.bytes);
        if (slices.length === 0 || !slices.every(isDsym))
          return json({ error: "A DWARF file from a .dSYM bundle (Contents/Resources/DWARF) is required" }, 400);
        const name = debugName.safeParse(c.query("name")).data ?? "dSYM";
        // Each architecture slice has its own UUID, so it is stored and matched on its own.
        const files = slices.map((slice) => ({
          id: symbols.save(a.id, {
            kind: "dsym",
            name,
            uuid: slice.uuid,
            arch: slice.arch,
            textVmaddr: slice.textVmaddr,
            payload: slice.bytes,
          }),
          kind: "dsym",
          uuid: slice.uuid,
          arch: slice.arch,
        }));
        c.audit.details = { kind: "dsym", name, uuids: files.map((f) => f.uuid) };
        return json({ files });
      }),
    { limit: 500_000_000, guard: "sourcemaps", audit: "debugfile.upload", stores: true },
  );

  add(
    "PUT",
    "/api/apps/:appId/debug-files/elf",
    (c) =>
      Effect.gen(function* () {
        const a = requireApp(c);
        if (!a) return json({ error: "not found" }, 404);
        const bytes = yield* c.bytes;
        const file = parseElf(bytes);
        if (!file)
          return json(
            { error: "An ELF file with a GNU build ID is required: an unstripped .so library or a Flutter .symbols file" },
            400,
          );
        const name = debugName.safeParse(c.query("name")).data ?? "library.so";
        const id = symbols.save(a.id, { kind: "elf", name, uuid: file.buildId, arch: file.arch, payload: bytes });
        c.audit.details = { kind: "elf", name, buildId: file.buildId };
        c.audit.target = id;
        return json({ files: [{ id, kind: "elf", buildId: file.buildId, arch: file.arch, debugInfo: file.debugInfo }] });
      }),
    { limit: 500_000_000, guard: "sourcemaps", audit: "debugfile.upload", stores: true },
  );

  add(
    "DELETE",
    "/api/apps/:appId/debug-files/:id",
    (c) => {
      const a = requireApp(c);
      if (!a) return json({ error: "not found" }, 404);
      const removed = symbols.remove(a.id, c.param("id"));
      if (!removed) return json({ error: "not found" }, 404);
      c.audit.details = Object.fromEntries(Object.entries(removed).filter(([, v]) => v !== null));
      return noContent();
    },
    { guard: "sourcemaps", audit: "debugfile.delete" },
  );
};
