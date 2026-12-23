export function isContentEditableElement(element: Element): boolean {
  const html = element as HTMLElement;
  if (html.isContentEditable) return true;
  const attribute = element.getAttribute("contenteditable");
  return attribute === "" || attribute === "true" || attribute === "plaintext-only";
}
