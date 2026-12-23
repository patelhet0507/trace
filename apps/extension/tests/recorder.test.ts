// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workflowActionSchema, type WorkflowAction } from "@trace/workflow-schema";
import {
  ActionRecorder,
  type PendingValueRequest,
  type ValueDecision,
} from "../src/content/recorder";

let active: ActionRecorder | null = null;

function setup(html: string) {
  document.body.innerHTML = html;
  const actions: WorkflowAction[] = [];
  const requests: PendingValueRequest[] = [];
  const decisions: ValueDecision[] = [];
  const errors: Error[] = [];
  let counter = 0;
  const recorder = new ActionRecorder({
    document,
    window,
    onAction: (action) => actions.push(action),
    onValueDecisionRequest: (request) => requests.push(request),
    onValueDecision: (decision) => decisions.push(decision),
    onError: (error) => errors.push(error),
    now: () => new Date("2026-01-01T12:00:00.000Z"),
    makeId: () => `act_test_${String(++counter).padStart(4, "0")}`,
    requireTrustedEvents: false,
    clickDelayMs: 100,
    inputDebounceMs: 100,
    scrollThrottleMs: 50,
  });
  recorder.start();
  active = recorder;
  return { recorder, actions, requests, decisions, errors };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  active?.stop();
  active = null;
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function click(element: Element, init: MouseEventInit = {}) {
  element.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      composed: true,
      cancelable: true,
      detail: 1,
      clientX: 30,
      clientY: 40,
      ...init,
    }),
  );
}

function type(element: Element, value: string) {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    element.value = value;
  } else {
    element.textContent = value;
  }
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

describe("ActionRecorder", () => {
  it("captures a real click with fingerprint, coordinates and viewport", () => {
    const { actions } = setup(
      `<button data-testid="save" id="save-btn">Save changes</button>`,
    );
    const button = document.querySelector("button")!;
    click(button);
    vi.advanceTimersByTime(99);
    expect(actions).toHaveLength(0);
    vi.advanceTimersByTime(1);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "click",
      origin: "http://localhost:3000",
      pageTitle: "",
      clickPoint: { x: 30, y: 40 },
      viewport: { width: 1024, height: 768 },
      element: { tag: "button", testId: "save", accessibleName: "Save changes" },
    });
    expect(actions[0]?.locators[0]?.strategy).toBe("testid");
    expect(workflowActionSchema.safeParse(actions[0]).success).toBe(true);
  });

  it("replaces the first click of a double-click", () => {
    const { actions } = setup(`<button id="dbl">Open</button>`);
    const button = document.getElementById("dbl")!;
    click(button);
    button.dispatchEvent(
      new MouseEvent("dblclick", {
        bubbles: true,
        composed: true,
        cancelable: true,
        detail: 2,
        clientX: 30,
        clientY: 40,
      }),
    );
    vi.advanceTimersByTime(200);
    expect(actions.map((action) => action.type)).toEqual(["dblclick"]);
  });

  it("ignores clicks inside the recording toolbar", () => {
    const { actions } = setup(`<div id="page">content</div>`);
    const toolbarHost = document.createElement("div");
    toolbarHost.id = "trace-toolbar";
    const toolbarButton = document.createElement("button");
    toolbarButton.textContent = "Pause";
    toolbarHost.append(toolbarButton);
    document.body.append(toolbarHost);

    // Recreate with the toolbar host registered.
    active?.stop();
    const collected: WorkflowAction[] = [];
    const recorder = new ActionRecorder({
      document,
      window,
      toolbarHost,
      onAction: (action) => collected.push(action),
      requireTrustedEvents: false,
      clickDelayMs: 10,
    });
    recorder.start();
    active = recorder;
    click(toolbarButton);
    vi.advanceTimersByTime(20);
    expect(collected).toHaveLength(0);
    expect(actions).toHaveLength(0);
  });

  it("records redacted input and offers explicit value approval", () => {
    const { recorder, actions, requests, decisions } = setup(`
      <label for="email">Email</label><input id="email" name="email" />
    `);
    type(document.getElementById("email")!, "alice@example.com");
    vi.advanceTimersByTime(100);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "input",
      inputType: "text",
      sensitive: false,
      valueIncluded: false,
      userApproved: false,
      redacted: true,
    });
    expect(JSON.stringify(actions)).not.toContain("alice@example.com");
    expect(requests).toHaveLength(1);

    expect(recorder.approveValue(requests[0]!.actionId)).toBe(true);
    expect(decisions[0]).toMatchObject({
      actionId: requests[0]!.actionId,
      approved: true,
      value: "alice@example.com",
    });
  });

  it("never reads or offers a password value", () => {
    const { actions, requests, decisions } = setup(`
      <label for="pw">Password</label><input id="pw" type="password" name="password" />
    `);
    type(document.getElementById("pw")!, "hunter2");
    vi.advanceTimersByTime(100);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "input",
      sensitive: true,
      valueIncluded: false,
      redacted: true,
    });
    expect(JSON.stringify(actions)).not.toContain("hunter2");
    expect(requests).toHaveLength(0);
    expect(decisions).toHaveLength(0);
  });

  it("captures select and checkbox state", () => {
    const { actions } = setup(`
      <select id="country" name="country">
        <option value="us">United States</option>
        <option value="de">Germany</option>
      </select>
      <input id="terms" type="checkbox" />
    `);
    const select = document.getElementById("country") as HTMLSelectElement;
    select.value = "de";
    select.dispatchEvent(new Event("change", { bubbles: true }));

    const checkbox = document.getElementById("terms") as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));

    expect(actions.map((action) => action.type)).toEqual(["select", "checkbox"]);
    expect(actions[0]).toMatchObject({ valueIncluded: false, redacted: true });
    expect(actions[1]).toMatchObject({ type: "checkbox", checked: true });
  });

  it("captures form submission", () => {
    const { actions } = setup(`
      <form id="form" action="https://example.com/submit">
        <input name="q" />
        <button type="submit">Go</button>
      </form>
    `);
    const form = document.getElementById("form") as HTMLFormElement;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: "submit" });
    expect(workflowActionSchema.safeParse(actions[0]).success).toBe(true);
  });

  it("captures element scrolling with throttling", () => {
    const { actions } = setup(
      `<div id="scroller" style="overflow:auto;height:100px">${"<p>row</p>".repeat(40)}</div>`,
    );
    const scroller = document.getElementById("scroller")!;
    Object.defineProperty(scroller, "scrollTop", { value: 120, configurable: true });
    scroller.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(50);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "scroll",
      target: "element",
      x: 0,
      y: 120,
    });
  });

  it("records Enter on an editable composer after the typed text", () => {
    const { actions } = setup(
      `<textarea id="chat" aria-label="Message"></textarea>`,
    );
    const chat = document.getElementById("chat")!;
    type(chat, "hi");
    chat.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        composed: true,
        cancelable: true,
      }),
    );
    vi.advanceTimersByTime(100);
    expect(actions.map((action) => action.type)).toEqual(["input", "key"]);
    expect(actions[1]).toMatchObject({ type: "key", key: "Enter" });
    expect(workflowActionSchema.safeParse(actions[1]).success).toBe(true);
  });

  it("does not record Enter in a sensitive field", () => {
    const { actions } = setup(
      `<label for="pw">Password</label><input id="pw" type="password" />`,
    );
    const password = document.getElementById("pw")!;
    type(password, "hunter2");
    password.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        composed: true,
      }),
    );
    vi.advanceTimersByTime(100);
    expect(actions.some((action) => action.type === "key")).toBe(false);
    expect(JSON.stringify(actions)).not.toContain("hunter2");
  });

  it("stops capturing while paused", () => {
    const { recorder, actions } = setup(`<button id="b">Run</button>`);
    const button = document.getElementById("b")!;
    recorder.setPaused(true);
    click(button);
    vi.advanceTimersByTime(200);
    expect(actions).toHaveLength(0);

    recorder.setPaused(false);
    click(button);
    vi.advanceTimersByTime(100);
    expect(actions).toHaveLength(1);
  });

  it("preserves interaction order between a click and typing", () => {
    const { actions } = setup(`
      <button id="b">Run</button><input id="i" />
    `);
    click(document.getElementById("b")!);
    type(document.getElementById("i")!, "hello");
    vi.advanceTimersByTime(100);
    expect(actions.map((action) => action.type)).toEqual(["click", "input"]);
  });

  it("emits only schema-valid actions", () => {
    const { actions, errors } = setup(`
      <button id="b">Run</button><input id="i" /><select id="s"><option>x</option></select>
    `);
    click(document.getElementById("b")!);
    type(document.getElementById("i")!, "hello");
    vi.advanceTimersByTime(100);
    expect(errors).toHaveLength(0);
    for (const action of actions) {
      expect(workflowActionSchema.safeParse(action).success).toBe(true);
    }
  });
});
