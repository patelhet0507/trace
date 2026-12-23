import { workflowActionSchema, type WorkflowAction } from "@trace/workflow-schema";
import {
  buildCssPath,
  buildElementFingerprint,
  buildLocatorCandidates,
  getAccessibleName,
} from "./fingerprint";
import { isHiddenElement, isSensitiveElement } from "./sensitive";
import { isContentEditableElement } from "../lib/dom";
import { sanitizeRecordedUrl } from "../lib/url";

export interface PendingValueRequest {
  actionId: string;
  label: string;
  kind: "input" | "select";
}

export interface ValueDecision {
  actionId: string;
  approved: boolean;
  value?: string;
}

export interface ActionRecorderOptions {
  document: Document;
  window: Window;
  onAction: (action: WorkflowAction) => void;
  /** The toolbar shows these; values stay in content-script memory only. */
  onValueDecisionRequest?: (request: PendingValueRequest) => void;
  onValueDecision?: (decision: ValueDecision) => void;
  onError?: (error: Error) => void;
  toolbarHost?: HTMLElement | null;
  now?: () => Date;
  makeId?: () => string;
  /** Real browser default is true; tests can dispatch synthetic events. */
  requireTrustedEvents?: boolean;
  inputDebounceMs?: number;
  clickDelayMs?: number;
  scrollThrottleMs?: number;
}

interface PendingClick {
  action: WorkflowAction;
  element: Element;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingInput {
  element: Element;
  actionId: string;
  value: string;
  sensitive: boolean;
  kind: "input" | "select";
  timer: ReturnType<typeof setTimeout>;
}

interface PendingApproval extends PendingValueRequest {
  value: string;
}

interface ScrollSample {
  target: Window | Element;
  element?: Element;
  x: number;
  y: number;
}

const MAX_PENDING_APPROVALS = 5;

function defaultMakeId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Captures real DOM interactions into schema-valid TRACE actions.
 *
 * - Values are never captured by default. Ordinary values are held in memory
 *   and offered for explicit per-field approval; sensitive values are never
 *   read into memory at all.
 * - Clicks are delayed briefly so a double-click replaces them.
 * - Actions are emitted in interaction order.
 */
export class ActionRecorder {
  private readonly options: Required<
    Pick<
      ActionRecorderOptions,
      | "document"
      | "window"
      | "onAction"
      | "now"
      | "makeId"
      | "requireTrustedEvents"
      | "inputDebounceMs"
      | "clickDelayMs"
      | "scrollThrottleMs"
    >
  > &
    ActionRecorderOptions;

  private cleanups: Array<() => void> = [];
  private started = false;
  private paused = false;
  private pendingClick: PendingClick | null = null;
  private pendingInputs = new Map<Element, PendingInput>();
  private pendingApprovals = new Map<string, PendingApproval>();
  private scrollSamples = new Map<string, ScrollSample>();
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastScroll = new Map<string, { x: number; y: number }>();

  constructor(options: ActionRecorderOptions) {
    this.options = {
      now: () => new Date(),
      makeId: defaultMakeId,
      requireTrustedEvents: true,
      inputDebounceMs: 450,
      clickDelayMs: 350,
      scrollThrottleMs: 250,
      ...options,
    };
  }

  private readonly onClick = (event: Event) => this.handleClick(event as MouseEvent);
  private readonly onDoubleClick = (event: Event) =>
    this.handleDoubleClick(event as MouseEvent);
  private readonly onInput = (event: Event) => this.handleInput(event);
  private readonly onChange = (event: Event) => this.handleChange(event);
  private readonly onSubmit = (event: Event) => this.handleSubmit(event);
  private readonly onKeyDown = (event: Event) => this.handleKeyDown(event as KeyboardEvent);
  private readonly onScroll = (event: Event) => this.handleScroll(event);
  private readonly onPageHide = () => this.flushAll();
  private readonly onVisibilityChange = () => {
    if (this.options.document.visibilityState === "hidden") this.flushAll();
  };

  start(): void {
    if (this.started) return;
    this.started = true;
    const { document, window } = this.options;
    this.listen(window, "pagehide", this.onPageHide, true);
    this.listen(document, "visibilitychange", this.onVisibilityChange, true);
    this.listen(document, "click", this.onClick, true);
    this.listen(document, "dblclick", this.onDoubleClick, true);
    this.listen(document, "input", this.onInput, true);
    this.listen(document, "change", this.onChange, true);
    this.listen(document, "submit", this.onSubmit, true);
    this.listen(document, "keydown", this.onKeyDown, true);
    this.listen(window, "scroll", this.onScroll, { capture: true, passive: true });
  }

  stop(): void {
    if (!this.started) return;
    this.flushAll();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.started = false;
    this.paused = false;
    this.pendingApprovals.clear();
  }

  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    if (paused) this.flushAll();
    this.paused = paused;
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** Approve one ordinary value. Sensitive values never enter this map. */
  approveValue(actionId: string): boolean {
    const pending = this.pendingApprovals.get(actionId);
    if (!pending) return false;
    this.pendingApprovals.delete(actionId);
    this.options.onValueDecision?.({
      actionId,
      approved: true,
      value: pending.value,
    });
    return true;
  }

  denyValue(actionId: string): boolean {
    const pending = this.pendingApprovals.get(actionId);
    if (!pending) return false;
    this.pendingApprovals.delete(actionId);
    this.options.onValueDecision?.({ actionId, approved: false });
    return true;
  }

  pendingApprovalCount(): number {
    return this.pendingApprovals.size;
  }

  private listen(
    target: EventTarget,
    type: string,
    handler: EventListener,
    options?: boolean | AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler, options);
    this.cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  private canRecord(event: Event): boolean {
    if (!this.started || this.paused) return false;
    if (this.options.requireTrustedEvents && !event.isTrusted) return false;
    return !this.isToolbarEvent(event);
  }

  private isToolbarEvent(event: Event): boolean {
    const host = this.options.toolbarHost;
    if (!host) return false;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.includes(host)) return true;
    return event.target instanceof Node && host.contains(event.target);
  }

  private targetElement(event: Event): Element | null {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const node of path) {
      if (node && (node as Node).nodeType === 1) return node as Element;
    }
    return event.target instanceof Element ? event.target : null;
  }

  private isIgnoredTarget(element: Element): boolean {
    if (element === this.options.document.documentElement) return true;
    if (element === this.options.document.body) return true;
    return isHiddenElement(element);
  }

  private pageContext(): {
    url: string;
    origin: string;
    title: string;
    viewport: { width: number; height: number };
  } | null {
    const { location } = this.options.window;
    if (location.protocol !== "http:" && location.protocol !== "https:") return null;
    const sanitizedUrl = sanitizeRecordedUrl(location.href);
    if (!sanitizedUrl || sanitizedUrl.length > 2048) return null;
    const width =
      this.options.window.innerWidth ||
      this.options.document.documentElement.clientWidth ||
      1;
    const height =
      this.options.window.innerHeight ||
      this.options.document.documentElement.clientHeight ||
      1;
    return {
      url: sanitizedUrl,
      origin: location.origin,
      title: this.options.document.title.slice(0, 300),
      viewport: {
        width: Math.max(1, Math.min(20_000, Math.floor(width))),
        height: Math.max(1, Math.min(20_000, Math.floor(height))),
      },
    };
  }

  private sharedFields(): {
    id: string;
    sequence: number;
    timestamp: string;
    url: string;
    pageTitle: string;
    origin: string;
    viewport: { width: number; height: number };
  } | null {
    const page = this.pageContext();
    if (!page) return null;
    return {
      id: this.options.makeId().slice(0, 64),
      sequence: 0,
      timestamp: this.options.now().toISOString(),
      url: page.url,
      pageTitle: page.title,
      origin: page.origin,
      viewport: page.viewport,
    };
  }

  private modifiers(event: MouseEvent | KeyboardEvent) {
    return {
      alt: event.altKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      shift: event.shiftKey,
    };
  }

  private emit(action: WorkflowAction): void {
    const parsed = workflowActionSchema.safeParse(action);
    if (!parsed.success) {
      this.options.onError?.(new Error("A recorded action failed schema validation"));
      return;
    }
    this.options.onAction(parsed.data);
  }

  private handleClick(event: MouseEvent): void {
    if (!this.canRecord(event)) return;
    // detail > 1 means this click is part of a multi-click; dblclick handles it.
    if (event.detail > 1) return;
    const element = this.targetElement(event);
    if (!element || this.isIgnoredTarget(element)) return;

    this.flushPendingClicks();
    this.flushPendingInputs();

    const action = this.buildPointerAction(event, element, "click");
    if (!action) return;
    const pending: PendingClick = {
      action,
      element,
      timer: setTimeout(() => this.flushPendingClicks(), this.options.clickDelayMs),
    };
    this.pendingClick = pending;
  }

  private handleDoubleClick(event: MouseEvent): void {
    if (!this.canRecord(event)) return;
    const element = this.targetElement(event);
    if (!element || this.isIgnoredTarget(element)) return;

    // The first click of this pair is still pending; replace it with dblclick.
    this.cancelPendingClick();
    this.flushPendingInputs();
    const action = this.buildPointerAction(event, element, "dblclick");
    if (action) this.emit(action);
  }

  private buildPointerAction(
    event: MouseEvent,
    element: Element,
    type: "click" | "dblclick",
  ): WorkflowAction | null {
    const shared = this.sharedFields();
    if (!shared) return null;
    const common = {
      ...shared,
      element: buildElementFingerprint(element),
      locators: buildLocatorCandidates(element),
      clickPoint: {
        x: Math.max(0, Math.round(event.clientX)),
        y: Math.max(0, Math.round(event.clientY)),
      },
      button:
        event.button === 1 ? ("middle" as const) : event.button === 2 ? ("right" as const) : ("left" as const),
      modifiers: this.modifiers(event),
    };
    return type === "click"
      ? { ...common, type: "click" }
      : { ...common, type: "dblclick" };
  }

  private flushPendingClicks(): void {
    const pending = this.pendingClick;
    if (!pending) return;
    this.pendingClick = null;
    clearTimeout(pending.timer);
    this.emit(pending.action);
  }

  private cancelPendingClick(): void {
    const pending = this.pendingClick;
    if (!pending) return;
    this.pendingClick = null;
    clearTimeout(pending.timer);
  }

  private handleInput(event: Event): void {
    if (!this.canRecord(event)) return;
    const element = this.targetElement(event);
    if (!element || this.isIgnoredTarget(element)) return;
    const tag = element.tagName;
    if (tag === "SELECT") return;
    if (tag === "INPUT") {
      const type = (element as HTMLInputElement).type.toLowerCase();
      if (type === "checkbox" || type === "radio") return;
      if (type === "hidden" || type === "file") return;
    } else if (tag !== "TEXTAREA" && !isContentEditableElement(element)) {
      return;
    }

    this.flushPendingClicks();
    this.flushPendingInputs(element);

    const sensitive = isSensitiveElement(element);
    const rawValue = sensitive ? "" : this.readEditableValue(element);
    const existing = this.pendingInputs.get(element);
    if (existing) clearTimeout(existing.timer);
    const actionId = existing?.actionId ?? this.options.makeId().slice(0, 64);
    const pending: PendingInput = {
      element,
      actionId,
      value: rawValue,
      sensitive,
      kind: "input",
      timer: setTimeout(
        () => this.flushInput(element),
        this.options.inputDebounceMs,
      ),
    };
    this.pendingInputs.set(element, pending);
  }

  private handleChange(event: Event): void {
    if (!this.canRecord(event)) return;
    const element = this.targetElement(event);
    if (!element || this.isIgnoredTarget(element)) return;

    if (element.tagName === "SELECT") {
      // The opening click is redundant for replay; the select action carries
      // the chosen value.
      this.cancelPendingClick();
      this.flushPendingInputs();
      this.recordSelect(element as HTMLSelectElement);
      return;
    }
    if (element.tagName === "INPUT") {
      const input = element as HTMLInputElement;
      const type = input.type.toLowerCase();
      if (type === "checkbox" || type === "radio") {
        // Replaying both the click and the toggle would flip the control twice.
        this.cancelPendingClick();
        this.flushPendingInputs();
        this.recordToggle(input, type);
        return;
      }
    }
    if (this.pendingInputs.has(element)) this.flushInput(element);
  }

  /**
   * Records approved keyboard actions on editable targets (chat composers,
   * textareas, contenteditable). Typing itself is captured by input events;
   * Enter is how many composers send a message.
   */
  private handleKeyDown(event: KeyboardEvent): void {
    if (!this.canRecord(event)) return;
    if (event.repeat || event.isComposing) return;
    if (event.key !== "Enter" && event.key !== "Escape" && event.key !== "Tab") return;
    const element = this.targetElement(event);
    if (!element || this.isIgnoredTarget(element)) return;
    if (isSensitiveElement(element)) return;

    const editable =
      element.tagName === "INPUT" ||
      element.tagName === "TEXTAREA" ||
      isContentEditableElement(element);
    if (!editable) return;

    // Enter in a normal form control is captured as a form submit instead.
    if (
      event.key === "Enter" &&
      element.tagName === "INPUT" &&
      element.closest("form")
    ) {
      return;
    }

    this.flushPendingClicks();
    this.flushPendingInputs();

    const shared = this.sharedFields();
    if (!shared) return;
    const action: WorkflowAction = {
      ...shared,
      type: "key",
      key: event.key as "Enter" | "Escape" | "Tab",
      element: buildElementFingerprint(element),
      locators: buildLocatorCandidates(element),
      modifiers: this.modifiers(event),
    };
    this.emit(action);
  }

  private readEditableValue(element: Element): string {
    if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
      return (element as HTMLInputElement | HTMLTextAreaElement).value.slice(0, 5000);
    }
    return (element.textContent ?? "").slice(0, 5000);
  }

  private flushInput(element: Element): void {
    const pending = this.pendingInputs.get(element);
    if (!pending) return;
    this.pendingInputs.delete(element);
    clearTimeout(pending.timer);

    const shared = this.sharedFields();
    if (!shared) return;
    const action: WorkflowAction = {
      ...shared,
      type: "input",
      inputType: this.inputTypeOf(element),
      element: buildElementFingerprint(element),
      locators: buildLocatorCandidates(element),
      sensitive: pending.sensitive,
      valueIncluded: false,
      userApproved: false,
      redacted: true,
    };
    this.emit(action);

    if (!pending.sensitive && pending.value.length > 0) {
      this.offerValueApproval({
        actionId: pending.actionId,
        label: this.fieldLabel(element),
        kind: "input",
        value: pending.value,
      });
    }
  }

  private inputTypeOf(element: Element): string {
    if (element.tagName === "INPUT") return (element as HTMLInputElement).type.slice(0, 40);
    if (element.tagName === "TEXTAREA") return "textarea";
    if (isContentEditableElement(element)) return "contenteditable";
    return element.tagName.toLowerCase();
  }

  private fieldLabel(element: Element): string {
    const name = getAccessibleName(element);
    if (name) return name.slice(0, 60);
    return element.tagName.toLowerCase();
  }

  private offerValueApproval(approval: PendingApproval): void {
    if (this.pendingApprovals.size >= MAX_PENDING_APPROVALS) return;
    this.pendingApprovals.set(approval.actionId, approval);
    this.options.onValueDecisionRequest?.({
      actionId: approval.actionId,
      label: approval.label,
      kind: approval.kind,
    });
  }

  private flushPendingInputs(except?: Element): void {
    for (const element of [...this.pendingInputs.keys()]) {
      if (element === except) continue;
      this.flushInput(element);
    }
  }

  private recordSelect(select: HTMLSelectElement): void {
    const shared = this.sharedFields();
    if (!shared) return;
    const sensitive = isSensitiveElement(select);
    const selectedValues = sensitive
      ? ""
      : Array.from(select.selectedOptions)
          .map((option) => option.value)
          .join(", ")
          .slice(0, 5000);
    const actionId = this.options.makeId().slice(0, 64);

    const action: WorkflowAction = {
      ...shared,
      id: actionId,
      type: "select",
      element: buildElementFingerprint(select),
      locators: buildLocatorCandidates(select),
      sensitive,
      valueIncluded: false,
      userApproved: false,
      redacted: true,
    };
    this.emit(action);
    if (!sensitive && selectedValues.length > 0) {
      this.offerValueApproval({
        actionId,
        label: this.fieldLabel(select),
        kind: "select",
        value: selectedValues,
      });
    }
  }

  private recordToggle(input: HTMLInputElement, type: "checkbox" | "radio"): void {
    const shared = this.sharedFields();
    if (!shared) return;
    const common = {
      ...shared,
      element: buildElementFingerprint(input),
      locators: buildLocatorCandidates(input),
      checked: input.checked,
    };
    this.emit(
      type === "checkbox"
        ? { ...common, type: "checkbox" }
        : { ...common, type: "radio" },
    );
  }

  private handleSubmit(event: Event): void {
    if (!this.canRecord(event)) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;

    // The click that triggered this submit is redundant for replay.
    this.cancelPendingClick();
    this.flushPendingInputs();

    const submitEvent = event as SubmitEvent;
    const submitter =
      submitEvent.submitter && submitEvent.submitter.nodeType === 1
        ? (submitEvent.submitter as Element)
        : form;
    const shared = this.sharedFields();
    if (!shared) return;

    let formUrl: string | undefined;
    try {
      const url = new URL(sanitizeRecordedUrl(form.action));
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.href.length <= 2048
      ) {
        formUrl = url.href;
      }
    } catch {
      formUrl = undefined;
    }

    const action: WorkflowAction = {
      ...shared,
      type: "submit",
      element: buildElementFingerprint(submitter),
      locators: buildLocatorCandidates(submitter),
      ...(formUrl ? { formUrl } : {}),
    };
    this.emit(action);
  }

  private handleScroll(event: Event): void {
    if (!this.canRecord(event)) return;
    const rawTarget = event.target;
    const isWindow =
      rawTarget === this.options.document ||
      rawTarget === this.options.window ||
      rawTarget === this.options.document.documentElement;
    let target: Window | Element;
    let element: Element | undefined;
    let x: number;
    let y: number;

    if (isWindow) {
      target = this.options.window;
      x = Math.round(this.options.window.scrollX);
      y = Math.round(this.options.window.scrollY);
    } else if (rawTarget && (rawTarget as Node).nodeType === 1) {
      element = rawTarget as Element;
      if (this.isIgnoredTarget(element)) return;
      target = element;
      x = Math.round(element.scrollLeft);
      y = Math.round(element.scrollTop);
    } else {
      return;
    }

    const key = target === this.options.window ? "window" : `el:${buildCssPath(element!)}`;
    this.scrollSamples.set(key, {
      target,
      ...(element ? { element } : {}),
      x: Math.max(0, Math.min(1_000_000, x)),
      y: Math.max(0, Math.min(1_000_000, y)),
    });
    if (this.scrollTimer === null) {
      this.scrollTimer = setTimeout(
        () => this.flushScrolls(),
        this.options.scrollThrottleMs,
      );
    }
  }

  private flushScrolls(): void {
    if (this.scrollTimer !== null) {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = null;
    }
    for (const [key, sample] of this.scrollSamples) {
      const previous = this.lastScroll.get(key);
      if (previous && previous.x === sample.x && previous.y === sample.y) continue;
      this.lastScroll.set(key, { x: sample.x, y: sample.y });

      const shared = this.sharedFields();
      if (!shared) continue;
      if (sample.target === this.options.window) {
        this.emit({
          ...shared,
          type: "scroll",
          x: sample.x,
          y: sample.y,
          target: "window",
          locators: [],
        });
      } else if (sample.element) {
        this.emit({
          ...shared,
          type: "scroll",
          x: sample.x,
          y: sample.y,
          target: "element",
          element: buildElementFingerprint(sample.element),
          locators: buildLocatorCandidates(sample.element),
        });
      }
    }
    this.scrollSamples.clear();
  }

  public flushNow(): void {
    this.flushAll();
  }

  private flushAll(): void {
    this.flushPendingClicks();
    this.flushPendingInputs();
    this.flushScrolls();
  }
}
