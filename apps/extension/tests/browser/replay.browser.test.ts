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
  <head><meta charset="utf-8" /><title>TRACE replay fixture</title></head>
  <body style="margin:0">
    <main style="padding:20px; width:760px">
      <button id="increment" data-testid="increment">Increment</button>
      <output id="counter">0</output>

      <div id="ambiguous">
        <button class="delete">Delete</button>
        <button class="delete">Delete</button>
      </div>

      <section id="billing" aria-label="Billing">
        <button class="ctx-delete" data-owner="billing">Delete</button>
      </section>
      <section id="profile" aria-label="Profile">
        <button class="ctx-delete" data-owner="profile">Delete</button>
      </section>

      <button id="hidden" hidden>Hidden</button>
      <button id="disabled" disabled>Disabled</button>

      <button id="session" data-testid="session">Read session</button>
      <output id="session-output"></output>

      <style>
        .mobile-save { display: none; }
        @media (max-width: 700px) {
          .desktop-save { display: none; }
          .mobile-save { display: block; }
        }
      </style>
      <button id="desktop-save" class="desktop-save" data-testid="desktop-save">Responsive save</button>
      <button id="mobile-save" class="mobile-save" data-testid="mobile-save">Responsive save</button>
      <output id="responsive-output"></output>

      <form id="form" action="/submitted" method="post">
        <label for="email">Email</label><input id="email" />
        <label for="country">Country</label>
        <select id="country">
          <option value="us">United States</option>
          <option value="de">Germany</option>
        </select>
        <label><input id="terms" type="checkbox" /> Accept terms</label>
        <button id="submit" type="submit">Submit</button>
      </form>

      <label for="pw">Password</label><input id="pw" type="password" />
      <p id="result"></p>

      <div id="chat-input" contenteditable="true" aria-label="Message"></div>
      <button id="chat-send" type="button">Send</button>
      <output id="chat-log"></output>
    </main>
    <script>
      const counter = document.getElementById("counter");
      document.getElementById("increment").addEventListener("click", () => {
        counter.textContent = String(Number(counter.textContent) + 1);
      });
      for (const button of document.querySelectorAll(".delete")) {
        button.addEventListener("click", () => { button.dataset.clicked = "yes"; });
      }
      for (const button of document.querySelectorAll(".ctx-delete")) {
        button.addEventListener("click", () => {
          document.getElementById("result").textContent = button.dataset.owner;
        });
      }
      document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        document.getElementById("result").textContent = "submitted";
      });
      localStorage.setItem("trace_recipient_session", "recipient-owned");
      document.getElementById("session").addEventListener("click", () => {
        document.getElementById("session-output").textContent =
          localStorage.getItem("trace_recipient_session");
      });
      for (const [id, label] of [["desktop-save", "desktop"], ["mobile-save", "mobile"]]) {
        document.getElementById(id).addEventListener("click", () => {
          document.getElementById("responsive-output").textContent = label;
        });
      }
      const chatInput = document.getElementById("chat-input");
      const chatLog = document.getElementById("chat-log");
      const sendChat = () => {
        if (!chatInput.textContent.trim()) return;
        chatLog.textContent = chatInput.textContent;
        chatInput.textContent = "";
      };
      document.getElementById("chat-send").addEventListener("click", sendChat);
      chatInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          sendChat();
        }
      });
    </script>
  </body>
</html>`;

const chromePath = findChrome();
const browserDescribe = chromePath ? describe : describe.skip;

interface StepResult {
  status: string;
  errorCode?: string;
  message: string;
  confidence?: number;
  strategy?: string;
  viewport?: { width: number; height: number };
}

browserDescribe("replay engine in real Chrome", () => {
  let browser: Browser;
  let server: Server;
  let baseUrl: string;
  let harnessPath: string;
  let tempDir: string;

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "trace-replay-e2e-"));
    harnessPath = join(tempDir, "replay-harness.js");
    await build({
      entryPoints: [fileURLToPath(new URL("../../e2e/replay-harness.ts", import.meta.url))],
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
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.goto(baseUrl);
    await page.addScriptTag({ path: harnessPath });
    await page.waitForFunction(() => Boolean((window as any).__traceReplayHarness));
    return page;
  }

  async function makeAction(
    page: Page,
    selector: string,
    type: string,
    extra: Record<string, unknown> = {},
  ): Promise<unknown> {
    return page.evaluate(
      ({ selector: target, type: actionType, extra: overrides }) =>
        (window as any).__traceReplayHarness.makeAction(target, actionType, overrides),
      { selector, type, extra },
    );
  }

  async function execute(page: Page, action: unknown): Promise<StepResult> {
    return page.evaluate(
      (recorded) => (window as any).__traceReplayHarness.execute(recorded),
      action,
    );
  }

  it("records a real interaction and replays that exact recorded action", async () => {
    const page = await openPage();
    try {
      await page.click("#increment");
      await page.waitForTimeout(450);
      const actions = await page.evaluate(() =>
        (window as any).__traceReplayHarness.recordedActions(),
      );
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({ type: "click" });

      await page.evaluate(() => {
        document.getElementById("counter")!.textContent = "0";
        (window as any).__traceReplayHarness.clearRecorded();
      });
      const result = await execute(page, actions[0]);
      expect(result.status).toBe("succeeded");
      expect(await page.textContent("#counter")).toBe("1");
      // The replay's synthetic click must not create a new recorded action.
      expect(
        await page.evaluate(() =>
          (window as any).__traceReplayHarness.recordedActions(),
        ),
      ).toHaveLength(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("replays recorded actions after a viewport change and selector loss using the recipient's session", async () => {
    const page = await openPage();
    try {
      await page.click("#increment");
      await page.click("#session");
      await page.waitForTimeout(500);
      const actions = await page.evaluate(() =>
        (window as any).__traceReplayHarness.recordedActions(),
      );
      expect(actions).toHaveLength(2);
      expect(JSON.stringify(actions)).not.toContain("recipient-owned");

      await page.evaluate(() => {
        document.getElementById("counter")!.textContent = "0";
        document.getElementById("session-output")!.textContent = "";
        for (const id of ["increment", "session"]) {
          const element = document.getElementById(id)!;
          element.removeAttribute("id");
          element.removeAttribute("data-testid");
        }
      });
      await page.setViewportSize({ width: 640, height: 480 });

      for (const action of actions) {
        const result = await execute(page, action);
        expect(result.status).toBe("succeeded");
        expect(result.viewport).toEqual({ width: 640, height: 480 });
      }
      expect(await page.textContent("#counter")).toBe("1");
      // The replay used the recipient page's own storage, not anything from
      // the sender's workflow.
      expect(await page.textContent("#session-output")).toBe("recipient-owned");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("uses the visible responsive control after resizing", async () => {
    const page = await openPage();
    try {
      await page.click("#desktop-save");
      await page.waitForTimeout(450);
      const [action] = await page.evaluate(() =>
        (window as any).__traceReplayHarness.recordedActions(),
      );
      expect(action).toBeDefined();

      await page.evaluate(() => {
        document.getElementById("responsive-output")!.textContent = "";
      });
      await page.setViewportSize({ width: 640, height: 480 });
      const result = await execute(page, action);
      expect(result.status).toBe("succeeded");
      expect(result.viewport).toEqual({ width: 640, height: 480 });
      expect(await page.textContent("#responsive-output")).toBe("mobile");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("records and replays a chat message including Enter", async () => {
    const page = await openPage();
    try {
      await page.click("#chat-input");
      await page.keyboard.type("hi there");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(500);

      const captured = await page.evaluate(() =>
        (window as any).__traceReplayHarness.recordedActions(),
      );
      const input = captured.find((action: any) => action.type === "input");
      const key = captured.find(
        (action: any) => action.type === "key" && action.key === "Enter",
      );
      expect(input).toBeDefined();
      expect(key).toBeDefined();
      expect(JSON.stringify(captured)).not.toContain("hi there");
      expect(await page.textContent("#chat-log")).toBe("hi there");

      // Approving the value happens in the toolbar in the real product; the
      // browser fixture applies that approved copy directly.
      const approvedInput = {
        ...input,
        sensitive: false,
        valueIncluded: true,
        userApproved: true,
        redacted: false,
        value: "hi there",
      };
      await page.evaluate(() => {
        document.getElementById("chat-log")!.textContent = "";
        document.getElementById("chat-input")!.textContent = "";
      });
      for (const action of [approvedInput, key]) {
        const result = await execute(page, action);
        expect(result.status).toBe("succeeded");
      }
      expect(await page.textContent("#chat-log")).toBe("hi there");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("resolves and clicks a uniquely recorded element", async () => {
    const page = await openPage();
    try {
      const action = await makeAction(page, "#increment", "click");
      const result = await execute(page, action);
      expect(result.status).toBe("succeeded");
      expect(result.confidence).toBeGreaterThan(60);
      expect(result.viewport).toEqual({ width: 1200, height: 900 });
      expect(await page.textContent("#counter")).toBe("1");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("refuses to click an ambiguous element", async () => {
    const page = await openPage();
    try {
      const action = await makeAction(page, "#ambiguous .delete", "click");
      const result = await execute(page, action);
      expect(result.status).toBe("failed");
      expect(result.errorCode).toBe("ambiguous");
      const clicked = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".delete")).map(
          (element) => (element as HTMLElement).dataset.clicked,
        ),
      );
      expect(clicked).toEqual([undefined, undefined]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("uses parent context to disambiguate identical controls", async () => {
    const page = await openPage();
    try {
      const action = await makeAction(page, "#billing .ctx-delete", "click");
      const result = await execute(page, action);
      expect(result.status).toBe("succeeded");
      expect(await page.textContent("#result")).toBe("billing");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("refuses hidden and disabled elements", async () => {
    const page = await openPage();
    try {
      const hidden = await execute(page, await makeAction(page, "#hidden", "click"));
      expect(hidden).toMatchObject({ status: "failed", errorCode: "not_visible" });

      const disabled = await execute(page, await makeAction(page, "#disabled", "click"));
      expect(disabled).toMatchObject({ status: "failed", errorCode: "disabled" });
    } finally {
      await page.close();
    }
  }, 60_000);

  it("executes a multi-step recorded workflow on a real page", async () => {
    const page = await openPage();
    try {
      const actions = [
        await makeAction(page, "#email", "input", {
          valueIncluded: true,
          userApproved: true,
          redacted: false,
          value: "alice@example.com",
        }),
        await makeAction(page, "#country", "select", {
          valueIncluded: true,
          userApproved: true,
          redacted: false,
          value: "de",
        }),
        await makeAction(page, "#terms", "checkbox", { checked: true }),
        await makeAction(page, "#submit", "submit"),
      ];
      for (const action of actions) {
        const result = await execute(page, action);
        expect(result.status).toBe("succeeded");
      }
      expect(await page.inputValue("#email")).toBe("alice@example.com");
      expect(await page.inputValue("#country")).toBe("de");
      expect(await page.isChecked("#terms")).toBe(true);
      expect(await page.textContent("#result")).toBe("submitted");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("pauses instead of filling a password field", async () => {
    const page = await openPage();
    try {
      const action = await makeAction(page, "#pw", "input", { sensitive: true });
      const result = await execute(page, action);
      expect(result.status).toBe("paused");
      expect(result.errorCode).toBe("needs_user_input");
      expect(await page.inputValue("#pw")).toBe("");
    } finally {
      await page.close();
    }
  }, 60_000);
});
