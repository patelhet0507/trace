import type { PendingValueRequest } from "./recorder";

export interface ToolbarState {
  status: "recording" | "paused";
  elapsedMs: number;
  actionCount: number;
}

export interface ToolbarCallbacks {
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onApproveValue: (actionId: string) => void;
  onDenyValue: (actionId: string) => void;
}

const STYLES = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .wrap {
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 12px;
    color: #eef2ff;
    direction: ltr;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    pointer-events: none;
  }
  .bar, .values-panel {
    pointer-events: auto;
    background: #0b1120;
    border: 1px solid rgba(148, 163, 198, 0.22);
    box-shadow: 0 16px 40px rgba(2, 6, 18, 0.55);
    border-radius: 12px;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 8px 7px 11px;
    min-width: 245px;
  }
  .rec { display: flex; align-items: center; gap: 6px; font-weight: 700; letter-spacing: .08em; font-size: 10px; color: #ffb3bd; }
  .rec.paused { color: #f5d296; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: #ff5c74; box-shadow: 0 0 8px rgba(255,92,116,.8); animation: pulse 1.6s ease-in-out infinite; }
  .rec.paused .dot { background: #f5b84c; box-shadow: none; animation: none; }
  .time { font-variant-numeric: tabular-nums; color: #c8d1e5; font-size: 11px; }
  .count { color: #8d99b5; font-size: 10.5px; white-space: nowrap; }
  .spacer { flex: 1; }
  .btn {
    appearance: none;
    border: 1px solid transparent;
    background: rgba(255,255,255,.05);
    color: #c8d1e5;
    width: 26px; height: 26px;
    border-radius: 7px;
    display: grid; place-items: center;
    cursor: pointer;
    padding: 0;
  }
  .btn:hover { background: rgba(255,255,255,.1); color: #fff; }
  .btn svg { width: 12px; height: 12px; fill: currentColor; }
  .btn.stop:hover { background: rgba(255,92,116,.16); color: #ff8b9c; }
  .values-toggle {
    border: 1px solid rgba(124,92,255,.4);
    background: rgba(124,92,255,.14);
    color: #d3ccff;
    border-radius: 7px;
    font-size: 10px;
    font-weight: 700;
    padding: 4px 7px;
    cursor: pointer;
    white-space: nowrap;
  }
  .values-toggle:hover { background: rgba(124,92,255,.22); }
  .values-panel { width: 285px; padding: 10px; }
  .values-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
  .values-head strong { font-size: 11px; }
  .values-head span { font-size: 9.5px; color: #8d99b5; }
  .values-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; max-height: 150px; overflow: auto; }
  .value-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; background: rgba(255,255,255,.03); border: 1px solid rgba(148,163,198,.12); border-radius: 8px; padding: 6px 7px; }
  .value-label { font-size: 10.5px; color: #dbe2f3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 120px; }
  .value-kind { display: block; font-size: 8.5px; color: #8d99b5; text-transform: uppercase; letter-spacing: .08em; }
  .value-actions { display: flex; gap: 4px; }
  .mini { border-radius: 5px; border: 1px solid rgba(148,163,198,.2); background: transparent; color: #b9c3da; font-size: 9px; font-weight: 600; padding: 3px 5px; cursor: pointer; }
  .mini.include { border-color: rgba(61,220,151,.35); color: #8ef0c4; background: rgba(61,220,151,.08); }
  .mini:hover { filter: brightness(1.15); }
  .hint { margin: 7px 1px 0; font-size: 9px; line-height: 1.5; color: #8d99b5; }
  .error { margin-top: 6px; font-size: 10px; color: #ffb3bd; max-width: 260px; text-align: right; }
  @keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
`;

const ICONS = {
  pause:
    '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>',
  play: '<path d="M8 5v14l11-7z"></path>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"></rect>',
} as const;

function element<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(document: Document, kind: keyof typeof ICONS): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[kind];
  return svg;
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Floating recording toolbar. It lives in an open shadow root so page styles
 * cannot leak in, and it stops pointer/key events from reaching the page.
 */
export class RecordingToolbar {
  readonly host: HTMLElement;
  private readonly shadow: ShadowRoot;
  private readonly document: Document;
  private readonly callbacks: ToolbarCallbacks;
  private readonly dot: HTMLElement;
  private readonly statusLabel: HTMLElement;
  private readonly timeLabel: HTMLElement;
  private readonly countLabel: HTMLElement;
  private readonly transport: HTMLButtonElement;
  private readonly valuesToggle: HTMLButtonElement;
  private readonly valuesPanel: HTMLElement;
  private readonly valuesList: HTMLElement;
  private readonly errorLabel: HTMLElement;
  private readonly pending = new Map<string, PendingValueRequest>();
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private state: ToolbarState = { status: "recording", elapsedMs: 0, actionCount: 0 };

  constructor(document: Document, callbacks: ToolbarCallbacks) {
    this.document = document;
    this.callbacks = callbacks;
    this.host = document.createElement("div");
    this.host.setAttribute("data-trace-toolbar", "");
    for (const [property, value] of Object.entries({
      position: "fixed",
      top: "16px",
      right: "16px",
      left: "auto",
      bottom: "auto",
      "z-index": "2147483647",
      "pointer-events": "none",
      display: "block",
      width: "auto",
      height: "auto",
    })) {
      this.host.style.setProperty(property, value, "important");
    }
    this.shadow = this.host.attachShadow({ mode: "open" });
    const style = element(document, "style");
    style.textContent = STYLES;
    this.shadow.append(style);

    const wrap = element(document, "div", "wrap");
    const bar = element(document, "div", "bar");
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "TRACE recording toolbar");

    const rec = element(document, "span", "rec");
    this.dot = element(document, "span", "dot");
    this.statusLabel = element(document, "span", "", "REC");
    rec.append(this.dot, this.statusLabel);

    this.timeLabel = element(document, "span", "time", "00:00");
    this.countLabel = element(document, "span", "count", "0 actions");
    this.valuesToggle = element(document, "button", "values-toggle", "Values");
    this.valuesToggle.type = "button";
    this.valuesToggle.hidden = true;
    this.valuesToggle.setAttribute("aria-label", "Review pending input values");
    this.valuesToggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.valuesPanel.hidden = !this.valuesPanel.hidden;
    });

    this.transport = element(document, "button", "btn");
    this.transport.type = "button";
    this.transport.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.state.status === "recording") this.callbacks.onPause();
      else this.callbacks.onResume();
    });

    const stop = element(document, "button", "btn stop");
    stop.type = "button";
    stop.title = "Stop recording";
    stop.setAttribute("aria-label", "Stop recording");
    stop.append(icon(document, "stop"));
    stop.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.callbacks.onStop();
    });

    bar.append(
      rec,
      this.timeLabel,
      this.countLabel,
      this.valuesToggle,
      element(document, "span", "spacer"),
      this.transport,
      stop,
    );

    this.valuesPanel = element(document, "div", "values-panel");
    this.valuesPanel.hidden = true;
    const valuesHead = element(document, "div", "values-head");
    const valuesTitle = element(document, "strong", "", "Include input values?");
    const valuesHint = element(document, "span", "", "Held in memory only");
    valuesHead.append(valuesTitle, valuesHint);
    this.valuesList = element(document, "ul", "values-list");
    const hint = element(
      document,
      "p",
      "hint",
      "Sensitive fields are never offered. Included values are saved with this workflow.",
    );
    this.valuesPanel.append(valuesHead, this.valuesList, hint);

    this.errorLabel = element(document, "div", "error");
    this.errorLabel.hidden = true;

    wrap.append(bar, this.valuesPanel, this.errorLabel);
    this.shadow.append(wrap);

    // Composed events must not reach the page from the toolbar.
    for (const type of ["mousedown", "pointerdown", "click", "keydown", "keyup"]) {
      bar.addEventListener(type, (event) => event.stopPropagation());
      this.valuesPanel.addEventListener(type, (event) => event.stopPropagation());
    }

    this.renderTransport();
    this.render();
  }

  mount(): void {
    this.document.documentElement.append(this.host);
  }

  setState(state: ToolbarState): void {
    this.state = state;
    this.render();
  }

  addPendingValue(request: PendingValueRequest): void {
    this.pending.set(request.actionId, request);
    this.valuesToggle.hidden = false;
    if (this.pending.size === 1) this.valuesPanel.hidden = false;
    this.renderValues();
  }

  removePendingValue(actionId: string): void {
    this.pending.delete(actionId);
    if (this.pending.size === 0) {
      this.valuesToggle.hidden = true;
      this.valuesPanel.hidden = true;
    }
    this.renderValues();
  }

  showError(message: string): void {
    this.errorLabel.textContent = message;
    this.errorLabel.hidden = false;
    if (this.errorTimer !== null) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => {
      this.errorLabel.hidden = true;
      this.errorTimer = null;
    }, 4000);
  }

  destroy(): void {
    if (this.errorTimer !== null) clearTimeout(this.errorTimer);
    this.host.remove();
  }

  private render(): void {
    const paused = this.state.status === "paused";
    this.statusLabel.textContent = paused ? "PAUSED" : "REC";
    this.dot.parentElement?.classList.toggle("paused", paused);
    this.timeLabel.textContent = formatElapsed(this.state.elapsedMs);
    this.countLabel.textContent = `${this.state.actionCount} action${this.state.actionCount === 1 ? "" : "s"}`;
    this.valuesToggle.textContent =
      this.pending.size > 0 ? `Values (${this.pending.size})` : "Values";
    this.renderTransport();
  }

  private renderTransport(): void {
    const paused = this.state.status === "paused";
    this.transport.title = paused ? "Resume recording" : "Pause recording";
    this.transport.setAttribute("aria-label", paused ? "Resume recording" : "Pause recording");
    this.transport.replaceChildren(icon(this.document, paused ? "play" : "pause"));
  }

  private renderValues(): void {
    this.valuesList.textContent = "";
    for (const request of this.pending.values()) {
      const item = element(this.document, "li", "value-item");
      const copy = element(this.document, "div");
      const label = element(this.document, "div", "value-label", request.label);
      const kind = element(this.document, "span", "value-kind", request.kind);
      copy.append(label, kind);
      const actions = element(this.document, "div", "value-actions");
      const include = element(this.document, "button", "mini include", "Include");
      include.type = "button";
      include.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.callbacks.onApproveValue(request.actionId);
        this.removePendingValue(request.actionId);
      });
      const deny = element(this.document, "button", "mini", "Hide");
      deny.type = "button";
      deny.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.callbacks.onDenyValue(request.actionId);
        this.removePendingValue(request.actionId);
      });
      actions.append(include, deny);
      item.append(copy, actions);
      this.valuesList.append(item);
    }
    this.valuesToggle.textContent =
      this.pending.size > 0 ? `Values (${this.pending.size})` : "Values";
  }
}
