/**
 * What the person is looking at right now, for widgets that are not pages.
 *
 * The pomodoro bubble floats over every route and its AI section needs to know
 * which card is on screen ("explain this one"). Pages are the only things that
 * know that, so they publish it here instead of the bubble guessing from the
 * URL hash, which would break the moment a route gains a query parameter.
 */

export interface CardContext {
  id: string;
  deck: string;
}

let shown: CardContext | null = null;

export function setCurrentCard(id: string, deck: string): void {
  if (!id) return;
  shown = { id, deck: deck || "" };
}

export function currentCard(): CardContext | null {
  return shown;
}
