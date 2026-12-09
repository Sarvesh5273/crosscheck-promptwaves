import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { sourceHtml } from "../src/lib/market-refresh.ts";
import { publicFiling, publicFilingComparison } from "../src/lib/public-filings.ts";

test("data-free public export has named sections, scoped table headers and keyboard-operable calculation details", t => {
  const root = mkdtempSync(join(tmpdir(), "public-filings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ["package.json", "src/lib/public-filings.ts", "app/public-filings.tsx", "app/globals.css"]) {
    const destination = join(root, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(file, destination);
  }
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
  execFileSync(process.execPath, [resolve("scripts/export-public.mjs")], {
    cwd: root, env: { NODE_ENV: "production" }, stdio: "pipe",
  });
  const exports = join(root, ".local", "public-export");
  const [version] = readdirSync(exports);
  const site = join(exports, version);
  assert.deepEqual(readdirSync(site).sort(), ["index.html", "style.css"]);
  const page = sourceHtml(readFileSync(join(site, "index.html")));
  assert.equal(page.querySelector("html")?.getAttribute("lang"), "en");
  assert.equal(page.querySelectorAll("main h1").length, 1);
  const sections = page.querySelectorAll("main section");
  assert.ok(sections.length >= 3);
  for (const section of sections) {
    const id = section.getAttribute("aria-labelledby");
    assert.ok(id && section.querySelector(`#${id}`)?.textContent.trim());
  }
  const tables = page.querySelectorAll("main table");
  assert.equal(tables.length, 2);
  for (const table of tables) {
    assert.ok(table.querySelector("caption")?.textContent.trim());
    assert.equal(table.querySelectorAll('thead th[scope="col"]').length, 4);
    for (const row of table.querySelectorAll("tbody tr")) assert.ok(row.querySelector('th[scope="row"]')?.textContent.trim());
  }
  const details = page.querySelectorAll("main details summary");
  assert.equal(details.length, 2);
  assert.ok(details.every(s => s.textContent.trim()));
  assert.ok(page.querySelector(`a[href="${publicFiling.exhibit}"]`));
});

test("public figures are pinned to the issuer's two consolidated Ind-AS exhibits", () => {
  assert.equal(publicFiling.filed, "2026-10-23");
  assert.equal(publicFiling.accession, "0001067491-26-000042");
  assert.equal(publicFiling.exhibit, "https://www.sec.gov/Archives/edgar/data/1067491/000106749126000042/exv99w03.htm");
  assert.equal(publicFiling.confirmingExhibit, "https://www.sec.gov/Archives/edgar/data/1067491/000106749126000044/exv99w10.htm");
});

test("September quarters use numeric columns 1 and 3; profit includes non-controlling interests", () => {
  const { current, prior, growth, margin } = publicFilingComparison("quarter");
  assert.deepEqual([current.revenue, current.expenses, current.profit], [49244, 39029, 7838]);
  assert.deepEqual([prior.revenue, prior.expenses, prior.profit], [44490, 35243, 7375]);
  assert.deepEqual([current.owners, current.nonControlling, prior.owners, prior.nonControlling], [7823, 15, 7364, 11]);
  assert.equal(current.owners + current.nonControlling, current.profit);
  assert.equal(prior.owners + prior.nonControlling, prior.profit);
  assert.deepEqual([growth.revenue, growth.expenses, growth.profit].map(n => n.toFixed(4)), ["10.6855", "10.7426", "6.2780"]);
  assert.deepEqual([margin.current, margin.prior, margin.differencePoints].map(n => n.toFixed(4)), ["15.9167", "16.5768", "-0.6601"]);
});

test("half-year figures have their own comparison and percentage-point margin change", () => {
  const { current, prior, growth, margin } = publicFilingComparison("halfYear");
  assert.deepEqual([current.revenue, current.expenses, current.profit], [97454, 77195, 15613]);
  assert.deepEqual([prior.revenue, prior.expenses, prior.profit], [86769, 68823, 14300]);
  assert.deepEqual([current.owners, current.nonControlling, prior.owners, prior.nonControlling], [15592, 21, 14285, 15]);
  assert.equal(current.owners + current.nonControlling, current.profit);
  assert.equal(prior.owners + prior.nonControlling, prior.profit);
  assert.deepEqual([growth.revenue, growth.expenses, growth.profit].map(n => n.toFixed(4)), ["12.3143", "12.1645", "9.1818"]);
  assert.deepEqual([margin.current, margin.prior, margin.differencePoints].map(n => n.toFixed(4)), ["16.0209", "16.4805", "-0.4596"]);
});
