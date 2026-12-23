import type { WorkflowAction } from "@trace/workflow-schema";
import { isContentEditableElement } from "../lib/dom";
import {
  isElementEnabled,
  isElementVisible,
  resolveActionTarget,
  type CandidateReport,
  type ResolveResult,
} from "./resolve";

export type ReplayErrorCode =
  | "not_found"
  | "ambiguous"
  | "not_visible"
  | "disabled"
  | "low_confidence"
  | "needs_user_input"
  | "unsupported_action"
  | "timeout"
  | "execution_error"
  | "route_not_applied"
  | "navigation_failed"
  | "content_unresponsive"
  | "origin_mismatch";

export interface ReplayStepResult {
  status: "succeeded" | "failed" | "paused";
  errorCode?: ReplayErrorCode;
  message: string;
  confidence?: number;
  strategy?: string;
  candidates?: CandidateReport[];
  /** The recipient's actual viewport when the step ran. */
  viewport?: { width: number; height: number };
  /** The tab URL observed when the step failed. */
  pageUrl?: string;
}

export interface ExecuteOptions {
  document: Document;
  window: Window;
  timeoutMs?: number;
  elementWaitMs?: number;
  pollIntervalMs?: number;
}

const FAILURE_CODES: Record<
  Exclude<ResolveResult["status"], "resolved">,
  ReplayErrorCode
> = {
  not_found: "not_found",
  ambiguous: "ambiguous",
  not_visible: "not_visible",
  disabled: "disabled",
  low_confidence: "low_confidence",
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function failureFromResolve(result: ResolveResult): ReplayStepResult {
  return {
    status: "failed",
    errorCode:
      result.status === "resolved" ? "execution_error" : FAILURE_CODES[result.status],
    message: result.message,
    confidence: result.confidence,
    ...(result.strategy ? { strategy: result.strategy } : {}),
    candidates: result.candidates,
  };
}

async function resolveWithWait(
  action: WorkflowAction,
  options: ExecuteOptions,
): Promise<ResolveResult> {
  const waitMs = Math.min(
    options.elementWaitMs ?? 5000,
    options.timeoutMs ?? 30_000,
  );
  const deadline = Date.now() + waitMs;
  const pollInterval = options.pollIntervalMs ?? 200;
  let result = resolveActionTarget(action, { document: options.document });
  while (
    (result.status === "not_found" || result.status === "not_visible") &&
    Date.now() < deadline
  ) {
    await sleep(pollInterval);
    result = resolveActionTarget(action, { document: options.document });
  }
  return result;
}

function highlight(element: Element): void {
  const html = element as HTMLElement;
  if (!html.style) return;
  const previousOutline = html.style.getPropertyValue("outline");
  const previousOffset = html.style.getPropertyValue("outline-offset");
  html.style.setProperty("outline", "3px solid #7C5CFF", "important");
  html.style.setProperty("outline-offset", "2px", "important");
  setTimeout(() => {
    if (previousOutline) html.style.setProperty("outline", previousOutline);
    else html.style.removeProperty("outline");
    if (previousOffset) html.style.setProperty("outline-offset", previousOffset);
    else html.style.removeProperty("outline-offset");
  }, 1200);
}

function dispatchInputEvents(element: Element): void {
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
}

/**
 * Rich editors (ProseMirror, Lexical, Draft.js) ignore a plain textContent
 * assignment. execCommand("insertText") goes through the browser editing
 * pipeline so beforeinput/input reach the editor. The textContent fallback is
 * only for environments without execCommand (e.g. jsdom tests).
 */
function insertIntoContentEditable(element: HTMLElement, value: string): void {
  element.focus();
  const document = element.ownerDocument;
  const selection = document.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  let inserted = false;
  try {
    inserted = document.execCommand("insertText", false, value);
  } catch {
    inserted = false;
  }
  if (!inserted) {
    element.textContent = value;
    element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  }
}

function pressKey(element: Element, key: "Enter" | "Escape" | "Tab"): void {
  const target = element as HTMLElement;
  target.focus();
  const init: KeyboardEventInit = {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  target.dispatchEvent(new KeyboardEvent("keydown", init));
  if (key === "Enter") {
    target.dispatchEvent(new KeyboardEvent("keypress", init));
  }
  target.dispatchEvent(new KeyboardEvent("keyup", init));
}

function setNativeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const prototype =
    element.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (setter) setter.call(element, value);
  else element.value = value;
}

function applySelect(select: HTMLSelectElement, value: string): boolean {
  if (select.multiple) {
    const wanted = new Set(value.split(", "));
    for (const option of Array.from(select.options)) {
      option.selected = wanted.has(option.value);
    }
    return true;
  }
  const setter = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  )?.set;
  if (setter) setter.call(select, value);
  else select.value = value;
  return select.value === value;
}

function isSameDocumentRoute(current: string, target: string): boolean {
  try {
    return new URL(current).origin === new URL(target).origin;
  } catch {
    return false;
  }
}

export async function executeReplayStep(
  action: WorkflowAction,
  options: ExecuteOptions,
): Promise<ReplayStepResult> {
  const result = await executeReplayStepInternal(action, options);
  return {
    ...result,
    viewport: {
      width: Math.max(1, Math.min(20_000, Math.round(options.window.innerWidth || 1))),
      height: Math.max(1, Math.min(20_000, Math.round(options.window.innerHeight || 1))),
    },
  };
}

async function executeReplayStepInternal(
  action: WorkflowAction,
  options: ExecuteOptions,
): Promise<ReplayStepResult> {
  const { document, window } = options;

  if (action.type === "navigation") {
    return {
      status: "failed",
      errorCode: "unsupported_action",
      message: "Document navigation is executed by the background controller.",
    };
  }

  if (action.type === "wait") {
    const timeout = Math.min(
      action.waitFor.timeoutMs,
      options.timeoutMs ?? action.waitFor.timeoutMs,
    );
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const urlOk = action.waitFor.url
        ? window.location.href.startsWith(action.waitFor.url)
        : true;
      let selectorOk = true;
      if (action.waitFor.selectorVisible) {
        try {
          selectorOk = document.querySelector(action.waitFor.selectorVisible) !== null;
        } catch {
          selectorOk = false;
        }
      }
      if (urlOk && selectorOk) {
        return { status: "succeeded", message: "Wait condition satisfied." };
      }
      await sleep(options.pollIntervalMs ?? 200);
    }
    return {
      status: "failed",
      errorCode: "timeout",
      message: "The wait condition was not met before the timeout.",
    };
  }

  if (action.type === "spa_route") {
    if (!isSameDocumentRoute(window.location.href, action.toUrl)) {
      return {
        status: "failed",
        errorCode: "unsupported_action",
        message: "Cross-origin route changes must be navigation steps.",
      };
    }
    try {
      window.history.pushState({}, "", action.toUrl);
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
      if (typeof HashChangeEvent === "function" && new URL(action.toUrl).hash) {
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
      return { status: "succeeded", message: "Route change applied." };
    } catch {
      return {
        status: "failed",
        errorCode: "route_not_applied",
        message: "The route change could not be applied.",
      };
    }
  }

  if (action.type === "scroll" && action.target === "window") {
    window.scrollTo({ left: action.x, top: action.y, behavior: "auto" });
    return { status: "succeeded", message: "Scrolled the window." };
  }

  const resolved = await resolveWithWait(action, options);
  if (resolved.status !== "resolved" || !resolved.element) {
    return failureFromResolve(resolved);
  }
  const element = resolved.element;
  if (!isElementVisible(element)) {
    return {
      status: "failed",
      errorCode: "not_visible",
      message: "The resolved element is not visible.",
      confidence: resolved.confidence,
    };
  }
  if (!isElementEnabled(element)) {
    return {
      status: "failed",
      errorCode: "disabled",
      message: "The resolved element is disabled.",
      confidence: resolved.confidence,
    };
  }
  highlight(element);

  const meta = {
    confidence: resolved.confidence,
    ...(resolved.strategy ? { strategy: resolved.strategy } : {}),
  };

  try {
    switch (action.type) {
      case "click": {
        (element as HTMLElement).click();
        return { status: "succeeded", message: "Clicked the element.", ...meta };
      }
      case "dblclick": {
        const init = {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          detail: 1,
        };
        element.dispatchEvent(new MouseEvent("click", init));
        element.dispatchEvent(new MouseEvent("click", { ...init, detail: 2 }));
        element.dispatchEvent(new MouseEvent("dblclick", { ...init, detail: 2 }));
        return { status: "succeeded", message: "Double-clicked the element.", ...meta };
      }
      case "input": {
        if (action.sensitive || !action.valueIncluded) {
          (element as HTMLElement).focus();
          return {
            status: "paused",
            errorCode: "needs_user_input",
            message:
              "Enter this value yourself in the page, then resume. TRACE never fills sensitive or unapproved fields.",
            ...meta,
          };
        }
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          setNativeValue(element, action.value ?? "");
          dispatchInputEvents(element);
        } else if (isContentEditableElement(element)) {
          insertIntoContentEditable(element as HTMLElement, action.value ?? "");
        }
        return { status: "succeeded", message: "Filled the approved value.", ...meta };
      }
      case "select": {
        if (action.sensitive || !action.valueIncluded) {
          (element as HTMLElement).focus();
          return {
            status: "paused",
            errorCode: "needs_user_input",
            message: "Choose this value yourself, then resume.",
            ...meta,
          };
        }
        if (!(element instanceof HTMLSelectElement)) {
          return {
            status: "failed",
            errorCode: "execution_error",
            message: "The target is not a select element.",
            ...meta,
          };
        }
        if (!applySelect(element, action.value ?? "")) {
          return {
            status: "failed",
            errorCode: "execution_error",
            message: "The recorded option no longer exists.",
            ...meta,
          };
        }
        dispatchInputEvents(element);
        return { status: "succeeded", message: "Selected the approved option.", ...meta };
      }
      case "checkbox":
      case "radio": {
        if (
          element instanceof HTMLInputElement &&
          element.checked !== action.checked
        ) {
          element.click();
        }
        return { status: "succeeded", message: "Set the control state.", ...meta };
      }
      case "scroll": {
        element.scrollTo({ left: action.x, top: action.y, behavior: "auto" });
        return { status: "succeeded", message: "Scrolled the element.", ...meta };
      }
      case "submit": {
        if (element instanceof HTMLFormElement) {
          element.requestSubmit();
        } else {
          const form = (element as { form?: HTMLFormElement | null }).form;
          if (form) form.requestSubmit(element as HTMLElement);
          else (element as HTMLElement).click();
        }
        return { status: "succeeded", message: "Submitted the form.", ...meta };
      }
      case "key":
        pressKey(element, action.key);
        return {
          status: "succeeded",
          message: `Pressed ${action.key}.`,
          ...meta,
        };
    }
  } catch {
    return {
      status: "failed",
      errorCode: "execution_error",
      message: "The action could not be executed on this element.",
      ...meta,
    };
  }
}
