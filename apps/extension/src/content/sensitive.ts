/**
 * Sensitive-field classification. Conservative by design: a false positive
 * only hides a value the user can still type during replay; a false negative
 * would leak a secret into a workflow.
 */

const SENSITIVE_AUTOCOMPLETE =
  /(^|\s)(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year|cc-name|cc-given-name|cc-family-name|webauthn)(\s|$)/i;

const SENSITIVE_HINT =
  /pass(word|code|phrase)?|pwd|otp|one[\s_-]?time|cvv|cvc|card[\s_-]?(number|code)?|credit[\s_-]?card|security[\s_-]?code|ssn|social[\s_-]?security|secret|token|api[\s_-]?key|pin(\s|$|_)/i;

const NEVER_VALUE_INPUT_TYPES = new Set(["password", "hidden", "file"]);

export function isSensitiveElement(element: Element): boolean {
  const hints: string[] = [];
  const autocomplete = element.getAttribute("autocomplete");
  if (autocomplete) {
    if (SENSITIVE_AUTOCOMPLETE.test(autocomplete)) return true;
    hints.push(autocomplete);
  }

  if (element.tagName === "INPUT") {
    const input = element as HTMLInputElement;
    if (NEVER_VALUE_INPUT_TYPES.has(input.type.toLowerCase())) return true;
    hints.push(input.type);
  }

  for (const attribute of [
    "name",
    "id",
    "aria-label",
    "placeholder",
    "data-testid",
    "data-test-id",
    "data-test",
    "title",
  ]) {
    const value = element.getAttribute(attribute);
    if (value) hints.push(value);
  }

  const label = element.closest("label")?.textContent;
  if (label) hints.push(label);

  return SENSITIVE_HINT.test(hints.join(" "));
}

/** Hidden inputs are never user-interacted controls; skip them entirely. */
export function isHiddenElement(element: Element): boolean {
  if (element.tagName === "INPUT") {
    return (element as HTMLInputElement).type.toLowerCase() === "hidden";
  }
  return element.getAttribute("aria-hidden") === "true";
}
