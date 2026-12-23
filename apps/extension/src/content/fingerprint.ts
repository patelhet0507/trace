import type {
  ElementContext,
  ElementFingerprint,
  ElementLocator,
} from "@trace/workflow-schema";
import { isContentEditableElement } from "../lib/dom";

const MAX_ATTRIBUTES = 12;
const STABLE_ATTRIBUTES = [
  "type",
  "placeholder",
  "aria-label",
  "role",
  "title",
  "autocomplete",
  "href",
] as const;

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function escapeAttributeValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function idSelector(id: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(id)) return `#${id}`;
  return `[id="${escapeAttributeValue(id)}"]`;
}

function rootOf(element: Element): Document | ShadowRoot {
  const root = element.getRootNode();
  if (root.nodeType === Node.DOCUMENT_NODE) return element.ownerDocument;
  return root as ShadowRoot;
}

function parentOf(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root.nodeType === Node.DOCUMENT_FRAGMENT_NODE
    ? (root as ShadowRoot).host
    : null;
}

function queryAll(root: Document | ShadowRoot, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function isUnique(root: Document | ShadowRoot, selector: string): boolean {
  return queryAll(root, selector).length === 1;
}

export function testIdOf(element: Element): string | undefined {
  return (
    element.getAttribute("data-testid") ??
    element.getAttribute("data-test-id") ??
    element.getAttribute("data-test") ??
    undefined
  );
}

const FORM_CONTROL_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA", "OPTION"]);

const NON_TEXT_SELECTOR =
  "input, textarea, select, option, [contenteditable], script, style, noscript, template";

/**
 * Visible text that is safe to store: excludes form controls, editable
 * regions (chat drafts, code editors) and non-rendered content.
 */
function safeVisibleText(element: Element): string {
  if (FORM_CONTROL_TAGS.has(element.tagName)) return "";
  if (isContentEditableElement(element)) return "";
  const document = element.ownerDocument;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const chunks: string[] = [];
  while (walker.nextNode()) {
  const text = walker.currentNode;
    const parent = text.parentElement;
    if (!parent) continue;
    if (parent.closest(NON_TEXT_SELECTOR)) continue;
    if (text.nodeValue) chunks.push(text.nodeValue);
  }
  return clip(collapse(chunks.join(" ")), 1000);
}

function sanitizedHref(element: Element, value: string): string | undefined {
  try {
    const url = new URL(value, element.baseURI);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    // Queries and fragments may carry tokens; keep only origin + path.
    return clip(`${url.origin}${url.pathname}`, 500);
  } catch {
    return undefined;
  }
}

function attributesOf(element: Element): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const name of STABLE_ATTRIBUTES) {
    const raw = element.getAttribute(name);
    if (!raw) continue;
    const value = name === "href" ? sanitizedHref(element, raw) : raw;
    if (!value) continue;
    attributes[name] = clip(value, 500);
    if (Object.keys(attributes).length >= MAX_ATTRIBUTES) break;
  }
  return attributes;
}

export function getRole(element: Element): string | undefined {
  const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = element.tagName;
  if (tag === "A") return element.hasAttribute("href") ? "link" : undefined;
  if (tag === "BUTTON") return "button";
  if (tag === "SELECT") {
    return (element as HTMLSelectElement).multiple ? "listbox" : "combobox";
  }
  if (tag === "TEXTAREA") return "textbox";
  if (tag === "INPUT") {
    const type = (element as HTMLInputElement).type.toLowerCase();
    const map: Record<string, string> = {
      button: "button",
      submit: "button",
      reset: "button",
      checkbox: "checkbox",
      radio: "radio",
      range: "slider",
      number: "spinbutton",
      search: "searchbox",
      email: "textbox",
      tel: "textbox",
      url: "textbox",
      text: "textbox",
      password: "textbox",
    };
    return map[type];
  }
  if ((element as HTMLElement).isContentEditable) return "textbox";
  if (/^H[1-6]$/.test(tag)) return "heading";
  const tagRoles: Record<string, string> = {
    FORM: "form",
    IMG: "img",
    NAV: "navigation",
    MAIN: "main",
    ASIDE: "complementary",
    HEADER: "banner",
    FOOTER: "contentinfo",
    TABLE: "table",
    UL: "list",
    OL: "list",
    LI: "listitem",
    DIALOG: "dialog",
  };
  return tagRoles[tag];
}

function findById(root: Document | ShadowRoot, id: string): Element | null {
  try {
    return root.querySelector(idSelector(id));
  } catch {
    return null;
  }
}

function labelText(element: Element): string {
  const root = rootOf(element);
  const pieces: string[] = [];
  const id = element.id;
  if (id) {
    for (const label of queryAll(root, `label[for="${escapeAttributeValue(id)}"]`)) {
      pieces.push(label.textContent ?? "");
    }
  }
  const wrapping = element.closest("label");
  if (wrapping) pieces.push(wrapping.textContent ?? "");
  return collapse(pieces.join(" "));
}

export function getAccessibleName(element: Element): string {
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const root = rootOf(element);
    const names = labelledBy
      .split(/\s+/)
      .map((id) => findById(root, id))
      .filter((reference): reference is Element => reference !== null)
      .map((reference) => collapse(reference.textContent ?? ""))
      .filter(Boolean);
    if (names.length > 0) return clip(names.join(" "), 300);
  }
  const ariaLabel = element.getAttribute("aria-label");
  if (ariaLabel?.trim()) return clip(collapse(ariaLabel), 300);

  const labelled = labelText(element);
  if (labelled) return clip(labelled, 300);

  const tag = element.tagName;
  if (tag === "INPUT") {
    const input = element as HTMLInputElement;
    if (["button", "submit", "reset"].includes(input.type) && input.value) {
      return clip(collapse(input.value), 300);
    }
  }
  if (tag === "IMG" || tag === "AREA") {
    const alt = element.getAttribute("alt");
    if (alt?.trim()) return clip(collapse(alt), 300);
  }
  const title = element.getAttribute("title");
  if (title?.trim()) return clip(collapse(title), 300);

  const text = safeVisibleText(element);
  if (text) return clip(text, 300);

  const placeholder = element.getAttribute("placeholder");
  if (placeholder?.trim()) return clip(collapse(placeholder), 300);
  return "";
}

function contextOf(element: Element | null): ElementContext | undefined {
  if (!element) return undefined;
  const context: ElementContext = { tag: clip(element.tagName.toLowerCase(), 60) };
  if (element.id) context.id = clip(element.id, 300);
  const role = getRole(element);
  if (role) context.role = clip(role, 100);
  const name = getAccessibleName(element);
  if (name) context.accessibleName = clip(name, 300);
  const text = safeVisibleText(element);
  if (text) context.text = clip(text, 500);
  const attributes = attributesOf(element);
  if (Object.keys(attributes).length > 0) context.attributes = attributes;
  return context;
}

export function buildCssPath(element: Element): string {
  const root = rootOf(element);
  const parts: string[] = [];
  let current: Element | null = element;
  while (current) {
    const currentElement: Element = current;
    if (currentElement.id && isUnique(root, idSelector(currentElement.id))) {
      parts.unshift(idSelector(currentElement.id));
      break;
    }
    let part = currentElement.tagName.toLowerCase();
    const parent: Element | null = currentElement.parentElement;
    if (parent) {
      const sameTag = Array.from(parent.children).filter(
        (child: Element) => child.tagName === currentElement.tagName,
      );
      if (sameTag.length > 1) {
        part += `:nth-of-type(${sameTag.indexOf(currentElement) + 1})`;
      }
    }
    parts.unshift(part);
    if (
      root.nodeType === Node.DOCUMENT_NODE &&
      currentElement === (root as Document).documentElement
    ) {
      break;
    }
    current = parent;
  }
  return clip(parts.join(" > "), 2000);
}

function shadowPathOf(element: Element): string[] {
  const path: string[] = [];
  let node: Node = element;
  while (true) {
    const root = node.getRootNode();
    if (root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE || !(root instanceof ShadowRoot)) {
      break;
    }
    path.unshift(clip(buildCssPath(root.host), 500));
    node = root.host;
  }
  return path.slice(-16);
}

const ROLE_SELECTORS: Record<string, string> = {
  button:
    'button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"]',
  link: 'a[href], [role="link"]',
  textbox:
    'input:not([type]), input[type="text"], input[type="email"], input[type="search"], input[type="tel"], input[type="url"], input[type="password"], textarea, [role="textbox"]',
  checkbox: 'input[type="checkbox"], [role="checkbox"]',
  radio: 'input[type="radio"], [role="radio"]',
  combobox: 'select:not([multiple]), [role="combobox"]',
  listbox: 'select[multiple], [role="listbox"]',
};

function countRoleNameMatches(
  root: Document | ShadowRoot,
  role: string,
  name: string,
): number {
  const selector = roleSelector(role);
  let count = 0;
  for (const candidate of queryAll(root, selector).slice(0, 500)) {
    if (getRole(candidate) === role && getAccessibleName(candidate) === name) {
      count += 1;
      if (count > 1) return 2;
    }
  }
  return count;
}

export function roleSelector(role: string): string {
  return ROLE_SELECTORS[role] ?? `[role="${escapeAttributeValue(role)}"]`;
}

function locator(
  strategy: ElementLocator["strategy"],
  values: Omit<ElementLocator, "strategy" | "score" | "uniqueAtCapture">,
  score: number,
  uniqueAtCapture: boolean,
): ElementLocator {
  return {
    strategy,
    ...values,
    score,
    uniqueAtCapture,
  } as ElementLocator;
}

export function buildLocatorCandidates(element: Element): ElementLocator[] {
  const root = rootOf(element);
  const tag = element.tagName.toLowerCase();
  const candidates: ElementLocator[] = [];
  const testId = testIdOf(element);

  if (testId) {
    const selector = `[data-testid="${escapeAttributeValue(testId)}"]`;
    const unique = isUnique(root, selector);
    candidates.push(locator("testid", { selector }, unique ? 98 : 80, unique));
  }

  if (element.id) {
    const selector = idSelector(element.id);
    const unique = isUnique(root, selector);
    candidates.push(locator("id", { selector }, unique ? 94 : 76, unique));
  }

  const role = getRole(element);
  const accessibleName = getAccessibleName(element);
  if (role && accessibleName) {
    const unique = countRoleNameMatches(root, role, accessibleName) === 1;
    candidates.push(
      locator(
        "role_name",
        {
          role: clip(role, 100),
          accessibleName: clip(accessibleName, 300),
        },
        unique ? 88 : 60,
        unique,
      ),
    );
  }

  const nameAttribute = element.getAttribute("name");
  if (nameAttribute) {
    const selector = `${tag}[name="${escapeAttributeValue(nameAttribute)}"]`;
    const unique = isUnique(root, selector);
    candidates.push(locator("attribute", { selector }, unique ? 80 : 58, unique));
  }

  const ariaLabel = element.getAttribute("aria-label");
  if (ariaLabel) {
    const selector = `${tag}[aria-label="${escapeAttributeValue(ariaLabel)}"]`;
    const unique = isUnique(root, selector);
    candidates.push(locator("attribute", { selector }, unique ? 78 : 56, unique));
  }

  const text = safeVisibleText(element);
  if (text) {
    const parent = parentOf(element);
    const parentSelector = parent ? buildCssPath(parent) : undefined;
    candidates.push(
      locator(
        "text_parent",
        {
          text: clip(text, 300),
          ...(parentSelector ? { selector: clip(parentSelector, 1024) } : {}),
        },
        62,
        false,
      ),
    );
  }

  const cssPath = buildCssPath(element);
  const cssUnique = isUnique(root, cssPath);
  candidates.push(locator("css_path", { selector: cssPath }, cssUnique ? 52 : 32, cssUnique));
  candidates.push(locator("visual", { selector: cssPath }, 14, false));

  const seen = new Set<string>();
  return candidates
    .filter((candidate) => {
      const key = `${candidate.strategy}:${candidate.selector ?? ""}:${candidate.role ?? ""}:${candidate.accessibleName ?? ""}:${candidate.text ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 10);
}

export function buildElementFingerprint(element: Element): ElementFingerprint {
  const fingerprint: ElementFingerprint = {
    tag: clip(element.tagName.toLowerCase(), 60),
    attributes: attributesOf(element),
  };
  if (element.id) fingerprint.id = clip(element.id, 300);
  const name = element.getAttribute("name");
  if (name) fingerprint.name = clip(name, 300);
  const testId = testIdOf(element);
  if (testId) fingerprint.testId = clip(testId, 300);
  const role = getRole(element);
  if (role) fingerprint.role = clip(role, 100);
  const accessibleName = getAccessibleName(element);
  if (accessibleName) fingerprint.accessibleName = clip(accessibleName, 300);
  const visibleText = safeVisibleText(element);
  if (visibleText) fingerprint.visibleText = clip(visibleText, 1000);
  const domPath = buildCssPath(element);
  if (domPath) fingerprint.domPath = domPath;
  const parent = contextOf(parentOf(element));
  if (parent) fingerprint.parent = parent;
  const neighbors = [contextOf(element.previousElementSibling), contextOf(element.nextElementSibling)].filter(
    (context): context is ElementContext => context !== undefined,
  );
  if (neighbors.length > 0) fingerprint.neighbors = neighbors.slice(0, 8);
  const shadowPath = shadowPathOf(element);
  if (shadowPath.length > 0) fingerprint.shadowPath = shadowPath;
  return fingerprint;
}
