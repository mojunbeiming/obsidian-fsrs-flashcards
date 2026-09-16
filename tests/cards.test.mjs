import assert from "node:assert/strict";
import { test } from "node:test";

import {
  looksLikeCardSource,
  markerLine,
  noteTags,
  parseCards,
  tagsOf,
} from "../.build/cards.js";

const parse = (text, overrides = {}) => parseCards(text, { path: "notes/a.md", ...overrides });

test("a single-line card yields one card with both halves", () => {
  const cards = parse("What is a monad? :: A monoid in the category of endofunctors.");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, "basic");
  assert.equal(cards[0].front, "What is a monad?");
  assert.equal(cards[0].back, "A monoid in the category of endofunctors.");
  assert.equal(cards[0].line, 1);
});

test("an indented continuation becomes the answer", () => {
  const cards = parse(["Capital of France? ::", "  Paris, on the Seine.", "  Population about 2.1 million."].join("\n"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "Capital of France?");
  assert.equal(cards[0].back, "Paris, on the Seine.\nPopulation about 2.1 million.");
});

test("a blank line ends a continuation, so the next paragraph is not swallowed", () => {
  const cards = parse(["Question? ::", "  first answer line", "", "Some unrelated prose."].join("\n"));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].back, "first answer line");
});

test("an empty half is not a card", () => {
  assert.equal(parse("just :: ").length, 0);
  assert.equal(parse(":: only an answer").length, 0);
  assert.equal(parse("a line with no marker").length, 0);
});

test("a marker inside an inline code span is documentation, not a card", () => {
  // Otherwise the note explaining the syntax fills the queue with itself.
  assert.equal(parse("write `front :: back` to make a card").length, 0);
  assert.equal(markerLine("write `front :: back`", "::"), false);
  assert.equal(markerLine("front :: back", "::"), true);
});

test("fenced code blocks are skipped entirely", () => {
  const text = ["Here is the syntax:", "```markdown", "front :: back", "```", "real :: card"].join("\n");
  const cards = parse(text);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "real");
});

test("frontmatter is skipped", () => {
  const text = ["---", "title: a :: b", "---", "real :: card"].join("\n");
  const cards = parse(text);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "real");
});

test("a bare `---` that is not frontmatter does not swallow the note", () => {
  const text = ["Some text.", "---", "real :: card"].join("\n");
  assert.equal(parse(text).length, 1);
});

test("a `deck:` line retargets later cards and back-fills earlier ones", () => {
  // Back-filling is what lets a deck line be added at the top of an existing
  // note without reordering its cards.
  const text = ["first :: one", "deck: 英语", "second :: two"].join("\n");
  const cards = parse(text);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].deck, "英语");
  assert.equal(cards[1].deck, "英语");
});

test("a folder rule supplies the deck when no `deck:` line does", () => {
  const cards = parse("a :: b", { folderDeck: "日语" });
  assert.equal(cards[0].deck, "日语");
  // An explicit deck line still wins, because it is the more specific intent.
  const explicit = parse("deck: 政治\na :: b", { folderDeck: "日语" });
  assert.equal(explicit[0].deck, "政治");
});

test("tags are collected from the card and from the note", () => {
  const text = ["#flashcards/日语", "word :: meaning #n5"].join("\n");
  const cards = parse(text);
  assert.ok(cards[0].tags.includes("flashcards/日语"));
  assert.ok(cards[0].tags.includes("n5"));
  // Tags are stripped from the displayed text, not left in it.
  assert.equal(cards[0].back, "meaning");
});

test("a ^block-id anchors the id and is stripped from the text", () => {
  const text = "front :: back ^card-1";
  const cards = parse(text);
  assert.equal(cards[0].block, "card-1");
  assert.equal(cards[0].back, "back");
  assert.match(cards[0].id, /card-1/);
});

test("ids are stable across unrelated edits and change with the card text", () => {
  const a = parse(["unrelated line", "front :: back"].join("\n"))[0];
  const b = parse(["a different unrelated line", "front :: back"].join("\n"))[0];
  assert.equal(a.id, b.id, "id should not depend on where the card sits");
  const c = parse("front :: CHANGED")[0];
  assert.notEqual(a.id, c.id, "a changed card is a different card");
});

test("a block id makes the id survive a text edit", () => {
  const a = parse("front :: back ^keep-me")[0];
  const b = parse("front :: EDITED ^keep-me")[0];
  assert.equal(a.id, b.id);
});

test("cloze produces one card per ordinal", () => {
  const cards = parse("The {{c1::mitochondrion}} is the {{c2::powerhouse}} of the cell.");
  assert.equal(cards.length, 2);
  assert.deepEqual(cards.map((card) => card.clozeOrd), [1, 2]);
  // Only the card's own blank is blanked, and the OTHER blank is left as
  // written rather than filled in: a two-blank sentence must still show that
  // there is a second blank, or the question reads as being about the sentence
  // as a whole.
  assert.equal(cards[0].front, "The [...] is the {{c2::powerhouse}} of the cell.");
  assert.equal(cards[0].back, "The mitochondrion is the powerhouse of the cell.");
  assert.equal(cards[1].front, "The {{c1::mitochondrion}} is the [...] of the cell.");
  assert.equal(cards[1].back, "The mitochondrion is the powerhouse of the cell.");
});

test("a repeated cloze ordinal yields one card, not two", () => {
  const cards = parse("{{c1::a}} and again {{c1::a}}");
  assert.equal(cards.length, 1);
});

test("cloze can be turned off without turning the line into a nonsense card", () => {
  // The disabled path must still recognise the syntax and skip the line: a
  // cloze marker contains `::`, so falling through would produce one junk card
  // whose front is `x {{c1` the moment a user disabled cloze cards.
  const cards = parse("x {{c1::y}} z", { cloze: false });
  assert.equal(cards.length, 0);
  // A plain card on a later line is unaffected.
  const mixed = parse(["x {{c1::y}} z", "front :: back"].join("\n"), { cloze: false });
  assert.deepEqual(mixed.map((card) => card.front), ["front"]);
});

test("a cloze hint after :: is not shown in the answer", () => {
  const cards = parse("{{c1::Paris::city}} is the capital.");
  assert.equal(cards[0].back, "Paris is the capital.");
});

test("the marker is configurable", () => {
  const cards = parse("front => back", { marker: "=>" });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, "front");
  assert.equal(cards[0].back, "back");
});

test("an answer containing the marker is consumed once, not re-scanned", () => {
  // Re-scanning the body would report the card twice.
  const text = ["a :: b :: c"].join("\n");
  const cards = parse(text);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].back, "b :: c");
});

test("multiple cards on consecutive lines are all found", () => {
  const cards = parse(["one :: 1", "two :: 2", "three :: 3"].join("\n"));
  assert.deepEqual(cards.map((card) => card.front), ["one", "two", "three"]);
  assert.deepEqual(cards.map((card) => card.line), [1, 2, 3]);
});

test("CRLF line endings are handled", () => {
  const cards = parse("one :: 1\r\ntwo :: 2\r\n");
  assert.equal(cards.length, 2);
  assert.equal(cards[0].back, "1");
});

test("tagsOf and noteTags agree, and ignore a hash mid-word", () => {
  assert.deepEqual(tagsOf("a #one b #two/three"), ["one", "two/three"]);
  assert.deepEqual(tagsOf("colour #FF0000 is a colour").includes("FF0000"), true);
  assert.deepEqual(noteTags("#a\n#b #a"), ["a", "b"]);
});

test("looksLikeCardSource is a cheap pre-filter that errs toward scanning", () => {
  assert.equal(looksLikeCardSource("a :: b", []), true);
  assert.equal(looksLikeCardSource("{{c1::x}}", []), true);
  assert.equal(looksLikeCardSource("#flashcards/日语\nplain text", ["flashcards"]), true);
  assert.equal(looksLikeCardSource("plain prose with no cards", ["flashcards"]), false);
  assert.equal(looksLikeCardSource("plain prose", []), false);
});