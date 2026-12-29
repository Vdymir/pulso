import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sources } from "./guide-list.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

// Materialize the repository guides before Starlight scans its content collection.
export function syncGuides() {
  for (const [locale, index] of [
    ["", 0],
    ["es/", 1],
  ]) {
    const base = locale + "docs/reference/";
    const folder = join(root, "apps/website/src/content/docs", base);
    mkdirSync(folder, { recursive: true });
    for (const [slug, { files, titles, descriptions }] of Object.entries(sources)) {
      const file = files[index];
      const [heading, , , ...lines] = readFileSync(join(root, file), "utf8").split("\n");
      const body = lines.join("\n").replace(/\]\((?!https?:|#)([^)#]+)(#[^)]*)?\)/g, (_, path, hash = "") => {
        const target = resolve("/", dirname(file), path).slice(1);
        const local = Object.entries(sources).find(([, guide]) => guide.files[index] === target);
        const href = local ? "/" + base + local[0] + "/" : "https://github.com/Vdymir/pulso/blob/main/" + target;
        return "](" + href + hash + ")";
      });
      const output = join(folder, slug + ".md");
      const markdown =
        "---\ntitle: " +
        JSON.stringify(heading.slice(2)) +
        "\ndescription: " +
        JSON.stringify(descriptions[index]) +
        "\nhead:\n  - tag: title\n    content: " +
        JSON.stringify(titles[index] + " | Pulso") +
        "\n---\n" +
        body;
      writeFileSync(output, markdown);
    }
  }
}
