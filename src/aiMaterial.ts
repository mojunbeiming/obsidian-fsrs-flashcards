/**
 * What can be turned into cards: typed text, a chosen selection, or pictures.
 *
 * The old panel had one of these -- images -- and the shape of that limitation
 * was visible everywhere: the drop zone was the whole feature, the generate
 * button was disabled until a file existed, and a text-only model was told the
 * feature was unavailable. A union with three members is what lets the panel say
 * "this source needs no model capability" without a branch per call site.
 *
 * The image member carries a *count*, not the bytes: encoding is deferred to the
 * request, and the model never reads a field this module returns.
 *
 * Pure: no Obsidian, no DOM, no `File`.
 */

export type AiMaterial =
  | { kind: "text"; text: string }
  | { kind: "selection"; text: string; file: string; fromLine: number; toLine: number }
  | { kind: "image"; count: number };

/**
 * How much text one request may carry.
 *
 * Not the model's ceiling but a working limit: the prompt already asks for at
 * most `aiMaxCards` cards, and a chapter pasted whole is a request whose reply is
 * truncated long before its value shows up. Splitting the material is the honest
 * instruction, and the message says so.
 */
export const MATERIAL_TEXT_LIMIT = 20_000;

/** What is missing, in the interface language. Empty means the material is usable. */
export function validateMaterial(material: AiMaterial, options: { maxImages: number }): string[] {
  const problems: string[] = [];
  if (material.kind === "image") {
    if (material.count <= 0) problems.push("先加一张图片。");
    else if (material.count > options.maxImages) problems.push(`一次最多 ${options.maxImages} 张图片。`);
    return problems;
  }
  const text = material.text.trim();
  if (!text) {
    problems.push(material.kind === "selection" ? "选中的内容是空的。" : "先输入要识别的内容。");
  } else if (text.length > MATERIAL_TEXT_LIMIT) {
    problems.push(`一次最多 ${MATERIAL_TEXT_LIMIT} 字，现在 ${text.length} 字；先拆成几段分别制卡。`);
  }
  return problems;
}

/** Characters that will travel as text; images carry none. */
export function materialCharCount(material: AiMaterial): number {
  return material.kind === "image" ? 0 : material.text.trim().length;
}