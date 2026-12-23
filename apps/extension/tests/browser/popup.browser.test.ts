// @vitest-environment node
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChrome, launchChrome } from "./support/chrome";

const chromePath = findChrome();
const browserDescribe = chromePath ? describe : describe.skip;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
};

async function installChromeStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const event = { addListener() {}, removeListener() {} };
    const storageArea = {
      get: async () => ({}),
      set: async () => undefined,
      remove: async () => undefined,
    };
    const recorderState = { active: false, elapsedMs: 0, actionCount: 0 };
    (window as any).chrome = {
      runtime: {
        getManifest: () => ({ version: "0.1.0" }),
        sendMessage: async (message: any) => {
          if (
            message?.type === "TRACE_GET_RECORDING_STATUS" ||
            message?.type === "TRACE_GET_RECORDER_STATE"
          ) {
            return { ok: true, state: recorderState };
          }
          if (
            typeof message?.type === "string" &&
            message.type.startsWith("TRACE_REPLAY")
          ) {
            return { ok: true, replay: null };
          }
          return { ok: true };
        },
        onMessage: event,
      },
      storage: { local: storageArea, session: storageArea, onChanged: event },
      tabs: {
        query: async () => [{ id: 1, url: "https://example.com/", title: "Example" }],
        sendMessage: async () => ({}),
        get: async () => ({
          id: 1,
          url: "https://example.com/",
          status: "complete",
          title: "Example",
        }),
        update: async () => ({}),
        onUpdated: event,
        onRemoved: event,
      },
      permissions: { request: async () => true, contains: async () => true },
      scripting: { executeScript: async () => [] },
      action: {
        setBadgeText: async () => undefined,
        setBadgeBackgroundColor: async () => undefined,
        setBadgeTextColor: async () => undefined,
      },
    };
  });
}

browserDescribe("popup layout in real Chrome", () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "trace-popup-e2e-"));
    await build({
      entryPoints: [fileURLToPath(new URL("../../src/popup/main.tsx", import.meta.url))],
      outfile: join(tempDir, "popup.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "chrome118",
      jsx: "automatic",
      loader: { ".css": "css" },
    });
    await copyFile(
      fileURLToPath(new URL("../../src/popup/popup.html", import.meta.url)),
      join(tempDir, "popup.html"),
    );
    server = createServer(async (request, response) => {
      const path = (request.url ?? "/").split("?")[0] ?? "/";
      const file = join(tempDir, path === "/" ? "popup.html" : path.replace(/^\//, ""));
      try {
        const data = await readFile(file);
        response.writeHead(200, {
          "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
        });
        response.end(data);
      } catch {
        response.writeHead(404);
        response.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no server address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    if (!chromePath) throw new Error("Chrome not found");
    browser = await launchChrome(chromePath);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  });

  it("renders a 420×560 tabbed workspace with internal scrolling", async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await installChromeStub(page);
    await page.goto(`${baseUrl}/popup.html`);
    await page.getByRole("tablist").waitFor();

    const dimensions = await page.evaluate(() => {
      const body = document.body.getBoundingClientRect();
      const tabContent = document.querySelector(".tab-content");
      return {
        width: Math.round(body.width),
        height: Math.round(body.height),
        overflow: getComputedStyle(document.body).overflow,
        tabContentOverflow: tabContent
          ? getComputedStyle(tabContent).overflowY
          : null,
        scrollWidth: document.body.scrollWidth,
      };
    });
    expect(dimensions.width).toBe(420);
    expect(dimensions.height).toBeGreaterThanOrEqual(380);
    expect(dimensions.height).toBeLessThanOrEqual(600);
    expect(dimensions.overflow).toBe("hidden");
    expect(dimensions.tabContentOverflow).toBe("auto");
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(420);

    await page.getByRole("tab", { name: "Record" }).waitFor();
    await page.getByText("Start recording").waitFor();

    await page.getByRole("tab", { name: "Replay" }).click();
    await page.getByText("No workflows to replay").waitFor();

    await page.getByRole("tab", { name: "Library" }).click();
    await page.getByText("My workflows").waitFor();
    await page.getByText("Nothing saved yet").waitFor();

    await page.getByRole("tab", { name: "Imports" }).click();
    await page.getByText("No pending imports").waitFor();

    await page.getByRole("tab", { name: "Record" }).click();
    await page.getByText("Start recording").waitFor();

    expect(pageErrors).toEqual([]);
    await page.close();
  }, 60_000);
});
