/**
 * Paint parsed explanation segments into the answer face.
 *
 * The body of each segment still goes through `renderMarkdown`: the text may
 * contain links, embeds or math, and there is exactly one Markdown renderer in
 * this plugin on purpose. This module only owns the block structure.
 */

import type { App } from "obsidian";
import type { Component } from "obsidian";
import { parseExplanation, type ExplSegment } from "./explanation";
import { renderMarkdown } from "./render";

function paintSegment(
  app: App,
  component: Component,
  host: HTMLElement,
  segment: ExplSegment,
  sourcePath: string,
): void {
  const row = host.createDiv({ cls: "sfc-exp-seg" });
  row.dataset.kind = segment.key;
  if (segment.label) row.createDiv({ cls: "sfc-exp-label", text: segment.label });
  const body = row.createDiv({ cls: "sfc-exp-body" });
  if (segment.key === "action" && segment.steps?.length) {
    const list = body.createEl("ol", { cls: "sfc-exp-steps" });
    for (const step of segment.steps) {
      const item = list.createEl("li");
      void renderMarkdown(app, component, item, step, sourcePath);
    }
    return;
  }
  if (segment.key === "pitfall" && segment.steps?.length) {
    const list = body.createEl("ul", { cls: "sfc-exp-steps" });
    for (const item of segment.steps) {
      const li = list.createEl("li");
      void renderMarkdown(app, component, li, item, sourcePath);
    }
    return;
  }
  void renderMarkdown(app, component, body, segment.body, sourcePath);
}

export async function renderExplanation(
  app: App,
  component: Component,
  target: HTMLElement,
  text: string,
  sourcePath: string,
): Promise<void> {
  const segments = parseExplanation(text);
  if (!segments.length) return;
  for (const segment of segments) {
    if (segment.key === "raw") {
      await renderMarkdown(app, component, target, segment.body, sourcePath);
      continue;
    }
    paintSegment(app, component, target, segment, sourcePath);
  }
}
