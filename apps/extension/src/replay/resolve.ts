import type {
  ElementFingerprint,
  ElementLocator,
  LocatorStrategy,
  WorkflowAction,
} from "@trace/workflow-schema";
import {
  getAccessibleName,
  getRole,
  roleSelector,
  testIdOf,
} from "../content/fingerprint";

export type ResolveStatus =
  | "resolved"
  | "not_found"
  | "ambiguous"
  | "not_visible"
  | "disabled"
  | "low_confidence";

export interface CandidateReport {
  strategy: LocatorStrategy;
  descriptor: string;
  matches: number;
  score: number;
  visible: boolean;
  enabled: boolean;
}

export interface ResolveResult {
  status: ResolveStatus;
  element?: Element;
  confidence: number;
  strategy?: LocatorStrategy;
  candidates: CandidateReport[];
  message: string;
}

export interface ResolveOptions {
  document: Document;
  confidenceThreshold?: number;
  ambiguityMargin?: number;
  allowVisualFallback?: boolean;
  requireVisible?: boolean;
  requireEnabled?: boolean;
}

interface ScoredCandidate {
  element: Element;
  score: number;
  strategy: LocatorStrategy;
  descriptor: string;
  matches: number;
}

const MAX_MATCHES_PER_LOCATOR = 100;
const MAX_REPORTED_CANDIDATES = 6;

function clamp(value: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, value));
}

function safeQueryAll(root: Document | ShadowRoot, selector: string): Element[] {
  try {
    return Array.from(root.querySelectorAll(selector)).slice(0, MAX_MATCHES_PER_LOCATOR);
  } catch {
    return [];
  }
}

export function isElementVisible(element: Element): boolean {
  let node: Element | null = element;
  for (let depth = 0; node && depth < 10; depth += 1, node = node.parentElement) {
    if (node.hasAttribute("hidden")) return false;
    if (node.getAttribute("aria-hidden") === "true") return false;
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style) {
      if (style.display === "none") return false;
      if (style.visibility === "hidden" || style.visibility === "collapse") return false;
      if (style.opacity === "0") return false;
    }
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const checkVisibility = (element as HTMLElement & {
    checkVisibility?: (options?: Record<string, boolean>) => boolean;
  }).checkVisibility;
  if (typeof checkVisibility === "function") {
    try {
      if (!checkVisibility.call(element, { checkOpacity: true, checkVisibilityCSS: true })) {
        return false;
      }
    } catch {
      // Older engine: the manual checks above already ran.
    }
  }
  return true;
}

export function isElementEnabled(element: Element): boolean {
  try {
    if (element.matches(":disabled")) return false;
  } catch {
    // Invalid selector state for this element type; ignore.
  }
  if (element.getAttribute("aria-disabled") === "true") return false;
  if (element.closest("[inert]")) return false;
  return true;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function matchRoleName(document: Document, locator: ElementLocator): Element[] {
  if (!locator.role || !locator.accessibleName) return [];
  const root = document;
  return safeQueryAll(root, roleSelector(locator.role))
    .filter(
      (element) =>
        getRole(element) === locator.role &&
        getAccessibleName(element) === locator.accessibleName,
    )
    .slice(0, MAX_MATCHES_PER_LOCATOR);
}

function matchTextParent(document: Document, locator: ElementLocator): Element[] {
  if (!locator.text) return [];
  const needle = normalizeText(locator.text);
  if (!needle) return [];
  const scopes = locator.selector
    ? safeQueryAll(document, locator.selector)
    : [document.body ?? document.documentElement];
  const matches: Element[] = [];
  for (const scope of scopes.slice(0, 20)) {
    const nodes = Array.from(scope.querySelectorAll("*")).slice(0, 3000);
    for (const node of nodes) {
      const text = normalizeText(node.textContent ?? "");
      if (!text.includes(needle)) continue;
      matches.push(node);
      if (matches.length >= MAX_MATCHES_PER_LOCATOR) break;
    }
    if (matches.length >= MAX_MATCHES_PER_LOCATOR) break;
  }
  // Prefer the most specific element containing the text.
  return matches
    .sort((a, b) => normalizeText(a.textContent ?? "").length - normalizeText(b.textContent ?? "").length)
    .slice(0, 20);
}

function matchLocator(
  document: Document,
  locator: ElementLocator,
  clickPoint: { x: number; y: number } | undefined,
  allowVisualFallback: boolean,
): Element[] {
  switch (locator.strategy) {
    case "testid":
    case "id":
    case "attribute":
    case "css_path":
      return locator.selector ? safeQueryAll(document, locator.selector) : [];
    case "role_name":
      return matchRoleName(document, locator);
    case "text_parent":
      return matchTextParent(document, locator);
    case "visual": {
      if (!allowVisualFallback || !clickPoint) return [];
      if (typeof document.elementFromPoint !== "function") return [];
      try {
        const element = document.elementFromPoint(clickPoint.x, clickPoint.y);
        return element ? [element] : [];
      } catch {
        return [];
      }
    }
  }
}

function describeLocator(locator: ElementLocator): string {
  if (locator.strategy === "role_name") {
    return `${locator.role ?? "role"} "${(locator.accessibleName ?? "").slice(0, 60)}"`;
  }
  if (locator.strategy === "text_parent") {
    return `text under ${locator.selector?.slice(0, 80) ?? "document"}`;
  }
  return locator.selector?.slice(0, 120) ?? locator.strategy;
}

function scoreCandidate(
  element: Element,
  locator: ElementLocator,
  matchCount: number,
  fingerprint: ElementFingerprint | undefined,
): number {
  let score = locator.score;

  if (matchCount === 1 && locator.uniqueAtCapture) score += 5;
  if (locator.strategy === "visual") score -= 35;

  if (fingerprint) {
    if (fingerprint.tag && element.tagName.toLowerCase() === fingerprint.tag) score += 8;
    const testId = testIdOf(element);
    if (fingerprint.testId && testId === fingerprint.testId) score += 12;
    if (fingerprint.id && element.id === fingerprint.id) score += 10;
    if (
      fingerprint.name &&
      element.getAttribute("name") === fingerprint.name
    ) {
      score += 8;
    }
    const name = getAccessibleName(element);
    if (fingerprint.accessibleName && name === fingerprint.accessibleName) score += 8;
    const role = getRole(element);
    if (fingerprint.role && role === fingerprint.role) score += 5;

    if (fingerprint.domPath) {
      try {
        const match = element.ownerDocument.querySelector(fingerprint.domPath);
        if (match === element) score += 6;
      } catch {
        // Ignore an invalid stored path.
      }
    }

    const parent = element.parentElement;
    if (parent && fingerprint.parent) {
      if (fingerprint.parent.tag === parent.tagName.toLowerCase()) score += 3;
      if (fingerprint.parent.id && fingerprint.parent.id === parent.id) score += 8;
      if (
        fingerprint.parent.accessibleName &&
        getAccessibleName(parent) === fingerprint.parent.accessibleName
      ) {
        score += 5;
      }
    }

    if (fingerprint.neighbors) {
      const siblingNames = [element.previousElementSibling, element.nextElementSibling]
        .filter((sibling): sibling is Element => sibling !== null)
        .map((sibling) => getAccessibleName(sibling));
      for (const neighbor of fingerprint.neighbors) {
        if (
          neighbor.accessibleName &&
          siblingNames.includes(neighbor.accessibleName)
        ) {
          score += 2;
        }
      }
    }
  }

  if (!isElementVisible(element)) score -= 20;
  if (!isElementEnabled(element)) score -= 15;
  return clamp(score);
}

/**
 * Resolve a recorded action to exactly one element.
 *
 * The resolver never returns an ambiguous, hidden or disabled element as
 * "resolved". A low-confidence visual/coordinate match is reported but cannot
 * pass the default confidence threshold.
 */
export function resolveActionTarget(
  action: WorkflowAction,
  options: ResolveOptions,
): ResolveResult {
  const threshold = options.confidenceThreshold ?? 60;
  const margin = options.ambiguityMargin ?? 8;
  const requireVisible = options.requireVisible ?? true;
  const requireEnabled = options.requireEnabled ?? true;
  const allowVisualFallback = options.allowVisualFallback ?? false;

  const byElement = new Map<Element, ScoredCandidate>();
  for (const locator of [...action.locators].sort((a, b) => b.score - a.score)) {
    const matches = matchLocator(
      options.document,
      locator,
      action.clickPoint,
      allowVisualFallback,
    );
    for (const element of matches) {
      const score = scoreCandidate(element, locator, matches.length, action.element);
      const current = byElement.get(element);
      if (!current || score > current.score) {
        byElement.set(element, {
          element,
          score,
          strategy: locator.strategy,
          descriptor: describeLocator(locator),
          matches: matches.length,
        });
      }
    }
  }

  const candidates = [...byElement.values()].sort((a, b) => b.score - a.score);
  const reports: CandidateReport[] = candidates
    .slice(0, MAX_REPORTED_CANDIDATES)
    .map((candidate) => ({
      strategy: candidate.strategy,
      descriptor: candidate.descriptor,
      matches: candidate.matches,
      score: Math.round(candidate.score),
      visible: isElementVisible(candidate.element),
      enabled: isElementEnabled(candidate.element),
    }));

  if (candidates.length === 0) {
    return {
      status: "not_found",
      confidence: 0,
      candidates: reports,
      message: "No element matched any recorded locator.",
    };
  }

  const targetable = candidates.filter(
    (candidate) =>
      (!requireVisible || isElementVisible(candidate.element)) &&
      (!requireEnabled || isElementEnabled(candidate.element)),
  );

  if (targetable.length === 0) {
    const anyVisible = candidates.some((candidate) => isElementVisible(candidate.element));
    if (!anyVisible && requireVisible) {
      return {
        status: "not_visible",
        confidence: Math.round(candidates[0]!.score),
        candidates: reports,
        message: "The matched element is not visible.",
      };
    }
    return {
      status: "disabled",
      confidence: Math.round(candidates[0]!.score),
      candidates: reports,
      message: "The matched element is disabled.",
    };
  }

  const top = targetable[0]!;
  const second = targetable[1];
  const uniquelyStable =
    (top.strategy === "testid" || top.strategy === "id") && top.matches === 1;

  if (top.score < threshold) {
    return {
      status: "low_confidence",
      confidence: Math.round(top.score),
      strategy: top.strategy,
      candidates: reports,
      message: `Best match scored ${Math.round(top.score)} (minimum ${threshold}).`,
    };
  }

  if (!uniquelyStable && second && top.score - second.score < margin) {
    return {
      status: "ambiguous",
      confidence: Math.round(top.score),
      strategy: top.strategy,
      candidates: reports,
      message: `Multiple elements match with similar confidence (${Math.round(top.score)} vs ${Math.round(second.score)}).`,
    };
  }

  return {
    status: "resolved",
    element: top.element,
    confidence: Math.round(top.score),
    strategy: top.strategy,
    candidates: reports,
    message: `Resolved with ${Math.round(top.score)}% confidence via ${top.strategy}.`,
  };
}
