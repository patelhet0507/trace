// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChrome, launchChrome } from "./support/chrome";

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>TRACE recorder fixture</title></head>
  <body style="margin:0">
    <main style="padding:20px; width:720px">
      <button id="save" data-testid="save" name="save">Save changes</button>
      <button id="dbl">Double me</button>
      <button id="go">Go</button>
      <p><label for="email">Email</label><input id="email" name="email" type="email" /></p>
      <p><label for="pw">Password</label><input id="pw" name="password" type="password" /></p>
      <p><label for="country">Country</label>
        <select id="country" name="country">
          <option value="us">United States</option>
          <option value="de">Germany</option>
        </select>
      </p>
      <p><label><input id="terms" type="checkbox" /> Accept terms</label></p>
      <form id="form" action="/submitted" method="post">
        <input id="q" name="q" />
        <button id="submit" type="submit">Submit</button>
      </form>
      <div style="height:2500px" aria-hidden="true"></div>
    </main>
    <script>
      document.getElementById("form").addEventListener("submit", (event) => event.preventDefault());
    </script>
  </body>
</html>`;

const chromePath = findChrome();
const browserDescribe = chromePath ? describe : describe.skip;

interface CapturedAction {
  type: string;
  [key: string]: unknown;
}

interface PendingValue {
  actionId: string;
  label: string;
  kind: string;
}

browserDescribe("recording engine in real Chrome", () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;
  let harnessPath: string;
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "trace-recorder-e2e-"));
    harnessPath = join(tempDir, "harness.js");
    await build({
      entryPoints: [fileURLToPath(new URL("../../e2e/recorder-harness.ts", import.meta.url))],
      outfile: harnessPath,
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "chrome118",
    });

    server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(FIXTURE_HTML);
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

  async function openPage(): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.goto(baseUrl);
    await page.addScriptTag({ path: harnessPath });
    await page.waitForFunction(() => Boolean((window as any).__traceHarness));
    return page;
  }

  async function captured(page: Page): Promise<CapturedAction[]> {
    return page.evaluate(() => (window as any).__traceHarness.actions);
  }

  async function pending(page: Page): Promise<PendingValue[]> {
    return page.evaluate(() => (window as any).__traceHarness.pending);
  }

  it("captures a trusted click with coordinates, viewport and fingerprint", async () => {
    const page = await openPage();
    try {
      await page.click("#save");
      await page.waitForTimeout(450);
      const actions = await captured(page);
      expect(actions).toHaveLength(1);
      const action = actions[0]!;
      expect(action.type).toBe("click");
      expect(action.element).toMatchObject({
        tag: "button",
        testId: "save",
        accessibleName: "Save changes",
        role: "button",
      });
      expect(action.clickPoint).toMatchObject({
        x: expect.any(Number),
        y: expect.any(Number),
      });
      expect(action.viewport).toEqual({ width: 1200, height: 800 });
      expect(action.origin).toBe(baseUrl);
      expect(action.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect((action.locators as any[])[0]).toMatchObject({
        strategy: "testid",
        uniqueAtCapture: true,
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  it("records a double-click instead of two clicks", async () => {
    const page = await openPage();
    try {
      await page.dblclick("#dbl");
      await page.waitForTimeout(500);
      const actions = await captured(page);
      expect(actions.map((action) => action.type)).toEqual(["dblclick"]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("does not record clicks on its own toolbar and honors pause/resume", async () => {
    const page = await openPage();
    try {
      await page.locator('button[aria-label="Pause recording"]').click();
      await page.click("#go");
      await page.waitForTimeout(450);
      expect(await captured(page)).toHaveLength(0);

      await page.locator('button[aria-label="Resume recording"]').click();
      await page.click("#go");
      await page.waitForTimeout(450);
      expect(await captured(page)).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("offers ordinary text values for approval but never exposes them by default", async () => {
    const page = await openPage();
    try {
      await page.click("#email");
      await page.keyboard.type("alice@example.com");
      await page.waitForTimeout(600);

      const actions = await captured(page);
      const input = actions.find((action) => action.type === "input");
      expect(input).toBeDefined();
      expect(input).toMatchObject({ valueIncluded: false, redacted: true });
      expect(JSON.stringify(actions)).not.toContain("alice@example.com");

      const requests = await pending(page);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.label).toBe("Email");

      await page.evaluate(
        (actionId) => (window as any).__traceHarness.approve(actionId),
        requests[0]!.actionId,
      );
      const decisions = await page.evaluate(
        () => (window as any).__traceHarness.decisions,
      );
      expect(decisions[0]).toMatchObject({
        approved: true,
        value: "alice@example.com",
      });
    } finally {
      await page.close();
    }
  }, 60_000);

  it("never captures a password value or offers it for approval", async () => {
    const page = await openPage();
    try {
      await page.click("#pw");
      await page.keyboard.type("hunter2");
      await page.waitForTimeout(600);
      const actions = await captured(page);
      const input = actions.find(
        (action) => action.type === "input" && (action.element as any)?.name === "password",
      );
      expect(input).toBeDefined();
      expect(input).toMatchObject({ sensitive: true, valueIncluded: false });
      expect(JSON.stringify(actions)).not.toContain("hunter2");
      expect(await pending(page)).toHaveLength(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("captures select, checkbox and form submission", async () => {
    const page = await openPage();
    try {
      await page.focus("#country");
      await page.keyboard.press("ArrowDown");
      await page.check("#terms");
      await page.click("#submit");
      await page.waitForTimeout(450);
      const types = (await captured(page)).map((action) => action.type);
      expect(types).toContain("select");
      expect(types).toContain("checkbox");
      expect(types).toContain("submit");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("captures real wheel scrolling", async () => {
    const page = await openPage();
    try {
      await page.mouse.move(600, 400);
      await page.mouse.wheel(0, 900);
      await page.waitForTimeout(500);
      const scroll = (await captured(page)).find((action) => action.type === "scroll");
      expect(scroll).toBeDefined();
      expect(scroll).toMatchObject({ target: "window" });
      expect((scroll as any).y).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  }, 60_000);
});
