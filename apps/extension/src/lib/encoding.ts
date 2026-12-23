/** Byte helpers used for nonces. Kept dependency-free so they run in a service worker. */

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomToken(
  byteLength = 32,
  cryptoApi: Pick<Crypto, "getRandomValues"> = globalThis.crypto,
): string {
  const bytes = new Uint8Array(byteLength);
  cryptoApi.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}
