// The self-signed certificate, tested against node's own X.509 parser.
//
// The point of not using a library is that the DER writer is ours, so the test
// cannot assert "a library liked it" -- it asserts what node's X509Certificate
// says about the bytes: the CA flag, the SAN entries, the issuer/subject chain
// and the private key actually matching the certificate. Those are the four
// things a phone checks before it decides to trust the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";

// The module loads node:crypto through a lazy `require`, which is what keeps it
// out of the browser bundle. In an ESM test there is no ambient `require`, so
// the real one is published here -- the same object the plugin would get.
globalThis.require = createRequire(import.meta.url);

const { createTlsMaterial, ensureTlsMaterial, materialUsable, caCertificateBody, derOf } = await import(
  "../.build/tls.js"
);

const HOSTS = ["localhost", "127.0.0.1", "192.168.1.240"];

function memoryStore() {
  const files = new Map();
  return {
    files,
    async read(name) {
      return files.has(name) ? files.get(name) : null;
    },
    async write(name, text) {
      files.set(name, text);
    },
  };
}

test("the CA is a CA and the server certificate chains to it", () => {
  const material = createTlsMaterial(HOSTS);
  const ca = new crypto.X509Certificate(material.caCertPem);
  const cert = new crypto.X509Certificate(material.certPem);

  assert.equal(ca.ca, true);
  assert.match(ca.subject, /CN=sfc-flashcards Local CA/);
  assert.match(cert.subject, /CN=sfc-flashcards LAN/);
  assert.equal(cert.checkIssued(ca), true);
  assert.equal(cert.verify(ca.publicKey), true);
  assert.equal(ca.checkIssued(ca), true);
});

test("every host the page will use is in the SAN, and nothing else is", () => {
  const material = createTlsMaterial(HOSTS);
  const cert = new crypto.X509Certificate(material.certPem);

  assert.equal(cert.checkHost("localhost"), "localhost");
  assert.equal(cert.checkIP("127.0.0.1"), "127.0.0.1");
  assert.equal(cert.checkIP("192.168.1.240"), "192.168.1.240");
  // An address that was not asked for must fail, or the certificate would be
  // trusted by hosts it was never meant for.
  assert.equal(cert.checkIP("10.9.9.9") ?? undefined, undefined);
});

test("the key inside the PEM is the certificate's key", () => {
  const material = createTlsMaterial(HOSTS);
  const cert = new crypto.X509Certificate(material.certPem);
  const fromKey = crypto.createPublicKey(material.keyPem).export({ type: "spki", format: "der" });
  const fromCert = cert.publicKey.export({ type: "spki", format: "der" });
  assert.deepEqual(new Uint8Array(fromKey), new Uint8Array(fromCert));
  assert.ok(derOf(material.certPem).length > 300, "the certificate DER should be a real certificate");
  // Signing with the private key verifies against the certificate's key: the
  // TLS handshake depends on exactly this.
  const signature = crypto.sign("sha256", Buffer.from("probe"), material.keyPem);
  assert.equal(crypto.verify("sha256", Buffer.from("probe"), cert.publicKey, signature), true);
});

test("materialUsable rejects a certificate for a host it does not cover", () => {
  const now = Date.now();
  const material = createTlsMaterial(HOSTS, now);
  assert.equal(materialUsable(material, HOSTS, now), true);
  assert.equal(materialUsable(material, [...HOSTS, "10.9.9.9"], now), false);
});

test("materialUsable rejects a certificate about to expire", () => {
  const now = Date.now();
  const material = createTlsMaterial(HOSTS, now);
  // Thirty days of headroom is the rule; a year later the same bytes are refused
  // rather than handed to a handshake that will start warning the user.
  assert.equal(materialUsable(material, HOSTS, now + 400 * 24 * 3600 * 1000), false);
});

test("ensureTlsMaterial reuses what it wrote instead of minting a new CA", async () => {
  const store = memoryStore();
  const first = await ensureTlsMaterial(store, HOSTS, 1_700_000_000_000);
  const second = await ensureTlsMaterial(store, HOSTS, 1_700_000_000_500);

  // A new CA on every start would mean reinstalling the certificate on every
  // phone, every restart. Reuse is the whole point of writing it to disk.
  assert.equal(second.caCertPem, first.caCertPem);
  assert.equal(second.certPem, first.certPem);
  assert.deepEqual([...store.files.keys()].sort(), [
    "lan-ca-key.pem",
    "lan-ca.pem",
    "lan-cert-key.pem",
    "lan-cert.pem",
  ]);
});

test("ensureTlsMaterial regenerates for a new address", async () => {
  const store = memoryStore();
  const first = await ensureTlsMaterial(store, HOSTS);
  const second = await ensureTlsMaterial(store, [...HOSTS, "192.168.1.241"]);
  assert.notEqual(second.certPem, first.certPem);
  const cert = new crypto.X509Certificate(second.certPem);
  assert.equal(cert.checkIP("192.168.1.241"), "192.168.1.241");
});

test("a half-written store is repaired rather than trusted", async () => {
  const store = memoryStore();
  await store.write("lan-cert.pem", "not a certificate");
  const material = await ensureTlsMaterial(store, HOSTS);
  assert.match(material.certPem, /-----BEGIN CERTIFICATE-----/);
  assert.equal(materialUsable(material, HOSTS), true);
  assert.match(caCertificateBody(material), /-----BEGIN CERTIFICATE-----/);
});
