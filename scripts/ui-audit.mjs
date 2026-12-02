#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const USAGE = `Usage: node ui-audit.mjs --url <http://127.0.0.1:PORT> [options]

Reusable real-browser layout & rendering audit runner for DESIGN.md Module 5.
Resolves \`playwright\` or \`@playwright/test\` from the target project's node_modules.

Options:
  --url <url>                 Required. Page URL to audit.
  --dir <path>                Target project root (default: cwd).
  --start-cmd <command>       Optional command to start local dev/preview server (auto-cleaned on exit).
  --wait-ms <number>          Max ms to wait for URL readiness (default: 30000).
  --ready-selector <css>      Optional CSS selector to wait for before auditing.
  --viewports <list>          Comma-separated WxH list (default: 1024x768,1280x800).
  --header-selector <css>     Fixed header selector to check height & clipping (default: header, [data-fw-header]).
  --max-header-height <px>    Optional max expected header height in px.
  --out-dir <path>            Directory for PNG screenshots (default: os tmpdir/dev-workflow-ui-audit-*).
  --fail-on-issues            Exit with code 1 if any layout/console/page issue is detected.
  --help                      Show this help message.
`;

function loadChromium(targetDir) {
  const pkgAnchor = path.join(targetDir, "package.json");
  const req = createRequire(fs.existsSync(pkgAnchor) ? pkgAnchor : import.meta.url);
  for (const modName of ["playwright", "@playwright/test", "playwright-core"]) {
    try {
      const mod = req(modName);
      if (mod?.chromium) return mod.chromium;
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    `Could not resolve 'playwright' or '@playwright/test' from ${targetDir}. Run \`npm install\` (and on Linux \`npx playwright install --with-deps chromium\`).`
  );
}

function parseViewports(raw) {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const match = entry.match(/^(\d+)x(\d+)$/i);
      if (!match) throw new Error(`Invalid viewport '${entry}'. Expected WxH (e.g. 1024x768).`);
      return { name: `${match[1]}x${match[2]}`, width: Number(match[1]), height: Number(match[2]) };
    });
}

async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status < 500) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url} (${lastError ?? "no response"}).`);
}

function killProcessTree(child) {
  if (!child || child.killed || !child.pid) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
    } else {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    }
  } catch {
    // Process may have already exited
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      dir: { type: "string", default: process.cwd() },
      "start-cmd": { type: "string" },
      "wait-ms": { type: "string", default: "30000" },
      "ready-selector": { type: "string" },
      viewports: { type: "string", default: "1024x768,1280x800" },
      "header-selector": { type: "string", default: "header, [data-fw-header]" },
      "max-header-height": { type: "string" },
      "out-dir": { type: "string" },
      "fail-on-issues": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (!values.url) {
    console.error("[ui-audit] ERROR: --url is required.");
    process.exit(1);
  }

  const targetDir = path.resolve(values.dir);
  const waitMs = Number.parseInt(values["wait-ms"], 10) || 30000;
  const maxHeaderHeight = values["max-header-height"] ? Number(values["max-header-height"]) : null;
  const viewports = parseViewports(values.viewports);
  const outDir = values["out-dir"]
    ? path.resolve(values["out-dir"])
    : fs.mkdtempSync(path.join(os.tmpdir(), "dev-workflow-ui-audit-"));
  fs.mkdirSync(outDir, { recursive: true });

  const chromium = loadChromium(targetDir);
  let serverProc = null;
  let browser = null;

  try {
    if (values["start-cmd"]) {
      serverProc = spawn(values["start-cmd"], {
        cwd: targetDir,
        shell: true,
        detached: process.platform !== "win32",
        stdio: "ignore",
      });
    }

    await waitForUrl(values.url, waitMs);
    browser = await chromium.launch({ headless: true });

    const results = [];
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];

      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => {
        pageErrors.push(err.message);
      });

      await page.goto(values.url, { waitUntil: "networkidle", timeout: waitMs });
      if (values["ready-selector"]) {
        await page.waitForSelector(values["ready-selector"], { timeout: waitMs });
      }
      await page.waitForTimeout(250);

      const metrics = await page.evaluate(
        ({ headerSelector, maxHeaderHeightPx }) => {
          const docOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
          const headerEl = document.querySelector(headerSelector);
          let headerHeight = null;
          const clippedHeaderItems = [];
          if (headerEl) {
            const rect = headerEl.getBoundingClientRect();
            headerHeight = Math.round(rect.height);
            for (const el of headerEl.querySelectorAll("button, a, span, label")) {
              const style = window.getComputedStyle(el);
              if (style.display === "none" || style.visibility === "hidden") continue;
              if (style.textOverflow === "ellipsis" && style.overflow === "hidden") continue;
              if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
                clippedHeaderItems.push({
                  tag: el.tagName.toLowerCase(),
                  text: (el.textContent || "").trim().slice(0, 40),
                  scrollWidth: el.scrollWidth,
                  clientWidth: el.clientWidth,
                });
              }
            }
          }

          const nestedCards = document.querySelectorAll("[data-fw-card] [data-fw-card]").length;
          const badIcons = [];
          for (const icon of document.querySelectorAll("[data-fw-icon]")) {
            const r = icon.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            if (Math.abs(r.width - 24) > 2 || Math.abs(r.height - 24) > 2) {
              badIcons.push({ width: Math.round(r.width), height: Math.round(r.height) });
            }
          }

          const headerHeightExceeded =
            maxHeaderHeightPx !== null && headerHeight !== null && headerHeight > maxHeaderHeightPx + 1;

          return {
            docOverflow,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            headerHeight,
            headerHeightExceeded,
            clippedHeaderItems,
            nestedCards,
            badIcons,
          };
        },
        { headerSelector: values["header-selector"], maxHeaderHeightPx: maxHeaderHeight }
      );

      const screenshotPath = path.join(outDir, `audit-${vp.name}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: false });
      await context.close();

      const hasIssues =
        metrics.docOverflow ||
        metrics.headerHeightExceeded ||
        metrics.clippedHeaderItems.length > 0 ||
        metrics.nestedCards > 0 ||
        metrics.badIcons.length > 0 ||
        consoleErrors.length > 0 ||
        pageErrors.length > 0;

      results.push({
        viewport: vp.name,
        hasIssues,
        screenshotPath,
        ...metrics,
        consoleErrors,
        pageErrors,
      });
    }

    const ok = results.every((r) => !r.hasIssues);
    console.log(JSON.stringify({ ok, url: values.url, outDir, results }, null, 2));
    if (values["fail-on-issues"] && !ok) {
      process.exitCode = 1;
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    killProcessTree(serverProc);
  }
}

main().catch((err) => {
  console.error(`[ui-audit] ERROR: ${err.message}`);
  process.exit(1);
});
