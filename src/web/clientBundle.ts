// Runtime half of the self-contained LAN client bundle.  The build replaces the
// payload identifier in main.ts with a string produced by scripts/client-bundle.cjs.
// This module has no Obsidian, Node or filesystem dependency, so node --test
// exercises the exact decoder the shipped plugin uses.
import type { StaticAsset, StaticAssets } from "./httpServer";

export const CLIENT_BUNDLE_FORMAT = "sfc-embedded-client-v1";
export const CLIENT_BUNDLE_PREFIX = "SFC_CLIENT_BUNDLE_V1:";

/** The five browser files shipped inside main.js. */
export const CLIENT_ASSET_TYPES = {
  "app.js": "text/javascript; charset=utf-8",
  "app.css": "text/css; charset=utf-8",
  "sw.js": "text/javascript; charset=utf-8",
  "manifest.webmanifest": "application/manifest+json; charset=utf-8",
  "icon.svg": "image/svg+xml",
} as const;
export type ClientAssetName = keyof typeof CLIENT_ASSET_TYPES;
export interface EmbeddedClientFile {
  contentType: string;
  sha256: string;
  content: string;
}
export interface EmbeddedClientBundle {
  format: typeof CLIENT_BUNDLE_FORMAT;
  version: string;
  files: Record<ClientAssetName, EmbeddedClientFile>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Decode the versioned payload, rejecting a partial or mislabelled bundle. */
export function decodeEmbeddedClientBundle(payload: string): EmbeddedClientBundle {
  if (typeof payload !== "string" || !payload.startsWith(CLIENT_BUNDLE_PREFIX)) {
    throw new Error("内置客户端资源缺少版本前缀");
  }
  const encoded = payload.slice(CLIENT_BUNDLE_PREFIX.length);
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("内置客户端资源编码无效");
  }
  let parsed: unknown;
  try {
    const binary = globalThis.atob(encoded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("内置客户端资源无法解码");
  }
  if (!record(parsed) || parsed.format !== CLIENT_BUNDLE_FORMAT || typeof parsed.version !== "string" || !parsed.version) {
    throw new Error("内置客户端资源格式或版本无效");
  }
  const version = parsed.version;
  if (!record(parsed.files)) throw new Error("内置客户端资源缺少文件清单");
  const names = Object.keys(CLIENT_ASSET_TYPES) as ClientAssetName[];
  const actual = Object.keys(parsed.files);
  if (actual.length !== names.length || names.some((name) => !actual.includes(name))) {
    throw new Error("内置客户端资源文件不完整");
  }
  const files = {} as Record<ClientAssetName, EmbeddedClientFile>;
  for (const name of names) {
    const entry = parsed.files[name];
    if (!record(entry)) throw new Error(`内置客户端资源 ${name} 无效`);
    const { content, contentType, sha256 } = entry;
    if (typeof content !== "string" || !content || typeof contentType !== "string" || contentType !== CLIENT_ASSET_TYPES[name] || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`内置客户端资源 ${name} 无效`);
    }
    files[name] = { contentType, sha256, content };
  }
  return { format: CLIENT_BUNDLE_FORMAT, version, files };
}

/** The LAN server's StaticAssets backed only by the bundle inside main.js. */
export function clientAssetsFromEmbeddedBundle(payload: string): StaticAssets {
  const bundle = decodeEmbeddedClientBundle(payload);
  return {
    read: (name) => {
      if (!Object.prototype.hasOwnProperty.call(CLIENT_ASSET_TYPES, name)) return Promise.resolve(null);
      const entry = bundle.files[name as ClientAssetName];
      const asset: StaticAsset = { body: entry.content, contentType: entry.contentType };
      return Promise.resolve(asset);
    },
  };
}
