/**
 * A self-signed CA and a server certificate, built from node:crypto alone.
 *
 * Why hand-rolled DER: the plugin has no runtime dependencies and no bundler
 * step for the server half, so a library like node-forge would have to be
 * vendored and reviewed. An X.509 v3 certificate is a handful of nested
 * SEQUENCEs; the parts that matter here are a CA bit, a serverAuth EKU and a
 * SAN list, and node:crypto already signs and parses.
 *
 * Why at all: a browser only allows a service worker on a secure origin. The LAN
 * page is plain HTTP on a private address, so without TLS the phone can never
 * cache the shell and the app dies the moment the laptop closes. Trusting one
 * local CA is the price of that, and it is the person's own certificate.
 */

/** What the HTTPS listener needs, plus the CA the phone has to trust. */
export interface TlsMaterial {
  caCertPem: string;
  caKeyPem: string;
  certPem: string;
  keyPem: string;
  hosts: string[];
}

/** Four text files on disk; abstracted so tests never touch the vault. */
export interface TlsStore {
  read(name: string): Promise<string | null>;
  write(name: string, text: string): Promise<void>;
}

const FILE = {
  ca: "lan-ca.pem",
  caKey: "lan-ca-key.pem",
  cert: "lan-cert.pem",
  certKey: "lan-cert-key.pem",
} as const;

const OID = {
  ecdsaWithSha256: "1.2.840.10045.4.3.2",
  commonName: "2.5.4.3",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  subjectAltName: "2.5.29.17",
  serverAuth: "1.3.6.1.5.5.7.3.1",
} as const;

// ---------------------------------------------------------------------------
// DER
// ---------------------------------------------------------------------------

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function lengthBytes(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  const digits: number[] = [];
  let value = length;
  while (value > 0) {
    digits.unshift(value & 0xff);
    value = Math.floor(value / 256);
  }
  return Uint8Array.of(0x80 | digits.length, ...digits);
}

function tlv(tag: number, content: Uint8Array): Uint8Array {
  return concat([Uint8Array.of(tag), lengthBytes(content.length), content]);
}

function seq(...parts: Uint8Array[]): Uint8Array {
  return tlv(0x30, concat(parts));
}

function set(...parts: Uint8Array[]): Uint8Array {
  return tlv(0x31, concat(parts));
}

function explicit(tagNumber: number, content: Uint8Array): Uint8Array {
  return tlv(0xa0 + tagNumber, content);
}

function octet(content: Uint8Array): Uint8Array {
  return tlv(0x04, content);
}

function boolean(value: boolean): Uint8Array {
  return tlv(0x01, Uint8Array.of(value ? 0xff : 0x00));
}

function bitString(content: Uint8Array, unusedBits = 0): Uint8Array {
  return tlv(0x03, concat([Uint8Array.of(unusedBits), content]));
}

function utf8(text: string): Uint8Array {
  return tlv(0x0c, new TextEncoder().encode(text));
}

function ascii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i) & 0x7f;
  return bytes;
}

/** A positive INTEGER from a bigint, with the sign byte DER requires. */
function integerBytes(value: bigint): Uint8Array {
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  const digits: number[] = [];
  for (let i = 0; i < hex.length; i += 2) digits.push(Number.parseInt(hex.slice(i, i + 2), 16));
  if (digits.length === 0) digits.push(0);
  if ((digits[0] ?? 0) & 0x80) digits.unshift(0);
  return tlv(0x02, Uint8Array.from(digits));
}

function smallInteger(value: number): Uint8Array {
  return integerBytes(BigInt(value));
}

function oid(dotted: string): Uint8Array {
  const parts = dotted.split(".").map((part) => Number.parseInt(part, 10));
  const first = 40 * (parts[0] ?? 0) + (parts[1] ?? 0);
  const body: number[] = [first];
  for (const part of parts.slice(2)) {
    let value = part;
    const stack = [value & 0x7f];
    value = Math.floor(value / 128);
    while (value > 0) {
      stack.unshift((value & 0x7f) | 0x80);
      value = Math.floor(value / 128);
    }
    body.push(...stack);
  }
  return tlv(0x06, Uint8Array.from(body));
}

function utcTime(date: Date): Uint8Array {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const text = pad(date.getUTCFullYear() % 100) + pad(date.getUTCMonth() + 1) + pad(date.getUTCDate())
    + pad(date.getUTCHours()) + pad(date.getUTCMinutes()) + pad(date.getUTCSeconds()) + "Z";
  return tlv(0x17, ascii(text));
}

function name(commonName: string): Uint8Array {
  return seq(set(seq(oid(OID.commonName), utf8(commonName))));
}

function extension(id: string, critical: boolean, value: Uint8Array): Uint8Array {
  return seq(oid(id), critical ? boolean(true) : new Uint8Array(0), octet(value));
}

/** Sign a TBS body and wrap it into a Certificate. */
function certificate(tbs: Uint8Array, signature: Uint8Array): Uint8Array {
  return seq(tbs, seq(oid(OID.ecdsaWithSha256)), bitString(signature));
}

function toPem(der: Uint8Array, label: string): string {
  const base64 = Buffer.from(der).toString("base64");
  const lines = base64.match(/.{1,64}/g) ?? [base64];
  return "-----BEGIN " + label + "-----\n" + lines.join("\n") + "\n-----END " + label + "-----\n";
}

function fromPem(pem: string): Uint8Array {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  return new Uint8Array(Buffer.from(body, "base64"));
}

// ---------------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------------

interface Pair {
  privateKey: unknown;
  publicKeySpki: Uint8Array;
  keyPem: string;
}

function generatePair(): Pair {
  const crypto = require("node:crypto") as typeof import("node:crypto");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey,
    publicKeySpki: new Uint8Array(publicKey.export({ type: "spki", format: "der" })),
    keyPem: privateKey.export({ type: "sec1", format: "pem" }).toString(),
  };
}

function signTbs(tbs: Uint8Array, privateKey: unknown): Uint8Array {
  const crypto = require("node:crypto") as typeof import("node:crypto");
  return new Uint8Array(crypto.sign("sha256", tbs, { key: privateKey as never, dsaEncoding: "der" }));
}

function randomSerial(): bigint {
  const crypto = require("node:crypto") as typeof import("node:crypto");
  const bytes = crypto.randomBytes(16);
  return BigInt("0x" + Buffer.from(bytes).toString("hex"));
}

const DAY = 24 * 60 * 60 * 1000;

/** 10 years for the CA, 397 days for the server: iOS-family trust stores cap it. */
export function createTlsMaterial(hosts: string[], now = Date.now()): TlsMaterial {
  const caKeys = generatePair();
  const caName = name("sfc-flashcards Local CA");
  const caNotBefore = new Date(now - DAY);
  const caNotAfter = new Date(now + 3650 * DAY);
  const caTbs = seq(
    explicit(0, smallInteger(2)),
    integerBytes(randomSerial()),
    seq(oid(OID.ecdsaWithSha256)),
    caName,
    seq(utcTime(caNotBefore), utcTime(caNotAfter)),
    caName,
    caKeys.publicKeySpki,
    explicit(3, seq(
      extension(OID.basicConstraints, true, seq(boolean(true))),
      // keyCertSign + cRLSign: bits 5 and 6, so one byte with two bits and one
      // unused trailing bit.
      extension(OID.keyUsage, true, bitString(Uint8Array.of(0x06), 1)),
    )),
  );
  const caDer = certificate(caTbs, signTbs(caTbs, caKeys.privateKey));

  const serverKeys = generatePair();
  const serverName = name("sfc-flashcards LAN");
  const notBefore = new Date(now - DAY);
  const notAfter = new Date(now + 397 * DAY);
  const altNames = hosts.map((host) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)
    ? tlv(0x87, Uint8Array.from(host.split(".").map((part) => Number.parseInt(part, 10))))
    : tlv(0x82, ascii(host))));
  const serverTbs = seq(
    explicit(0, smallInteger(2)),
    integerBytes(randomSerial()),
    seq(oid(OID.ecdsaWithSha256)),
    caName,
    seq(utcTime(notBefore), utcTime(notAfter)),
    serverName,
    serverKeys.publicKeySpki,
    explicit(3, seq(
      extension(OID.basicConstraints, true, seq()),
      extension(OID.keyUsage, true, bitString(Uint8Array.of(0x80), 7)),
      extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
      extension(OID.subjectAltName, false, seq(...altNames)),
    )),
  );
  const serverDer = certificate(serverTbs, signTbs(serverTbs, caKeys.privateKey));

  return {
    caCertPem: toPem(caDer, "CERTIFICATE"),
    caKeyPem: caKeys.keyPem,
    certPem: toPem(serverDer, "CERTIFICATE"),
    keyPem: serverKeys.keyPem,
    hosts,
  };
}

function isIp(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/**
 * Is this stored pair still usable for these hosts?
 *
 * A phone that trusted the CA keeps trusting it, but the certificate has to
 * cover the address the phone dialled and not be near expiry -- otherwise the
 * page starts failing months later with no visible cause.
 */
export function materialUsable(material: TlsMaterial, hosts: string[], now = Date.now()): boolean {
  const crypto = require("node:crypto") as typeof import("node:crypto");
  try {
    const ca = new crypto.X509Certificate(material.caCertPem);
    const cert = new crypto.X509Certificate(material.certPem);
    if (Date.parse(ca.validTo) - now < 30 * DAY) return false;
    if (Date.parse(cert.validTo) - now < 30 * DAY) return false;
    if (!cert.checkIssued(ca)) return false;
    for (const host of hosts) {
      const ok = isIp(host) ? cert.checkIP(host) : cert.checkHost(host);
      if (!ok) return false;
    }
    const key = crypto.createPublicKey(material.keyPem);
    const a = new Uint8Array(key.export({ type: "spki", format: "der" }));
    const b = new Uint8Array(cert.publicKey.export({ type: "spki", format: "der" }));
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
    return true;
  } catch {
    return false;
  }
}

async function readOrNull(store: TlsStore, name: string): Promise<string | null> {
  try {
    const text = await store.read(name);
    return text && text.includes("-----BEGIN") ? text : null;
  } catch {
    return null;
  }
}

/**
 * Load the stored CA and certificate, or mint a new pair.
 *
 * Stable across restarts on purpose: a new certificate every launch would ask
 * the phone to trust a new CA every launch, which nobody would do twice.
 */
export async function ensureTlsMaterial(store: TlsStore, hosts: string[], now = Date.now()): Promise<TlsMaterial> {
  const [caCertPem, caKeyPem, certPem, keyPem] = await Promise.all([
    readOrNull(store, FILE.ca),
    readOrNull(store, FILE.caKey),
    readOrNull(store, FILE.cert),
    readOrNull(store, FILE.certKey),
  ]);
  if (caCertPem && caKeyPem && certPem && keyPem) {
    const stored: TlsMaterial = { caCertPem, caKeyPem, certPem, keyPem, hosts };
    if (materialUsable(stored, hosts, now)) return stored;
  }
  const fresh = createTlsMaterial(hosts, now);
  await store.write(FILE.ca, fresh.caCertPem);
  await store.write(FILE.caKey, fresh.caKeyPem);
  await store.write(FILE.cert, fresh.certPem);
  await store.write(FILE.certKey, fresh.keyPem);
  return fresh;
}

/** The CA as a .crt body: HarmonyOS and iOS both accept this on import. */
export function caCertificateBody(material: TlsMaterial): string {
  return material.caCertPem;
}

/** DER bytes, for tests that want to parse without the PEM wrapper. */
export function derOf(pem: string): Uint8Array {
  return fromPem(pem);
}
