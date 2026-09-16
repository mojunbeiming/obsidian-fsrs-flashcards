/**
 * What the status bar says.
 *
 * One line of text, kept in its own module because the interesting part is the
 * *wording*, and wording is not testable from inside a view that needs a live
 * app. The rule it encodes:
 *
 * **Nothing due is "卡片", not "卡片 0".** A zero is a count of something that
 * is not there, and a status bar repeating "0" all day trains the eye to stop
 * reading it -- which costs the one moment it does have something to say. The
 * same reasoning the check-in plugin uses for its empty grid.
 */

/** The prefix, so the three states read as one family. */
const LABEL = "卡片";

/**
 * The status bar text for a due count.
 *
 * `count` is what the queue would serve *now*, not a total: the number has to
 * agree with what opening the pane actually shows, or it becomes a number the
 * user learns to distrust.
 */
export function dueLabel(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return LABEL;
  return `${LABEL} ${Math.floor(count)}`;
}

/** The tooltip, which is where the explanation fits. */
export function dueTooltip(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "今天没有到期的卡片。点这里打开卡片中心。";
  return `今天有 ${Math.floor(count)} 张卡片到期。点这里打开卡片中心。`;
}

/**
 * The "already studied" marker for a card in the library.
 *
 * A different question from the scheduler's state, which is why it has its own
 * marker rather than being folded into it: `new` / `learning` / `review` answer
 * "what will the scheduler do next", and the thing a person actually asks about
 * a card in a list is "have I ever studied this?". A card in learning has been;
 * a card migrated from v0.1 can sit in `review` with zero reps and has not.
 *
 * `reps` is the whole test, and `null` means "do not show a marker" rather than
 * an empty marker -- returning `"已学 0 次"` would be a contradiction on screen.
 */
export function studiedLabel(reps: number): string | null {
  if (!Number.isFinite(reps) || reps <= 0) return null;
  return `已学 ${Math.floor(reps)} 次`;
}