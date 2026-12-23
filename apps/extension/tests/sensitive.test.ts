// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { isHiddenElement, isSensitiveElement } from "../src/content/sensitive";

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("sensitive field detection", () => {
  it("flags password, OTP, card and token-like fields", () => {
    document.body.innerHTML = `
      <input id="password" type="password" />
      <input id="otp" name="otp_code" />
      <input id="card" autocomplete="cc-number" />
      <input id="cvv" name="cvv" />
      <input id="token" name="accessToken" />
      <input id="secret" aria-label="API secret key" />
      <div id="editable" contenteditable="true" aria-label="One-time code"></div>
    `;
    for (const id of ["password", "otp", "card", "cvv", "token", "secret", "editable"]) {
      expect(isSensitiveElement(document.getElementById(id)!), id).toBe(true);
    }
  });

  it("does not flag ordinary fields", () => {
    document.body.innerHTML = `
      <label for="email">Email address</label><input id="email" name="email" type="email" />
      <label for="search">Search</label><input id="search" name="q" />
      <textarea id="notes" name="notes"></textarea>
      <select id="country" name="country"><option>US</option></select>
    `;
    for (const id of ["email", "search", "notes", "country"]) {
      expect(isSensitiveElement(document.getElementById(id)!), id).toBe(false);
    }
  });

  it("treats hidden and file inputs as never-recorded", () => {
    document.body.innerHTML = `
      <input id="hidden" type="hidden" />
      <input id="file" type="file" />
      <div id="aria-hidden" aria-hidden="true">x</div>
    `;
    expect(isHiddenElement(document.getElementById("hidden")!)).toBe(true);
    expect(isSensitiveElement(document.getElementById("hidden")!)).toBe(true);
    expect(isSensitiveElement(document.getElementById("file")!)).toBe(true);
    expect(isHiddenElement(document.getElementById("aria-hidden")!)).toBe(true);
  });
});
