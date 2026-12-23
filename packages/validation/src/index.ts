/**
 * Validation primitives shared by the web app, the extension and the
 * workflow schema. Everything here is deliberately dependency-free so it can
 * run in a service worker, a content script and Node tests.
 */

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

/** Parse an absolute http(s) URL. Returns null for anything else. */
export function parseHttpUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (!HTTP_PROTOCOLS.has(url.protocol)) return null;
    // Credentials embedded in a URL must never enter a workflow or share.
    if (url.username !== "" || url.password !== "") return null;
    return url;
  } catch {
    return null;
  }
}

export function isHttpUrl(raw: unknown): boolean {
  return parseHttpUrl(raw) !== null;
}

/**
 * Normalize an origin string to its serialized origin (scheme://host:port).
 * Returns null when it is not an http(s) origin.
 */
export function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const url = parseHttpUrl(raw);
  return url ? url.origin : null;
}

/**
 * Exact-origin check. No suffix matching, no wildcards: `https://evil.trace.app`
 * never matches `https://trace.app`.
 */
export function isExactTrustedOrigin(
  origin: unknown,
  allowedOrigins: readonly string[],
): boolean {
  const candidate = normalizeOrigin(origin);
  if (!candidate) return false;
  return allowedOrigins.some((allowed) => normalizeOrigin(allowed) === candidate);
}

/**
 * Keys that must never carry data into a shared workflow package. This is a
 * defense-in-depth check on top of the typed schema: the schema already has no
 * fields for credentials, and this scan rejects anyone smuggling them in.
 */
const FORBIDDEN_KEY_PATTERN =
  /^(cookie|cookies|password|passwd|session|sessionid|authorization|auth|bearer|token|accesstoken|refreshtoken|idtoken|secret|clientsecret|credential|credentials|apikey|privatekey|cvv|cardnumber|creditcard|pan|ssn|otp|onetimecode)$/;

const FORBIDDEN_KEY_SUFFIXES = [
  "cookie",
  "cookies",
  "password",
  "passwd",
  "secret",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "apikey",
  "sessionid",
  "authorization",
];

function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isForbiddenKey(key: string): boolean {
  const normalized = normalizedKey(key);
  if (FORBIDDEN_KEY_PATTERN.test(normalized)) return true;
  return FORBIDDEN_KEY_SUFFIXES.some(
    (suffix) => normalized.endsWith(suffix) && normalized !== suffix,
  );
}

/**
 * Recursively find forbidden keys in an untrusted JSON value. The returned
 * strings are JSON paths such as `$.workflow.actions[2].cookies`.
 */
export function findForbiddenKeys(value: unknown, path = "$", depth = 0): string[] {
  if (depth > 24) return [`${path} (max depth exceeded)`];
  if (Array.isArray(value)) {
    if (value.length > 2000) return [`${path} (array too large)`];
    return value.flatMap((item, index) =>
      findForbiddenKeys(item, `${path}[${index}]`, depth + 1),
    );
  }
  if (value !== null && typeof value === "object") {
    const findings: string[] = [];
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > 200) findings.push(`${path} (too many keys)`);
    for (const [key, child] of entries) {
      const childPath = `${path}.${key}`;
      if (isForbiddenKey(key)) findings.push(childPath);
      findings.push(...findForbiddenKeys(child, childPath, depth + 1));
    }
    return findings;
  }
  return [];
}
