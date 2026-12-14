import assert from "node:assert/strict";
import test from "node:test";
import { testMailboxExpiry, isExpiredTestMailbox } from "../src/lib/accounts/test-expiration.ts";

const email = "lab-empresa-0123456789abcdef@pefpb.com.br";
const start = new Date("2026-12-14T12:00:00Z");

test("only marked synthetic users can expire, at 30, 60 or 90 days", () => {
  for (const days of [30, 60, 90]) {
    const expires = testMailboxExpiry(email, "user", days, start);
    assert.equal(expires - start, days * 86400000);
    const account = { email, role: "user", testMailboxExpiresAt: expires };
    assert.equal(isExpiredTestMailbox(account, new Date(expires - 1)), false);
    assert.equal(isExpiredTestMailbox(account, expires), true);
    assert.equal(isExpiredTestMailbox({ ...account, role: "admin" }, expires), false);
    assert.equal(isExpiredTestMailbox({ ...account, email: "contato@pefpb.com.br" }, expires), false);
    assert.equal(isExpiredTestMailbox({ ...account, isPrimaryAdmin: true }, expires), false);
    assert.equal(isExpiredTestMailbox({ ...account, testMailboxExpiresAt: null }, expires), false);
  }
  assert.equal(testMailboxExpiry(email, "user", 31, start), null);
  assert.equal(testMailboxExpiry(email.replace("pefpb.com.br", "example.org"), "user", 30, start), null);
});
