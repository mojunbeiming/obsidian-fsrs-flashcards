/**
 * The card library's filter, as plain data.
 *
 * Three chip rows and a list picker all write into the same object, so the
 * rules for "what happens when you tap the chip that is already on" live here
 * rather than in each row's click handler. A test can then hold the rule
 * still without a browser.
 */

export interface CardsQueryState {
  q: string;
  deck: string;
  state: string;
  kind: string;
  tag: string;
  sort: string;
  list: string;
  /** Paging cursor; never part of the URL, the screen owns it. */
  offset: number;
}

export const EMPTY_CARDS_QUERY: CardsQueryState = {
  q: "",
  deck: "",
  state: "",
  kind: "",
  tag: "",
  sort: "",
  list: "",
  offset: 0,
};

/** Read the filter out of the URL, ignoring anything that is not a string. */
export function readCardsQuery(params: URLSearchParams): CardsQueryState {
  return {
    q: params.get("q") ?? "",
    deck: params.get("deck") ?? "",
    state: params.get("state") ?? "",
    kind: params.get("kind") ?? "",
    tag: params.get("tag") ?? "",
    sort: params.get("sort") ?? "",
    list: params.get("list") ?? "",
    offset: 0,
  };
}

/**
 * Tapping the chip that is already on turns it off.
 *
 * A one-of-many group whose "all" entry is a real choice does not need to be
 * un-clearable: the previous behaviour was that the only way back to "全部"
 * was to find the first chip, which on a phone is a scroll away.
 */
export function toggleChoice(current: string, value: string, empty = ""): string {
  return current === value ? empty : value;
}

/** The URL for a filter, without the paging fields. */
export function cardsQueryHash(query: CardsQueryState, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...query, ...extra })) {
    if (key === "offset" || key === "limit") continue;
    if (value) params.set(key, String(value));
  }
  const text = params.toString();
  return "#/cards" + (text ? "?" + text : "");
}

/** How many filters are narrowing the library right now (search included). */
export function activeFilterCount(query: CardsQueryState): number {
  let count = 0;
  if (query.q) count += 1;
  if (query.deck) count += 1;
  if (query.state) count += 1;
  if (query.sort) count += 1;
  if (query.list) count += 1;
  if (query.kind) count += 1;
  if (query.tag) count += 1;
  return count;
}

/** Clear one dimension, leaving the rest of the filter alone. */
export function clearFilter(query: CardsQueryState, key: keyof CardsQueryState): CardsQueryState {
  return { ...query, [key]: "" };
}
