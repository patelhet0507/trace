import { describe, expect, it } from "vitest";
import {
  IMPORT_STATUSES,
  TRACE_MESSAGES,
  TRACE_PROTOCOL_VERSION,
  isHandshakeError,
} from "./index";

describe("shared handshake types", () => {
  it("keeps the protocol versioned", () => {
    expect(TRACE_PROTOCOL_VERSION).toBe(1);
    expect(TRACE_MESSAGES.ping).toBe("TRACE_PING");
    expect(IMPORT_STATUSES).toContain("pending_approval");
  });

  it("recognizes error responses", () => {
    expect(
      isHandshakeError({ ok: false, error: "invalid_origin", message: "no" }),
    ).toBe(true);
    expect(isHandshakeError({ ok: true })).toBe(false);
  });
});
