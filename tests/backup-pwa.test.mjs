import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createYutoriBrowser } from "./helpers/yutori-browser.mjs";
import { registerAndWaitForWorker } from "./helpers/yutori-worker.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");

// A dedicated browser/context allows the real worker; the ordinary helper still blocks it.
// Missing precache assets must fail before an online application visit can warm the cache.
test("APP_SHELL v0.3.57 precaches geometry, backup and result-export dependencies and boots offline", { timeout: 20000 }, async t => {
  const harness = await createYutoriBrowser();
  let browser;
  const abort = () => { browser?.close().catch(() => {}); };
  t.signal.addEventListener("abort", abort, { once: true });
  const errors = [];
  try {
    const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_PATH, chromium.executablePath(),
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find(candidate => candidate && existsSync(candidate));
    browser = await chromium.launch({ executablePath, headless: true, timeout: 10000 });
    const context = await browser.newContext({ serviceWorkers: "allow" });
    const page = await context.newPage();
    page.setDefaultTimeout(5000); page.setDefaultNavigationTimeout(10000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${harness.origin}/__test_blank__`);
    await registerAndWaitForWorker(page);
    const installed = await page.evaluate(async () => {
      const names = await caches.keys();
      const cache = await caches.open(names.find(name => name.startsWith("yutori-v")));
      return { names, paths: (await cache.keys()).map(request => new URL(request.url).pathname) };
    });
    assert.deepEqual(installed.names, ["yutori-v0.3.57"]);
    const dependencies = ["/assets/yutori-sheet-geometry.js", "/assets/yutori-backup-archive.js", "/assets/yutori-backup-storage.js", "/assets/yutori-backup.js", "/assets/yutori-score-distribution.js"];
    const geometryAssets = ["/assets/test-mark-name-header.svg", "/assets/fonts/ruriru/RuRiRuFontv2.ttf", "/assets/pdfjs/pdf.min.js", "/assets/pdfjs/pdf.worker.min.js"];
    const exportAssets = ["/assets/yutori-academic-years.js", "/assets/yutori-assessment-context.js", "/assets/yutori-results-export.js", "/assets/yutori-grading-lifecycle.js", "/assets/yutori-class-identity.js", "/assets/yutori-grading-catalog.js", "/assets/yutori-grading-entry.css"];
    for (const asset of [...dependencies, ...geometryAssets, ...exportAssets, "/assets/backup.svg"]) assert.ok(installed.paths.includes(asset), `precache missing ${asset}`);
    assert.ok(installed.paths.indexOf(dependencies[0]) < installed.paths.indexOf(dependencies[1]));
    assert.ok(installed.paths.indexOf(dependencies[1]) < installed.paths.indexOf(dependencies[2]));
    assert.ok(installed.paths.indexOf(dependencies[2]) < installed.paths.indexOf(dependencies[3]));
    await context.setOffline(true);
    const responses = await page.evaluate(async paths => Promise.all(paths.map(async path => {
      const response = await fetch(path);
      return { path, status: response.status, bytes: (await response.arrayBuffer()).byteLength };
    })), [...dependencies, ...geometryAssets, ...exportAssets, "/assets/backup.svg"]);
    for (const response of responses) {
      assert.equal(response.status, 200, response.path);
      assert.ok(response.bytes > 0, response.path);
    }
    await page.goto(`${harness.origin}/`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => globalThis.yutoriAppInitialization);
    assert.equal(await page.title(), "YUTORI v0.3.57");
    await page.locator('header [data-screen="gradingScreen"]').click();
    assert.ok(await page.locator("#loadView #pdfInput").isVisible());
    const term=page.getByRole("combobox",{name:"学期設定",exact:true});
    await term.selectOption("term3");await page.evaluate(()=>runPersistenceOperation(()=>{}));
    await page.reload();await page.evaluate(()=>yutoriAppInitialization);
    await page.locator('header [data-screen="gradingScreen"]').click();
    assert.equal(await term.inputValue(),"term3");
    const file=await page.locator("#pdfInput").boundingBox(),read=await page.locator("#processPdfButton").boundingBox();
    assert.ok(read.x>=file.x+file.width-1&&read.y<file.y+file.height&&file.y<read.y+read.height);
    for(const name of ["採点を再開する","終了した採点を確認する"]){
      await page.getByRole("button",{name,exact:true}).click();
      await page.getByLabel("テスト名検索").fill("合成");
      assert.ok(await page.getByRole("button",{name:"条件をリセット"}).isVisible());
    }
    const distribution = await page.evaluate(() => {
      const session = { questions: ["合成"], fullScore: 10, partialScore: 5, classes: ["A"],
        answers: { A: [{ no: 1, name: "非公開" }] }, grades: { "A::1::0": { mark: "partial" } } };
      const host = document.createElement("div");
      host.innerHTML = returnScoreDistributionHtml(session, "A", session.answers.A[0], { rateScope: "class" });
      return { text: host.textContent, marker: host.querySelectorAll(".return-distribution-marker").length };
    });
    assert.match(distribution.text, /クラス・1人/);
    assert.match(distribution.text, /あなた 5点/);
    assert.match(distribution.text, /平均 5点/);
    assert.doesNotMatch(distribution.text, /非公開/);
    assert.equal(distribution.marker, 1);
    assert.deepEqual(await page.evaluate(() => YutoriSheetGeometry.questionRect(
      { left: .125, top: .25, right: .625, bottom: .75 }, { rows: 2, cols: 1 }, 1
    )), { left: .125, top: .5, width: .5, height: .25 });
    const offlineCalibration = await page.evaluate(async () => {
      const test = { paperSize: "a5", orientation: "portrait", rows: 10, cols: 1, answerFormat: "word", answerLine: "third", flow: "column", questionMode: "inline", testName: "Synthetic", questions: Array(10).fill("Synthetic"), answers: Array(10).fill("answer") };
      const canvas = document.createElement("canvas"); canvas.width = 592; canvas.height = 840;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = "white"; ctx.fillRect(0, 0, 592, 840);
      const header = new Image(); header.src = "assets/test-mark-name-header.svg"; await header.decode();
      ctx.drawImage(header, 40, 40, 512, 512 * 371 / 4000);
      ctx.strokeStyle = "#666"; ctx.lineWidth = 1.2;
      ctx.strokeRect(40, 36.4753 * 4, 256, 636);
      for (let row = 1; row < 10; row++) { ctx.beginPath(); ctx.moveTo(40, (36.4753 + row * 15.9) * 4); ctx.lineTo(296, (36.4753 + row * 15.9) * 4); ctx.stroke(); }
      const image = new Image(); image.src = canvas.toDataURL(); await image.decode();
      const calibration = await prepareAnswerSheetCalibration(image, test);
      return { provenance: calibration.provenance, last: answerCropRect(image, test, 9), referenceGrid: calibration.reference.gridMm };
    });
    assert.equal(offlineCalibration.provenance, "header-grid");
    assert.ok(offlineCalibration.last.y > 179 * 4 && offlineCalibration.last.y + offlineCalibration.last.height < 196 * 4, JSON.stringify(offlineCalibration));
    assert.ok(offlineCalibration.last.width > 200 && offlineCalibration.last.width < 256);
    assert.deepEqual(await page.evaluate(() => ({ ready: yutoriAppReady,
      codec: typeof YutoriBackupArchive.readArchiveStream,
      storage: typeof YutoriBackupStorage.createSnapshotRecordSource,
      backup: typeof YutoriBackup.savePrimaryBackup,
      restore: typeof YutoriBackup.replaceWithCandidate })),
    { ready: true, codec: "function", storage: "function", backup: "function", restore: "function" });
    await page.evaluate(async () => {
      const context = { schoolName: "合成小", grade: "6", className: "青組", academicYear: 2026, term: "firstHalf" };
      await commitGradingAcademicYear("R8");
      const session = { id: "synthetic-a", testName: "オフライン合成", questions: ["q"],
        classes: ["blue"], answers: { blue: [{ no: 1, name: "合成児童" }] },
        grades: { "blue::1::0": { mark: "ok" } },
        reporting: { version: 1, classes: { blue: context } } };
      localStorage.setItem(sessionsKey(), JSON.stringify([session, { ...session, id: "synthetic-b", testName: "もう一つのテスト" }]));
    });
    await page.getByRole("navigation").getByRole("button", { name: "結果出力", exact: true }).click();
    const filters = page.locator("#resultsExportControls");
    await filters.getByLabel("学校", { exact: true }).selectOption("合成小");
    await filters.getByLabel("学年", { exact: true }).selectOption("6");
    await filters.getByLabel("年度", { exact: true }).selectOption("gregorian:2026");
    await page.getByRole("searchbox", { name: "検索" }).fill("オフライン合成");
    const match = page.locator("#resultsExportMatches").getByRole("checkbox");
    assert.equal(await match.count(), 1);
    await match.check();
    const pendingCsv = page.waitForEvent("download");
    await page.getByRole("button", { name: "CSVを書き出す", exact: true }).click();
    const csv = await pendingCsv;
    assert.equal(csv.suggestedFilename(), "合成小_R8_6年_青組_前期_テスト結果.csv");
    assert.equal(await readFile(await csv.path(), "utf8"), '\uFEFF"クラス","出席番号","氏名","オフライン合成（前期・1点満点）"\r\n"青組",1,"合成児童",1\r\n');
    await page.getByRole("button", { name: "各種設定", exact: true }).click();
    await page.getByRole("button", { name: "バックアップ設定", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "今すぐバックアップ", exact: true }).isEnabled(), true);
    assert.equal(await page.getByRole("button", { name: "バックアップから復元", exact: true }).isEnabled(), true);
    assert.deepEqual(errors, []);
  } finally {
    t.signal.removeEventListener("abort", abort);
    await browser?.close();
    await harness.close();
  }
});

// Serve actual historical/current worker bytes; only one HTTP asset response is faulted.
async function createInstallFailureFixture({ oldWorker = false, mixed56 = false } = {}) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const ref=mixed56?"bd84a4b":"dcd0a2c606cc2edfd34bd7320a8f4026a2fc9bb9";
  const historical = execFileSync("git", ["show", ref+":sw.js"], { cwd: root });
  const changedAssets=["yutori-backup-storage.js","yutori-backup.js","yutori-grading-entry.css"];
  const oldAssets=new Map(mixed56?changedAssets.map(name=>["/assets/"+name,execFileSync("git",["show",ref+":assets/"+name],{cwd:root})]):[]);
  const fixture = { oldWorker:oldWorker||mixed56, serveOldAssets:mixed56, missing: false, stalled: false, stalledResponses: [] };
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url, "http://localhost").pathname;
      if (pathname === "/__test_blank__") return response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Worker fixture</title>");
      if (fixture.missing && pathname === "/assets/yutori-backup-storage.js") return response.writeHead(404).end();
      if (fixture.stalled && request.url === "/assets/yutori-backup-storage.js") { fixture.stalledResponses.push(response); return; }
      const filename = path.resolve(root, pathname === "/" ? "index.html" : pathname.slice(1));
      if (!filename.startsWith(`${root}${path.sep}`)) return response.writeHead(403).end();
      const body = pathname === "/sw.js" && fixture.oldWorker ? historical : fixture.serveOldAssets&&oldAssets.has(pathname)?oldAssets.get(pathname):await readFile(filename);
      response.writeHead(200, { "content-type": pathname.endsWith(".js") ? "text/javascript" : pathname.endsWith(".css")?"text/css":pathname.endsWith(".html") || pathname === "/" ? "text/html" : "application/octet-stream", "cache-control": "no-store" });
      response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_PATH, chromium.executablePath(),
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"].find(candidate => candidate && existsSync(candidate));
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true, timeout: 10000 });
    const context = await browser.newContext({ serviceWorkers: "allow" });
    fixture.page = await context.newPage();
    await fixture.page.goto(`http://127.0.0.1:${server.address().port}/__test_blank__`, { timeout: 10000 });
  } catch (error) {
    await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); throw error;
  }
  let closing;
  fixture.close = () => closing ||= (async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); })();
  fixture.resume = async () => {
    const body = await readFile(path.join(root, "assets/yutori-backup-storage.js"));
    fixture.stalled = false;
    for (const response of fixture.stalledResponses) response.writeHead(200, { "content-type": "text/javascript" }).end(body);
    fixture.stalledResponses.length = 0;
  };
  return fixture;
}

async function failureWithinBound(page, options, boundMs = 1500) {
  let timer;
  try {
    return await Promise.race([
      registerAndWaitForWorker(page, options).then(() => "accepted", error => error.message),
      new Promise(resolve => { timer = setTimeout(() => resolve(`still pending after ${boundMs}ms`), boundMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

test("new HTML under the v56 cache-first worker loads matching term and layout assets", {timeout:20000}, async()=>{
  const fixture=await createInstallFailureFixture({mixed56:true}),page=fixture.page;
  try{
    await registerAndWaitForWorker(page);
    const stale=await page.evaluate(async()=>(await (await caches.open("yutori-v0.3.56")).match("/assets/yutori-backup-storage.js")).text());
    assert.ok(!stale.includes("hasRestoreJournal"));fixture.serveOldAssets=false;
    const warnings=[],errors=[];
    page.on("dialog",async d=>{warnings.push(d.message());await d.accept()});
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(new URL("/",page.url()).href);await page.evaluate(()=>yutoriAppInitialization);
    assert.equal(await page.title(),"YUTORI v0.3.57");
    await page.locator('header [data-screen="gradingScreen"]').click();
    await page.getByRole("combobox",{name:"学期設定",exact:true}).selectOption("term2");
    await page.evaluate(()=>runPersistenceOperation(()=>{}));
    assert.deepEqual(warnings,[]);assert.equal(await page.evaluate(()=>localStorage.getItem("yutori_grading_term_preference_v1")),"term2");
    // Check actual fetched bytes for each coupled asset, not just its URL.
    const current=await page.evaluate(async()=>{
      const urls=[...Array.from(document.scripts,s=>s.src),...Array.from(document.styleSheets,s=>s.href)].filter(Boolean).map(s=>new URL(s))
        .filter(u=>/\/yutori-(?:backup(?:-storage)?\.js|grading-entry\.css)$/.test(u.pathname));
      return Promise.all(urls.map(async u=>[u.pathname,await (await fetch(u)).text()]));
    });
    assert.equal(current.length,3);
    for(const [pathname,bytes] of current)assert.equal(bytes,await readFile(new URL(".."+pathname,import.meta.url),"utf8"),pathname);
    assert.deepEqual(errors,[]);
  }finally{await fixture.close()}
});

test("APP_SHELL missing backup asset rejects fresh installation promptly", { timeout: 15000 }, async t => {
  const fixture = await createInstallFailureFixture();
  const abort = () => { fixture.close().catch(() => {}); };
  t.signal.addEventListener("abort", abort, { once: true });
  try {
    fixture.missing = true;
    const result = await failureWithinBound(fixture.page, { timeoutMs: 700 });
    assert.match(result, /Service Worker.*redundant|Service Worker.*install.*failed/);
    assert.deepEqual(await fixture.page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return { active: registration?.active?.state || null, controlled: !!navigator.serviceWorker.controller };
    }), { active: null, controlled: false });
  } finally { t.signal.removeEventListener("abort", abort); await fixture.close(); }
});

test("APP_SHELL failed upgrade preserves old active shell and retry activates restored assets", { timeout: 15000 }, async t => {
  const fixture = await createInstallFailureFixture({ oldWorker: true });
  const abort = () => { fixture.close().catch(() => {}); };
  t.signal.addEventListener("abort", abort, { once: true });
  try {
    await registerAndWaitForWorker(fixture.page, { timeoutMs: 5000 });
    fixture.oldWorker = false; fixture.missing = true;
    const result = await failureWithinBound(fixture.page, { timeoutMs: 3000, update: true }, 4000);
    assert.match(result, /Service Worker.*redundant|Service Worker.*install.*failed/);
    const preserved = await fixture.page.evaluate(async () => ({ state: navigator.serviceWorker.controller?.state,
      oldIndex: !!(await (await caches.open("yutori-v0.3.50")).match("/index.html")) }));
    assert.deepEqual(preserved, { state: "activated", oldIndex: true });
    fixture.missing = false;
    await registerAndWaitForWorker(fixture.page, { timeoutMs: 5000, update: true });
    const restored = await fixture.page.evaluate(async () => ({ names: await caches.keys(),
      newAsset: !!(await (await caches.open("yutori-v0.3.57")).match("/assets/yutori-backup-storage.js")),
      geometry: !!(await (await caches.open("yutori-v0.3.57")).match("/assets/yutori-sheet-geometry.js")) }));
    assert.deepEqual(restored, { names: ["yutori-v0.3.57"], newAsset: true, geometry: true });
  } finally { t.signal.removeEventListener("abort", abort); await fixture.close(); }
});

test("APP_SHELL stalled installation has a deadline and removes timers/listeners before retry", { timeout: 15000 }, async t => {
  const fixture = await createInstallFailureFixture();
  const abort = () => { fixture.close().catch(() => {}); };
  t.signal.addEventListener("abort", abort, { once: true });
  try {
    fixture.stalled = true;
    await fixture.page.evaluate(() => {
      globalThis.workerWaitResources = { timers: new Set(), listeners: [] };
      const nativeSet = setTimeout, nativeClear = clearTimeout;
      const nativeAdd = EventTarget.prototype.addEventListener, nativeRemove = EventTarget.prototype.removeEventListener;
      globalThis.setTimeout = (callback, delay, ...args) => {
        const id = nativeSet(() => { workerWaitResources.timers.delete(id); callback(...args); }, delay);
        workerWaitResources.timers.add(id); return id;
      };
      globalThis.clearTimeout = id => { workerWaitResources.timers.delete(id); return nativeClear(id); };
      const relevant = object => object === navigator.serviceWorker || object instanceof ServiceWorker || object instanceof ServiceWorkerRegistration;
      EventTarget.prototype.addEventListener = function(type, callback, options) {
        if (relevant(this)) workerWaitResources.listeners.push({ object: this, type, callback });
        return nativeAdd.call(this, type, callback, options);
      };
      EventTarget.prototype.removeEventListener = function(type, callback, options) {
        const index = workerWaitResources.listeners.findIndex(item => item.object === this && item.type === type && item.callback === callback);
        if (index !== -1) workerWaitResources.listeners.splice(index, 1);
        return nativeRemove.call(this, type, callback, options);
      };
    });
    const result = await failureWithinBound(fixture.page, { timeoutMs: 700 });
    assert.match(result, /Service Worker activation\/control deadline after 700ms/);
    assert.equal(fixture.stalledResponses.length, 1, "the real installation fetch must have reached the stalled asset");
    const resources = () => fixture.page.evaluate(() => ({ timers: workerWaitResources.timers.size, listeners: workerWaitResources.listeners.length }));
    assert.deepEqual(await resources(), { timers: 0, listeners: 0 });
    await fixture.resume();
    assert.deepEqual(await registerAndWaitForWorker(fixture.page), { state: "activated", controlled: true });
    assert.deepEqual(await resources(), { timers: 0, listeners: 0 });
  } finally { t.signal.removeEventListener("abort", abort); await fixture.close(); }
});
