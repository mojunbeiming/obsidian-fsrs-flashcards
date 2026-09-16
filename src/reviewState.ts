/**
 * Whether the review pane is safe to rebuild.
 *
 * `refresh()` used to mean "throw the current card away and pick a new one",
 * which is fine while nothing is on screen and catastrophic once the user has
 * started answering: a background scan would clear the picked option or the
 * typed answer out from under them and the click would look like it did
 * nothing. The decision of *when* the card may be replaced is small, subtle and
 * worth testing on its own, so it lives here as a pure function.
 *
 * Pure: no Obsidian import, no DOM, no clock.
 */

/** The slice of review state that says whether the user has acted. */
export interface AnswerState {
  /** `null` until the card has been graded. */
  verdict: unknown | null;
  /** True after "show answer". */
  revealed: boolean;
  /** The half-built response; `"none"` means untouched. */
  reply: { kind: string };
}

/** `"none"` is the only reply kind that means "nothing typed or picked yet". */
export function answerStarted(reply: { kind: string }): boolean {
  return reply.kind !== "none";
}

/**
 * Has the user done anything on this card that a re-render would destroy?
 *
 * A picked option in a multi-select question counts even before submission, and
 * so does text in a blank: both are work the user did, and both are lost if the
 * card is replaced.
 */
export function answerInProgress(state: AnswerState): boolean {
  return state.verdict !== null || state.revealed || answerStarted(state.reply);
}

/**
 * May `refresh()` keep the current card instead of advancing?
 *
 * The card must still exist: a scan that deleted it has to win, or the pane
 * would keep showing a card the store no longer has. Everything else is about
 * not interrupting an answer.
 */
export function shouldKeepCard(
  cardId: string | null,
  cardExists: boolean,
  state: AnswerState,
): boolean {
  return cardId !== null && cardExists && answerInProgress(state);
}
