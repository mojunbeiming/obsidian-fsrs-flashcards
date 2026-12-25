/**
 * The five-part explanation, parsed into segments.
 *
 * Every card's explanation is written in the same shape -- 结论 / 为什么 /
 * 动作 / 坑 / 例 -- but it reaches the plugin as one blob of text. Rendering
 * that blob through the Markdown renderer collapses single newlines into
 * spaces, which turned 476 of 704 explanations into a single dense paragraph
 * on the back of the card. Keeping the split here (pure, testable) means the
 * renderer only has to lay out blocks, and a note-side edit that keeps the
 * labels keeps working.
 *
 * Anything that does not look like the five-part shape is returned as one
 * `raw` segment, so an old card or a hand-written explanation still renders.
 */

export type ExplKey = "conclusion" | "why" | "action" | "pitfall" | "example" | "raw";

export interface ExplSegment {
  key: ExplKey;
  label: string;
  body: string;
  /** Only for `action`: the 第一步/第二步 markers split out, when present. */
  steps?: string[];
}

const KEY_BY_LABEL: Record<string, ExplKey> = {
  结论: "conclusion",
  为什么: "why",
  动作: "action",
  坑: "pitfall",
  例: "example",
};

const LABEL_BY_KEY: Record<ExplKey, string> = {
  conclusion: "结论",
  why: "为什么",
  action: "动作",
  pitfall: "坑",
  example: "例",
  raw: "",
};

const LABEL_RE = /\*\*(结论|为什么|动作|坑|例)\*\*\s*[：:]?/g;
const STEP_RE = /第[一二三四五六七八九十]+步\s*[，,。：:]?/g;

/** Collapse the copy-paste whitespace a marked-up note tends to carry. */
function tidy(value: string): string {
  return value.replace(/\s*\n\s*/g, " ").replace(/[ \t]+/g, " ").trim();
}

function splitSteps(body: string): string[] | undefined {
  const marks = [...body.matchAll(STEP_RE)];
  if (marks.length < 2) return undefined;
  const steps: string[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : body.length;
    const step = tidy(body.slice(start, end)).replace(/[；;]$/, "").trim();
    if (step) steps.push(step);
  }
  return steps.length >= 2 ? steps : undefined;
}

function splitItems(body: string): string[] {
  return body
    .split(/[；;]/)
    .map((part) => tidy(part))
    .filter(Boolean);
}

/**
 * Parse one explanation into ordered segments.
 *
 * Fewer than two labels is treated as free-form text: guessing a split there
 * would silently reorder the author's words.
 */
export function parseExplanation(text: string): ExplSegment[] {
  const raw = String(text ?? "").replace(/\r\n/g, "\n").trim();
  if (!raw) return [];
  const marks = [...raw.matchAll(LABEL_RE)];
  if (marks.length < 2) {
    return [{ key: "raw", label: "", body: raw }];
  }
  const segments: ExplSegment[] = [];
  for (let i = 0; i < marks.length; i += 1) {
    const label = marks[i][1];
    const key = KEY_BY_LABEL[label];
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : raw.length;
    const body = tidy(raw.slice(start, end));
    if (!body) continue;
    const segment: ExplSegment = { key, label: LABEL_BY_KEY[key], body };
    if (key === "action") {
      const steps = splitSteps(body);
      if (steps) segment.steps = steps;
    }
    if (key === "pitfall") {
      const items = splitItems(body);
      if (items.length >= 2) segment.steps = items;
    }
    segments.push(segment);
  }
  return segments.length >= 2 ? segments : [{ key: "raw", label: "", body: raw }];
}
