/**
 * Full-stack dashboard smoke test.
 *
 * Prerequisites:
 *   - TRACE API running (default http://localhost:8000)
 *   - TRACE web dev server running (default http://localhost:5173)
 *   - a Chrome/Chromium binary (CHROME_PATH or a standard install location)
 *
 * Run: node apps/web/scripts/dashboard-e2e.mjs
 */
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const WEB_URL = (process.env.TRACE_WEB_URL ?? "http://localhost:5173").replace(/\/+$/, "");
const API_URL = (process.env.TRACE_API_URL ?? "http://localhost:8000").replace(/\/+$/, "");

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates =
    process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          `${process.env.LOCALAPPDATA ?? ""}\\Google\\Chrome\\Application\\chrome.exe`,
        ]
      : process.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  return candidates.find((candidate) => candidate && existsSync(candidate));
}

const chromePath = findChrome();
if (!chromePath) {
  console.error("Chrome not found. Set CHROME_PATH.");
  process.exit(1);
}

const email = `dashboard-e2e-${Date.now()}@example.com`;
const password = "dashboard-e2e-password-123";

const action = {
  id: "act_e2e_0001",
  sequence: 1,
  timestamp: new Date().toISOString(),
  type: "click",
  url: "https://example.com/login",
  pageTitle: "Login",
  origin: "https://example.com",
  element: {
    tag: "button",
    role: "button",
    accessibleName: "Sign in",
    visibleText: "Sign in",
    attributes: {},
  },
  locators: [
    {
      strategy: "role_name",
      role: "button",
      accessibleName: "Sign in",
      score: 90,
      uniqueAtCapture: true,
    },
  ],
  clickPoint: { x: 10, y: 20 },
  viewport: { width: 1280, height: 720 },
};

const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (message) => {
  if (message.type() === "error") console.error("[page]", message.text());
});

try {
  await page.goto(`${WEB_URL}/register`, { waitUntil: "networkidle" });
  await page.getByLabel("Display name").fill("Dashboard E2E");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();

  await page.waitForURL("**/app", { timeout: 20_000 });
  await page.getByRole("heading", { name: "Overview" }).waitFor();

  const token = await page.evaluate(() => sessionStorage.getItem("trace.access_token"));
  if (!token) throw new Error("missing access token after registration");

  const workflow = await page.evaluate(
    async ({ apiUrl, token: accessToken, action: recordedAction }) => {
      const response = await fetch(`${apiUrl}/api/v1/workflows`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Dashboard E2E flow",
          description: "Created by the dashboard smoke test",
          website_origin: "https://example.com",
          actions: [recordedAction],
        }),
      });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    { apiUrl: API_URL, token, action },
  );

  await page.goto(`${WEB_URL}/app/workflows`, { waitUntil: "networkidle" });
  await page.getByText("Dashboard E2E flow").waitFor();
  await page.getByText("Dashboard E2E flow").click();
  await page.getByRole("heading", { name: "Dashboard E2E flow" }).waitFor();
  await page.getByText("Action timeline").waitFor();
  await page.getByText("Click", { exact: true }).first().waitFor();

  await page.getByRole("button", { name: "Edit details" }).click();
  await page.getByLabel("Name").fill("Renamed E2E flow");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("heading", { name: "Renamed E2E flow" }).waitFor();

  await page.goto(`${WEB_URL}/app/replays`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Replay history" }).waitFor();

  await page.goto(`${WEB_URL}/app/settings`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Settings" }).waitFor();

  console.log(
    `DASHBOARD E2E PASS (workflow ${workflow.id}, account ${email})`,
  );
} finally {
  await browser.close();
}
