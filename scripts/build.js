// Bundles the npm packages plugins use into their vendor folders, because Aurral installs none.
// node-taglib-sharp is LGPL, so it stays a file of its own that anyone can rebuild or replace.
import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const vendors = ["metadata", "organizer"].map((plugin) => path.join(root, plugin, "vendor"));
const [vendor, ...copies] = vendors;
const taglib = path.join(root, "node_modules/node-taglib-sharp");
const { version } = JSON.parse(await readFile(path.join(taglib, "package.json"), "utf8"));

await build({
  stdin: {
    contents: 'import * as taglib from "node-taglib-sharp";\nexport default taglib;\n',
    resolveDir: root,
    sourcefile: "taglib.js",
  },
  outfile: path.join(vendor, "taglib.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "eof",
  minify: true,
  banner: {
    js: [
      `// node-taglib-sharp ${version} and its dependencies, bundled by \`pnpm build\`.`,
      "// Licenses are in NOTICE.md beside this file. Don't edit this file by hand.",
      'import { createRequire } from "node:module";',
      "const require = createRequire(import.meta.url);",
    ].join("\n"),
  },
  logLevel: "warning",
});
await copyFile(path.join(taglib, "LICENSE"), path.join(vendor, "LICENSE-node-taglib-sharp"));
for (const copy of copies) {
  for (const name of ["taglib.js", "LICENSE-node-taglib-sharp", "NOTICE.md"])
    await copyFile(path.join(vendor, name), path.join(copy, name));
}

const news = path.join(root, "news", "vendor");
const bundle = await build({
  stdin: {
    contents:
      'export { parseFeed } from "@rowanmanning/feed-parser"; export { default as ipaddr } from "ipaddr.js";',
    resolveDir: root,
    sourcefile: "feeds.js",
  },
  outfile: path.join(news, "feeds.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "eof",
  minify: true,
  metafile: true,
});
const packages = new Set();
for (const file of Object.keys(bundle.metafile.inputs)) {
  const dir = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
  if (dir) packages.add(dir);
}
const notices = [];
for (const dir of [...packages].sort()) {
  const { name, version } = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
  const license = (await readdir(dir)).find((file) => /^licen[cs]e(\..*)?$/i.test(file));
  if (!license) throw new Error("License missing for " + name);
  notices.push(
    "## " +
      name +
      " " +
      version +
      "\n\n" +
      (await readFile(path.join(dir, license), "utf8")).trim(),
  );
}
await writeFile(path.join(news, "NOTICE.md"), notices.join("\n\n") + "\n");

const entries = await readdir(root, { withFileTypes: true });
const manifests = [];
for (const entry of entries) {
  if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
  const manifestPath = path.join(root, entry.name, "manifest.json");
  const raw = await readFile(manifestPath, "utf8").catch(() => null);
  if (!raw) continue;
  manifests.push(JSON.parse(raw));
}
manifests.sort((a, b) => a.name.localeCompare(b.name));
await writeFile(
  path.join(root, "catalog.json"),
  `${JSON.stringify({ version: 1, plugins: manifests }, null, 2)}\n`,
);
