/**
 * The shell the phone receives, as a string.
 *
 * It is now almost empty: the client is a real bundle served from disk. What is
 * left to assert is exactly what a browser would enforce -- the version reaches
 * both assets, the vault name is escaped, there is no inline script or style
 * for the CSP to reject, and nothing points at a remote origin.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderLanApp } from "../.build/web/webApp.js";

test("the shell is one document that loads the real client", () => {
  const html = renderLanApp({ serverName: "国考库", version: "0.15.0" });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes('href="/client/app.css?v=0.15.0"'));
  assert.ok(html.includes('src="/client/app.js?v=0.15.0"'));
  assert.ok(html.includes('href="/manifest.webmanifest"'));
  assert.ok(html.includes('href="/client/icon.svg"'));
  assert.ok(html.includes('<div id="app">'));
  assert.ok(html.includes("国考库"));
  assert.ok(html.includes("width=device-width"));
  assert.ok(html.includes('lang="zh-CN"'));
});

test("there is no inline script or style left for the CSP to reject", () => {
  const html = renderLanApp({ serverName: "x", version: "1" });
  assert.equal(/<style/.test(html), false);
  assert.equal(/\sstyle=/.test(html), false);
  assert.equal(/<script(?![^>]*\ssrc=)[^>]*>/.test(html), false);
  assert.equal(/\son(?:click|change|input|submit|load|error)=/.test(html), false);
  assert.equal(/javascript:/.test(html), false);
});

test("the vault name is escaped, not concatenated raw", () => {
  const html = renderLanApp({ serverName: "<库> & \"x\"", version: "1" });
  assert.ok(html.includes("&lt;库&gt; &amp; &quot;x&quot;"));
  assert.equal(html.includes("<库>"), false);
});

test("the version is sanitised so it cannot break out of the attribute", () => {
  const html = renderLanApp({ serverName: "x", version: "1\"><script>alert(1)</script>" });
  assert.equal(html.includes("<script>alert(1)</script>"), false);
  assert.ok(html.includes("app.js?v=1scriptalert1script"));
});

test("the page never points at a remote origin", () => {
  const html = renderLanApp({ serverName: "x", version: "0.15.0" });
  assert.equal(/https?:\/\//.test(html), false);
  assert.equal(/@import/.test(html), false);
});

test("a missing vault name still yields a titled page", () => {
  const html = renderLanApp({ serverName: "", version: "" });
  assert.ok(html.includes("<title>闪卡复习</title>"));
  assert.ok(html.includes("app.js?v=0"));
});
