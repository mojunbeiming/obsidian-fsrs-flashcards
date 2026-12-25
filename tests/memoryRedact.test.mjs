import test from "node:test";
import assert from "node:assert/strict";
import {
  REDACTED_MARKER,
  findSecrets,
  hasSecrets,
  redactSecrets,
} from "../.build/memoryRedact.js";

test("ordinary study notes are not secrets", () => {
  assert.deepEqual(findSecrets("今天复习了 20 张卡片，间隔重复很重要。"), []);
  assert.equal(hasSecrets("深度学习需要数据和算力"), false);
  assert.deepEqual(findSecrets(""), []);
});

test("OpenAI-style keys are detected and never echoed in the preview", () => {
  const key = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
  const text = "我的密钥是 " + key + "，请保存。";
  const findings = findSecrets(text);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "openai-key");
  assert.equal(text.slice(findings[0].start, findings[0].end), key);
  assert.equal(findings[0].preview, REDACTED_MARKER);
  assert.equal(findings[0].preview.includes(key), false);
});

test("password assignments, Chinese labels and tokens are detected", () => {
  assert.ok(hasSecrets("password: hunter2pass"));
  assert.ok(hasSecrets("密码：hunter2pass"));
  assert.ok(hasSecrets("token = abcdefghijkl"));
  assert.ok(hasSecrets("api_key=sk_live_abcdefghijklmnop"));
  const findings = findSecrets("password: hunter2pass");
  assert.ok(findings.some((finding) => finding.kind === "password"));
});

test("private key blocks, bearer headers and provider tokens are detected", () => {
  const pem = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEA0123456789abcdef",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  assert.ok(findSecrets(pem).some((finding) => finding.kind === "private-key"));
  assert.ok(hasSecrets("Authorization: Bearer abcdefghijklmnopqrstuvwxyz12"));
  assert.ok(hasSecrets("AKIAABCDEFGHIJKLMNOP"));
  assert.ok(hasSecrets("ghp_abcdefghijklmnopqrstuvwxyz0123456789"));
  assert.ok(hasSecrets("xoxb-1234567890-abcdefghijkl"));
  // Assemble the deliberately fake provider-shaped token at runtime so
  // secret scanners do not mistake this detection fixture for a credential.
  assert.ok(hasSecrets("AIza" + "A".repeat(35)));
  assert.ok(hasSecrets("https://alice:hunter2@example.com/path"));
});

test("overlapping findings are merged into sorted, non-overlapping ranges", () => {
  const text = "Authorization: Bearer abcdefghijklmnopqrstuvwxyz12 and token: hunter2pass";
  const findings = findSecrets(text);
  assert.ok(findings.length >= 2);
  for (let index = 1; index < findings.length; index += 1) {
    assert.ok(findings[index].start >= findings[index - 1].end);
  }
});

test("redactSecrets removes every secret and preserves the surrounding text", () => {
  const key = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
  const text = "前 " + key + " 后";
  const result = redactSecrets(text);
  assert.equal(result.text.includes(key), false);
  assert.ok(result.text.includes(REDACTED_MARKER));
  assert.ok(result.text.startsWith("前 "));
  assert.ok(result.text.endsWith(" 后"));
  assert.equal(result.findings.length, 1);
});

test("redactSecrets replaces multiple secrets without leaking any", () => {
  const text = "password: hunter2pass 和 token: abcdefghijkl";
  const result = redactSecrets(text);
  assert.equal(result.text.includes("hunter2pass"), false);
  assert.equal(result.text.includes("abcdefghijkl"), false);
  assert.equal(result.findings.length, 2);
  assert.ok(result.text.includes(REDACTED_MARKER));
});
