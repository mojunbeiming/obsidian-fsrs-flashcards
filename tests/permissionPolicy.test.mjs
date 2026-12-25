import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_LABELS,
  decidePermission,
  isInsideVault,
  normalizePath,
  permissionPaths,
} from "../.build/permissionPolicy.js";

function request(kind, title, rawInput) {
  return { toolCall: { toolCallId: "t1", kind, title, rawInput } };
}

test("the default is workspace write, with DSH labels", () => {
  assert.equal(DEFAULT_PERMISSION_MODE, "workspace-write");
  assert.deepEqual(PERMISSION_LABELS, {
    "read-only": "仅可查看",
    "workspace-write": "工作区内修改",
    "danger-full-access": "完全权限",
  });
});

test("normalizePath collapses dot segments and keeps the drive / root", () => {
  assert.equal(normalizePath("F:/Vault/./Notes/../A.md"), "f:/Vault/A.md");
  assert.equal(normalizePath("F:\\Vault\\Notes\\A.md"), "f:/Vault/Notes/A.md");
  assert.equal(normalizePath("/home/me/vault/a.md"), "/home/me/vault/a.md");
  assert.equal(normalizePath("Notes/A.md"), "Notes/A.md");
  assert.equal(normalizePath("F:/Vault/"), "f:/Vault");
});

test("isInsideVault proves absolute and relative paths, and refuses outside", () => {
  assert.equal(isInsideVault("F:/Vault/Notes/A.md", "F:/Vault"), true);
  assert.equal(isInsideVault("F:/Vault", "F:/Vault"), true);
  assert.equal(isInsideVault("F:/Vault2/A.md", "F:/Vault"), false);
  assert.equal(isInsideVault("F:/Other/A.md", "F:/Vault"), false);
  assert.equal(isInsideVault("Notes/A.md", "F:/Vault"), true);
  assert.equal(isInsideVault("", "F:/Vault"), false);
});

test("permissionPaths reads nested path-ish keys and ignores unrelated text", () => {
  assert.deepEqual(permissionPaths(request("edit", "Edit", { filePath: "F:/Vault/A.md", note: "not a path" })), ["F:/Vault/A.md"]);
  assert.deepEqual(permissionPaths(request("edit", "Edit", { input: { paths: ["F:/Vault/A.md", "B.md"] } })), ["F:/Vault/A.md", "B.md"]);
  assert.deepEqual(permissionPaths(request("edit", "Edit", {})), []);
});

test("read-only allows reads and denies modification or execution", () => {
  assert.equal(decidePermission(request("read", "Read file", {}), "read-only", "F:/Vault").action, "allow");
  assert.equal(decidePermission(request("edit", "Edit file", { path: "F:/Vault/A.md" }), "read-only", "F:/Vault").action, "deny");
  assert.equal(decidePermission(request("execute", "Run command", {}), "read-only", "F:/Vault").action, "deny");
});

test("workspace-write allows vault edits and asks for anything else", () => {
  assert.equal(decidePermission(request("edit", "Edit file", { path: "F:/Vault/A.md" }), "workspace-write", "F:/Vault").action, "allow");
  assert.equal(decidePermission(request("edit", "Edit file", { path: "F:/Other/A.md" }), "workspace-write", "F:/Vault").action, "ask");
  assert.equal(decidePermission(request("edit", "Edit file", { path: "F:/Vault/A.md", other: "F:/Other/B.md" }), "workspace-write", "F:/Vault").action, "ask");
  assert.equal(decidePermission(request("execute", "Run command", {}), "workspace-write", "F:/Vault").action, "ask");
  assert.equal(decidePermission(request("network", "Fetch URL", {}), "workspace-write", "F:/Vault").action, "ask");
  assert.equal(decidePermission(request("unknown", "Something", {}), "workspace-write", "F:/Vault").action, "ask");
});

test("workspace-write asks when an edit carries no path to prove", () => {
  assert.equal(decidePermission(request("edit", "Edit file", {}), "workspace-write", "F:/Vault").action, "ask");
});

test("full access allows every class", () => {
  for (const kind of ["read", "edit", "execute", "network", "unknown"]) {
    assert.equal(decidePermission(request(kind, "Tool", {}), "danger-full-access", "F:/Vault").action, "allow");
  }
});
