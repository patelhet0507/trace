/**
 * URLs are part of a recorded workflow, but query strings and fragments often
 * carry one-time tokens, session ids or OAuth codes. Keep the route, redact the
 * credential-like values.
 */

const SENSITIVE_PARAM =
  /^(token|access_token|refresh_token|id_token|secret|client_secret|password|passwd|session|sessionid|auth|authorization|api_key|apikey|key|code|otp|sig|signature|credential|credentials|jwt|state)$/i;

const SENSITIVE_SUBSTRING = /token|secret|password|session|auth|otp|jwt|credential/i;

export const REDACTED = "[redacted]";

function isSensitiveParam(name: string): boolean {
  return SENSITIVE_PARAM.test(name) || SENSITIVE_SUBSTRING.test(name);
}

function sanitizeParams(params: URLSearchParams): URLSearchParams {
  for (const key of [...params.keys()]) {
    if (isSensitiveParam(key)) params.set(key, REDACTED);
  }
  return params;
}

function sanitizeHash(hash: string): string {
  if (!hash || hash === "#") return "";
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  const question = raw.indexOf("?");
  if (question >= 0) {
    const path = raw.slice(0, question);
    const query = sanitizeParams(new URLSearchParams(raw.slice(question + 1)));
    const queryString = query.toString();
    return `#${path}${queryString ? `?${queryString}` : ""}`;
  }
  if (raw.includes("=")) {
    return `#${sanitizeParams(new URLSearchParams(raw)).toString()}`;
  }
  if (SENSITIVE_SUBSTRING.test(raw)) return "";
  return `#${raw}`;
}

export function sanitizeRecordedUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return raw;
    url.username = "";
    url.password = "";
    url.search = sanitizeParams(url.searchParams).toString();
    url.hash = sanitizeHash(url.hash);
    return url.href;
  } catch {
    return raw;
  }
}
