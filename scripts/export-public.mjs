// Emit only the SEC-backed renderer and stylesheet. A hidden private API is not
// enough if a third-party static host is sent the private repository or its build.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const root = resolve(".local/public-export");
await mkdir(root, { recursive: true, mode: 0o700 });
const build = await mkdtemp(join(root, ".build-"));
try {
  // Explicit allowlist. Do not export a Next page response, .next/, an RSC
  // payload, the repository, an environment file, or any private data book.
  for (const source of ["src/lib/public-filings.ts", "app/public-filings.tsx"]) {
    const filename = join(build, source.replace(/\.tsx?$/, ".js"));
    const result = ts.transpileModule(await readFile(source, "utf8"), {
      fileName: source, compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX, rewriteRelativeImportExtensions: true,
      },
    });
    await mkdir(dirname(filename), { recursive: true });
    await writeFile(filename, result.outputText);
  }
  const { default: PublicFilings } = await import(pathToFileURL(join(build, "app/public-filings.js")).href);
  const content = renderToStaticMarkup(createElement(PublicFilings));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Crosscheck · Infosys filing review</title><link rel="stylesheet" href="style.css"></head><body>${content}</body></html>\n`;
  const css = await readFile("app/globals.css", "utf8");
  if (/<script\b|\/api\/|_next\/|\/\.local\//i.test(html) || /@import\b|url\s*\(/i.test(css)) {
    throw Error("Unexpected script, private endpoint or external asset in public export.");
  }
  const id = createHash("sha256").update(html).update("\0").update(css).digest("hex");
  const directory = join(root, id);
  const next = join(build, randomUUID());
  await mkdir(next);
  await writeFile(join(next, "index.html"), html);
  await writeFile(join(next, "style.css"), css);
  try { await rename(next, directory); }
  catch (e) { if (e.code !== "EEXIST" && e.code !== "ENOTEMPTY") throw e; }
  const files = (await readdir(directory)).sort();
  if (files.join(",") !== "index.html,style.css" ||
      await readFile(join(directory, "index.html"), "utf8") !== html ||
      await readFile(join(directory, "style.css"), "utf8") !== css) throw Error("Public artifact integrity check failed.");
  console.log(`Verified public SEC-only artifact (not published): ${directory}\n${files.join(", ")} · SHA-256 ${id}`);
} finally { await rm(build, { recursive: true, force: true }); }
