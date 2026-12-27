import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { qaAgentLoginEnabled, isPlausibleToken, tokenRowUsable, safeInternalPath, QA_TOKEN_MIN_LENGTH } from "../src/lib/qa-agent.ts";

describe("qa agent login kill switch", () => {
  test("enabled by default and with any other value", () => {
    assert.equal(qaAgentLoginEnabled({}), true);
    assert.equal(qaAgentLoginEnabled({ QA_AGENT_LOGIN: "on" }), true);
  });

  test("disabled with QA_AGENT_LOGIN=off", () => {
    assert.equal(qaAgentLoginEnabled({ QA_AGENT_LOGIN: "off" }), false);
  });
});

describe("qa agent token plausibility", () => {
  test("accepts a long random token", () => {
    assert.equal(isPlausibleToken("a".repeat(QA_TOKEN_MIN_LENGTH)), true);
    assert.equal(isPlausibleToken("f".repeat(64)), true);
  });

  test("rejects short, huge and non-string tokens", () => {
    for (const bad of ["", "short", "a".repeat(QA_TOKEN_MIN_LENGTH - 1), "a".repeat(201), null, undefined, 42]) {
      assert.equal(isPlausibleToken(bad), false, `should reject ${JSON.stringify(bad)}`);
    }
  });
});

describe("qa agent token row", () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const future = "2026-12-27T12:05:00.000Z";
  const past = "2026-12-27T11:55:00.000Z";

  test("usable while unused and unexpired", () => {
    assert.equal(tokenRowUsable({ expires_at: future, used_at: null }, now), true);
  });

  test("unusable when used, expired, missing or malformed", () => {
    assert.equal(tokenRowUsable({ expires_at: future, used_at: past }, now), false);
    assert.equal(tokenRowUsable({ expires_at: past, used_at: null }, now), false);
    assert.equal(tokenRowUsable({ expires_at: null, used_at: null }, now), false);
    assert.equal(tokenRowUsable({ expires_at: "garbage", used_at: null }, now), false);
    assert.equal(tokenRowUsable(null, now), false);
    assert.equal(tokenRowUsable(undefined, now), false);
  });
});

describe("qa agent next-path validation", () => {
  test("keeps internal paths", () => {
    assert.equal(safeInternalPath("/brand/billing", "/brand"), "/brand/billing");
    assert.equal(safeInternalPath("/brand", "/feed"), "/brand");
  });

  test("falls back on external or malformed targets", () => {
    for (const bad of [undefined, null, "", "https://evil.example", "//evil.example", "/\\evil", "javascript://x", 7]) {
      assert.equal(safeInternalPath(bad, "/brand"), "/brand", `should reject ${JSON.stringify(bad)}`);
    }
  });
});
