// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowAction } from "@trace/workflow-schema";
import {
  buildElementFingerprint,
  buildLocatorCandidates,
} from "../src/content/fingerprint";
import { executeReplayStep } from "../src/replay/executor";

beforeEach(() => {
  document.body.innerHTML = "";
  window.history.replaceState({}, "", "/");
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    width: 120,
    height: 24,
    top: 0,
    left: 0,
    right: 120,
    bottom: 24,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function actionFor(
  element: Element,
  overrides: Partial<WorkflowAction> = {},
): WorkflowAction {
  return {
    id: "act_test_0001",
    sequence: 1,
    timestamp: "2026-01-01T12:00:00.000Z",
    type: "click",
    url: `${location.origin}/`,
    pageTitle: "",
    origin: location.origin,
    element: buildElementFingerprint(element),
    locators: buildLocatorCandidates(element),
    clickPoint: { x: 10, y: 10 },
    viewport: { width: 1024, height: 768 },
    ...overrides,
  } as WorkflowAction;
}

const options = () => ({
  document,
  window,
  timeoutMs: 2000,
  elementWaitMs: 100,
  pollIntervalMs: 10,
});

describe("executeReplayStep", () => {
  it("clicks a uniquely resolved element", async () => {
    document.body.innerHTML = `<button data-testid="save">Save</button>`;
    const button = document.querySelector("button")!;
    let clicks = 0;
    button.addEventListener("click", () => {
      clicks += 1;
    });
    const result = await executeReplayStep(actionFor(button), options());
    expect(result.status).toBe("succeeded");
    expect(clicks).toBe(1);
    expect(result.confidence).toBeGreaterThan(60);
  });

  it("never clicks an ambiguous element", async () => {
    document.body.innerHTML = `<button>Delete</button><button>Delete</button>`;
    const first = document.querySelector("button")!;
    let clicks = 0;
    for (const button of Array.from(document.querySelectorAll("button"))) {
      button.addEventListener("click", () => {
        clicks += 1;
      });
    }
    const result = await executeReplayStep(actionFor(first), options());
    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("ambiguous");
    expect(clicks).toBe(0);
  });

  it("refuses disabled elements", async () => {
    document.body.innerHTML = `<button disabled>Save</button>`;
    const result = await executeReplayStep(
      actionFor(document.querySelector("button")!),
      options(),
    );
    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("disabled");
  });

  it("fills only an approved ordinary value", async () => {
    document.body.innerHTML = `<label for="email">Email</label><input id="email" />`;
    const input = document.getElementById("email") as HTMLInputElement;
    const action = actionFor(input, {
      type: "input",
      inputType: "email",
      sensitive: false,
      valueIncluded: true,
      userApproved: true,
      value: "alice@example.com",
      redacted: false,
    });
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("succeeded");
    expect(input.value).toBe("alice@example.com");
  });

  it("pauses for manual entry on sensitive or unapproved fields", async () => {
    document.body.innerHTML = `
      <label for="pw">Password</label><input id="pw" type="password" />
    `;
    const input = document.getElementById("pw") as HTMLInputElement;
    const action = actionFor(input, {
      type: "input",
      inputType: "password",
      sensitive: true,
      valueIncluded: false,
      userApproved: false,
      redacted: true,
    });
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("paused");
    expect(result.errorCode).toBe("needs_user_input");
    expect(input.value).toBe("");
  });

  it("waits for a selector before continuing", async () => {
    document.body.innerHTML = `<div id="root"></div>`;
    const action = actionFor(document.body, {
      type: "wait",
      waitFor: { selectorVisible: "#later", timeoutMs: 500 },
      locators: [],
    });
    setTimeout(() => {
      const node = document.createElement("div");
      node.id = "later";
      document.body.append(node);
    }, 30);
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("succeeded");
  });

  it("applies same-document SPA routes", async () => {
    document.body.innerHTML = `<div>App</div>`;
    const target = `${location.origin}/dashboard`;
    const action = actionFor(document.body, {
      type: "spa_route",
      toUrl: target,
      locators: [],
    });
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("succeeded");
    expect(location.pathname).toBe("/dashboard");
  });

  it("rejects document navigation inside the content executor", async () => {
    document.body.innerHTML = `<div>App</div>`;
    const action = actionFor(document.body, {
      type: "navigation",
      toUrl: "https://example.com/next",
      locators: [],
    });
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("failed");
    expect(result.errorCode).toBe("unsupported_action");
  });

  it("fills a contenteditable composer through the editing path", async () => {
    document.body.innerHTML = `<div id="editor" contenteditable="true"></div>`;
    const editor = document.getElementById("editor")!;
    const action = actionFor(editor, {
      type: "input",
      inputType: "contenteditable",
      sensitive: false,
      valueIncluded: true,
      userApproved: true,
      value: "hello chat",
      redacted: false,
    });
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("succeeded");
    expect(editor.textContent).toBe("hello chat");
  });

  it("dispatches an approved Enter key", async () => {
    document.body.innerHTML = `<textarea id="chat"></textarea>`;
    const chat = document.getElementById("chat") as HTMLTextAreaElement;
    const onKeyDown = vi.fn();
    chat.addEventListener("keydown", onKeyDown);
    const action = actionFor(chat, { type: "key", key: "Enter" });
    const result = await executeReplayStep(action, options());
    expect(result).toMatchObject({ status: "succeeded" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect((onKeyDown.mock.calls[0]?.[0] as KeyboardEvent).key).toBe("Enter");
  });

  it("scrolls the window", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    document.body.innerHTML = `<div style="height:2000px"></div>`;
    const action = actionFor(document.body, {
      type: "scroll",
      target: "window",
      x: 0,
      y: 400,
      locators: [],
    });
    const result = await executeReplayStep(action, options());
    expect(result.status).toBe("succeeded");
    expect(scrollTo).toHaveBeenCalledWith({ left: 0, top: 400, behavior: "auto" });
  });
});
