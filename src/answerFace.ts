/**
 * The answer side, as plain text, without Obsidian.
 *
 * The desktop study view and the phone-facing web service must agree on what
 * "the answer" is. If they each kept their own switch over question kinds, the
 * first new kind would be added to one and forgotten in the other, and the
 * phone would show a blank answer for exactly the cards the user cared enough
 * to author. So the switch lives here, takes a Card, and returns a string.
 */

import type { Card } from "../sdk/src/types";
import { optionLetter } from "./question";

/** The answer a mechanical grader would have accepted, in one line. */
export function correctAnswerText(card: Card): string {
  const content = card.content;
  if (!content) return "";
  switch (content.kind) {
    case "blank":
      return (content.blanks ?? []).flatMap((blank) => blank.answers).join(" / ");
    case "choice":
      return (content.options ?? [])
        .map((option, index) => (option.correct ? optionLetter(index) : ""))
        .filter(Boolean)
        .join("");
    case "truefalse":
      return content.tf === true ? "真" : content.tf === false ? "假" : "";
    case "short":
    case "recall":
    case "essay":
      return (content.answer ?? "").trim();
    case "custom":
      return content.custom?.grader === "accept"
        ? (content.custom.accept ?? []).join(" / ")
        : (content.answer ?? "").trim();
    default:
      return "";
  }
}

/**
 * The body shown after the question.
 *
 * Authored answer text wins; otherwise the back side of a linked note; otherwise
 * the one-line answer. This is the same precedence studyView uses, and it is
 * here so the web surface cannot drift from the desktop one.
 */
export function answerBodyText(card: Card, back: string | null | undefined): string {
  const stored = (card.content?.answer ?? "").trim();
  if (stored) return stored;
  return (back ?? "").trim() || correctAnswerText(card);
}
