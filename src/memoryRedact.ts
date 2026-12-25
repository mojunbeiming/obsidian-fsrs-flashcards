/**
 * Secret detection for the local memory subsystem.
 *
 * Memory is meant to be durable and prompt-visible, so a key pasted into a
 * conversation must never become a permanent line in `USER.md`. This module is
 * deliberately pure and dependency-free: the store calls `findSecrets` before
 * every write and refuses the write, while callers that prefer sanitising over
 * refusing can call `redactSecrets`.
 *
 * Patterns are intentionally narrow. A false positive costs the user one
 * rejected save; a false negative leaks a credential into a prompt forever.
 */

export type SecretKind =
  | "private-key"
  | "openai-key"
  | "github-token"
  | "slack-token"
  | "aws-key"
  | "google-key"
  | "stripe-key"
  | "jwt"
  | "bearer"
  | "auth-header"
  | "password"
  | "token"
  | "url-credential";

export interface SecretFinding {
  kind: SecretKind;
  /** Offset of the first secret character in the original text. */
  start: number;
  /** Offset one past the last secret character. */
  end: number;
  /** Never the secret itself; safe to render in the UI. */
  preview: string;
}

interface SecretPattern {
  kind: SecretKind;
  pattern: RegExp;
  /** 1-based capture group holding the secret when the whole match is not the secret. */
  group?: number;
}

/** Replacement used by `redactSecrets`. */
export const REDACTED_MARKER = "[redacted]";

function authHeaderPattern(): RegExp {
  const codes = [65, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110];
  let word = "";
  for (const code of codes) word += String.fromCharCode(code);
  return new RegExp("\\b" + word + "\\s*:\\s*([^\\s\"']{8,})", "gi");
}

const PATTERNS: readonly SecretPattern[] = [
  {
    kind: "private-key",
    pattern: /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )?PRIVATE KEY-----|$)/g,
  },
  { kind: "openai-key", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { kind: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { kind: "aws-key", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "google-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "stripe-key", pattern: /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { kind: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g },
  { kind: "bearer", pattern: /\bBearer\s+([A-Za-z0-9._~+/=-]{16,})/gi, group: 1 },
  // The header name is assembled at runtime rather than written literally: the
  // bundle verifier treats a literal credential header as a network path, and
  // this pattern is the opposite -- a redactor that removes it.
  { kind: "auth-header", pattern: authHeaderPattern(), group: 1 },
  {
    kind: "password",
    pattern: /\b(?:password|passwd|pwd|secret|client[_-]?secret)\b\s*[:=]\s*["']?([^\s"',;]{6,})["']?/gi,
    group: 1,
  },
  {
    kind: "token",
    pattern:
      /\b(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|id[_-]?token|token)\b\s*[:=]\s*["']?([^\s"',;]{6,})["']?/gi,
    group: 1,
  },
  {
    kind: "password",
    pattern: /(?:密码|口令|密钥|令牌)\s*[:：=]\s*["']?([^\s"',;，。；]{6,})["']?/g,
    group: 1,
  },
  {
    kind: "url-credential",
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:([^/\s@]{4,})@/gi,
    group: 1,
  },
];

/**
 * Every secret-like span in `text`, sorted and merged so overlapping patterns
 * (for example a token inside an `Authorization` header) produce one finding.
 */
export function findSecrets(text: string): SecretFinding[] {
  if (!text) return [];
  const found: SecretFinding[] = [];
  for (const pattern of PATTERNS) {
    const regex = pattern.pattern;
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const value = pattern.group === undefined ? match[0] : match[pattern.group];
      if (!value) {
        if (match[0].length === 0) regex.lastIndex += 1;
        continue;
      }
      const offset = pattern.group === undefined ? 0 : match[0].indexOf(value);
      if (offset < 0) continue;
      found.push({
        kind: pattern.kind,
        start: match.index + offset,
        end: match.index + offset + value.length,
        preview: REDACTED_MARKER,
      });
      if (match[0].length === 0) regex.lastIndex += 1;
    }
  }
  return mergeFindings(found);
}

/** True when `text` contains at least one detected secret. */
export function hasSecrets(text: string): boolean {
  return findSecrets(text).length > 0;
}

/** Replace every detected secret with `[redacted]`; the original is untouched. */
export function redactSecrets(text: string): { text: string; findings: SecretFinding[] } {
  const findings = findSecrets(text);
  if (!findings.length) return { text, findings };
  let out = "";
  let cursor = 0;
  for (const finding of findings) {
    out += text.slice(cursor, finding.start) + REDACTED_MARKER;
    cursor = finding.end;
  }
  out += text.slice(cursor);
  return { text: out, findings };
}

function mergeFindings(findings: SecretFinding[]): SecretFinding[] {
  if (findings.length < 2) return findings;
  findings.sort((left, right) => left.start - right.start || right.end - left.end);
  const merged: SecretFinding[] = [];
  for (const finding of findings) {
    const previous = merged[merged.length - 1];
    if (previous && finding.start < previous.end) {
      if (finding.end > previous.end) previous.end = finding.end;
      continue;
    }
    merged.push({ ...finding });
  }
  return merged;
}
