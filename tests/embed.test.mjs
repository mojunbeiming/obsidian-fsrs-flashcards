/**
 * Embed syntax and the exportable index.
 *
 * Two small pieces of string handling that both have a silent failure mode: a
 * malformed embed renders as nothing (or worse, as a link to a file that does not
 * exist), and a malformed index block means the cards are not recoverable on the
 * next machine. Neither throws, so both need tests.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  INDEX_BLOCK_LANGUAGE,
  MEDIA_ROOT,
  RECORDING_LIMIT_MS,
  RECORDING_MIME_CANDIDATES,
  attachmentName,
  decodeIndex,
  embedMarkdown,
  embedTarget,
  encodeIndex,
  extensionForMime,
  extensionOf,
  findOrphanMedia,
  insertAt,
  isEmbeddable,
  mediaDestination,
  mediaFileName,
  mediaFolderName,
  mediaNamesIn,
  mediaPath,
  passageKey,
  pickRecordingMime,
  previewImport,
  referencedText,
  uniqueName,
} from "../.build/embed.js";

// -- embed syntax -----------------------------------------------------------

test("an image and an audio file are embedded, anything else is linked", () => {
  assert.equal(embedMarkdown("图.png"), "![[图.png]]");
  assert.equal(embedMarkdown("录音.webm"), "![[录音.webm]]");
  assert.equal(embedMarkdown("笔记.md"), "[[笔记.md]]");
  assert.equal(embedMarkdown("表格.csv"), "[[表格.csv]]");
});

test("the extension is read from the end of the path, case-insensitively", () => {
  assert.equal(extensionOf("a/b/图.PNG"), "png");
  assert.equal(extensionOf("附 件/录 音.WebM"), "webm");
  assert.equal(extensionOf("无扩展名"), "");
  assert.equal(extensionOf(".hidden"), "");
  assert.equal(isEmbeddable("a/b/图.JPEG"), true);
  assert.equal(isEmbeddable("a/b/文档.md"), false);
});

test("backslashes are normalised, so a Windows path still works", () => {
  assert.equal(embedMarkdown("附件\\图.png"), "![[附件/图.png]]");
});

test("a path that would break the wikilink is refused instead of written", () => {
  // The pipe, the hash and the caret are syntax. A name containing one cannot be
  // escaped inside a wikilink, and a broken embed that looks fine is worse than
  // an error the user can act on.
  for (const bad of ["图|1.png", "图#1.png", "图^1.png", "图[1].png", "图\n1.png", ""]) {
    assert.equal(embedMarkdown(bad), null, `expected refusal for ${JSON.stringify(bad)}`);
    assert.equal(embedTarget(bad), null);
  }
});

test("a space in the name is fine, because a wikilink supports it", () => {
  assert.equal(embedMarkdown("附件/图 1.png"), "![[附件/图 1.png]]");
});

test("a size hint uses the pipe field", () => {
  assert.equal(embedMarkdown("图.png", { size: 300 }), "![[图.png|300]]");
  assert.equal(embedMarkdown("图.png", { size: 0 }), "![[图.png]]");
});

test("an audio range uses the fragment and coexists with the size", () => {
  assert.equal(embedMarkdown("录音.webm", { range: { from: 10 } }), "![[录音.webm#t=10]]");
  assert.equal(embedMarkdown("录音.webm", { range: { from: 10, to: 20 } }), "![[录音.webm#t=10,20]]");
  assert.equal(
    embedMarkdown("录音.webm", { range: { from: 10, to: 20 }, size: 300 }),
    "![[录音.webm#t=10,20|300]]",
  );
});

test("a backwards range is corrected rather than written inverted", () => {
  assert.equal(embedMarkdown("录音.webm", { range: { from: 30, to: 10 } }), "![[录音.webm#t=30,30]]");
});

test("a caption goes on its own line under the embed", () => {
  assert.equal(embedMarkdown("图.png", { caption: "图 1：资本主义" }), "![[图.png]]\n图 1：资本主义");
  assert.equal(embedMarkdown("图.png", { caption: "   " }), "![[图.png]]");
});

// -- inserting into a field -------------------------------------------------

test("an insertion into an empty field is the text plus a trailing newline", () => {
  // The trailing newline is there so a second insertion lands on its own line
  // instead of being glued to the first one.
  assert.deepEqual(insertAt("", 0, "![[图.png]]"), { text: "![[图.png]]\n", caret: 11 });
});

test("an embed after a sentence gets a blank line, so it renders as a block", () => {
  const result = insertAt("这是材料。", 5, "![[图.png]]");
  assert.equal(result.text, "这是材料。\n\n![[图.png]]\n");
});

test("an insertion at the start does not add a leading blank line", () => {
  const result = insertAt("后面的内容", 0, "![[图.png]]");
  assert.ok(result.text.startsWith("![[图.png]]"));
  assert.equal(result.text, "![[图.png]]\n\n后面的内容");
});

test("an insertion into the middle splices rather than appending", () => {
  const result = insertAt("前中后", 1, "X");
  assert.ok(result.text.startsWith("前"));
  assert.ok(result.text.includes("X"));
  assert.ok(result.text.endsWith("中后"));
  // The caret lands after what was inserted, so a second insert follows it.
  const second = insertAt(result.text, result.caret, "Y");
  assert.ok(second.text.indexOf("X") < second.text.indexOf("Y"));
});

test("an offset outside the string is clamped, not thrown", () => {
  assert.ok(insertAt("abc", -5, "X").text.startsWith("X"));
  // An insertion at the very end sits before the trailing newline the helper
  // adds, so the field does not end up with a blank line growing on every paste.
  assert.equal(insertAt("abc", 99, "X").text, "abc\n\nX\n");
  assert.ok(insertAt("abc", 99, "X").text.includes("X"));
});

// -- attachment names -------------------------------------------------------

test("an attachment name is timestamped and Windows-safe", () => {
  const at = new Date(2026, 2, 4, 9, 7, 5);
  const name = attachmentName("录音", ".webm", at);
  assert.equal(name, "录音 20260304-090705.webm");
  // A colon is not legal in a Windows file name, which is exactly why the stamp
  // is not an ISO string.
  assert.equal(name.includes(":"), false);
});

test("a missing or dotted extension still produces a usable name", () => {
  const at = new Date(2026, 0, 1, 0, 0, 0);
  assert.ok(attachmentName("录音", "webm", at).endsWith(".webm"));
  assert.ok(attachmentName("录音", ".webm", at).endsWith(".webm"));
  assert.ok(attachmentName("录音", "", at).endsWith(".bin"));
});

// -- recording formats ------------------------------------------------------

test("a mime type maps to a file extension", () => {
  assert.equal(extensionForMime("audio/webm;codecs=opus"), "webm");
  assert.equal(extensionForMime("audio/webm"), "webm");
  assert.equal(extensionForMime("audio/ogg;codecs=opus"), "ogg");
  assert.equal(extensionForMime("audio/mp4"), "m4a");
  assert.equal(extensionForMime("image/png"), "png");
  assert.equal(extensionForMime(""), "bin");
  assert.equal(extensionForMime("audio/unknown-thing"), "bin");
});

test("the first supported recording format wins", () => {
  // The choice has to be made by asking: a codec that is missing fails at start
  // rather than at construction, and which one is missing depends on the Electron
  // build.
  assert.equal(pickRecordingMime((mime) => mime === "audio/webm"), "audio/webm");
  assert.equal(pickRecordingMime(() => true), RECORDING_MIME_CANDIDATES[0]);
  assert.equal(pickRecordingMime(() => false), null);
  // Preferring the codec-qualified name matters: it is the one that carries Opus.
  assert.ok(RECORDING_MIME_CANDIDATES[0].includes("opus"));
});

test("a recording is bounded, so a forgotten one does not fill the disk", () => {
  assert.equal(RECORDING_LIMIT_MS, 300000);
});

// -- the index block --------------------------------------------------------

const payload = {
  schemaVersion: 1,
  exportedAt: "2026-03-04T12:00:00Z",
  cards: { "b:a.md#sfc-1": { deck: "政治", updatedAt: "2026-03-01" } },
};

test("an index round-trips through a note", () => {
  const text = encodeIndex(payload);
  assert.ok(text.includes("```" + INDEX_BLOCK_LANGUAGE));
  const decoded = decodeIndex(text);
  assert.equal(decoded.ok, true);
  assert.deepEqual(decoded.payload.cards, payload.cards);
  assert.equal(decoded.payload.exportedAt, payload.exportedAt);
});

test("the block is found wherever it sits in the note", () => {
  const text = ["# 卡片索引", "", "这是说明。", "", encodeIndex(payload), "结尾。"].join("\n");
  const decoded = decodeIndex(text);
  assert.equal(decoded.ok, true);
  assert.deepEqual(decoded.payload.cards, payload.cards);
});

test("a note with no block says so rather than throwing", () => {
  assert.deepEqual(decodeIndex("普通笔记"), { ok: false, reason: "no-block" });
  assert.deepEqual(decodeIndex(""), { ok: false, reason: "no-block" });
});

test("a truncated or hand-edited block is reported as bad JSON", () => {
  assert.deepEqual(decodeIndex("```" + INDEX_BLOCK_LANGUAGE + "\n{oops\n```"), {
    ok: false,
    reason: "bad-json",
  });
});

test("a JSON block without cards is rejected rather than imported as nothing", () => {
  // Importing an empty payload silently would look like "the export was empty"
  // instead of "this is not an export".
  assert.deepEqual(decodeIndex("```" + INDEX_BLOCK_LANGUAGE + "\n{\"hello\":1}\n```"), {
    ok: false,
    reason: "bad-shape",
  });
  assert.deepEqual(decodeIndex("```" + INDEX_BLOCK_LANGUAGE + "\n[1,2]\n```").ok, false);
});

test("a missing schema version defaults instead of failing the import", () => {
  const decoded = decodeIndex("```" + INDEX_BLOCK_LANGUAGE + "\n{\"cards\":{}}\n```");
  assert.equal(decoded.ok, true);
  assert.equal(decoded.payload.schemaVersion, 1);
  assert.equal(decoded.payload.exportedAt, "");
});

test("the block the exporter writes round-trips exactly as written", () => {
  // `encodeIndex` ends with an empty line, so the fence is preceded by a
  // newline; the reader must accept the exporter's own output rather than only
  // the hand-written shape.
  const written = "# 索引\n\n" + encodeIndex(payload);
  const decoded = decodeIndex(written);
  assert.equal(decoded.ok, true);
  assert.deepEqual(decoded.payload.cards, payload.cards);
});

test("another JSON block in the same note is not mistaken for the index", () => {
  const text = ["```json", "{\"cards\":{\"wrong\":1}}", "```", "", encodeIndex(payload)].join("\n");
  const decoded = decodeIndex(text);
  assert.equal(decoded.ok, true);
  assert.equal(Object.keys(decoded.payload.cards)[0], "b:a.md#sfc-1");
});

// -- importing --------------------------------------------------------------

test("an import preview separates new cards from newer ones", () => {
  const incoming = {
    fresh: { updatedAt: "2026-03-01" },
    newerThere: { updatedAt: "2099-01-01" },
    olderThere: { updatedAt: "2000-01-01" },
  };
  const existing = {
    newerThere: { updatedAt: "2026-03-01" },
    olderThere: { updatedAt: "2026-03-02" },
  };
  const preview = previewImport(incoming, existing);
  assert.deepEqual(preview.added, ["fresh"]);
  assert.deepEqual(preview.newer, ["newerThere"]);
  assert.deepEqual(preview.kept, ["olderThere"]);
});

test("a card with no timestamp on either side is kept, not overwritten", () => {
  // Equal timestamps mean we cannot tell which is newer, and keeping the local
  // one is the recoverable direction.
  const preview = previewImport({ a: {} }, { a: {} });
  assert.deepEqual(preview.added, []);
  assert.deepEqual(preview.newer, []);
  assert.deepEqual(preview.kept, ["a"]);
});

test("an empty import is not an error", () => {
  assert.deepEqual(previewImport({}, { a: {} }), { added: [], newer: [], kept: [] });
});

// -- where saved media goes -------------------------------------------------
//
// The bug these pins: every pasted screenshot and every recording landed in the
// vault's attachment folder under a name that said nothing about its card, so the
// folder turned into a pile that could not be cleaned up safely.

test("a card's media folder is named after its note and its passage", () => {
  assert.equal(mediaFolderName("测试文本/一、含义.md", "^a1b2c3"), "一、含义-a1b2c3");
  assert.equal(mediaFolderName("笔记.md", "sfc-7f2a"), "笔记-sfc-7f2a");
  // Nested notes keep only their own name: the folder list is one level deep.
  assert.equal(mediaFolderName("a/b/c/深.md", "^x"), "深-x");
});

test("a folder name never contains a character a path cannot hold", () => {
  // The folder is named after the note's *basename*, so a slash in the path is a
  // folder separator rather than something to strip: `测试/报告: 2026.md` keeps
  // `报告` and loses the colon.
  assert.equal(mediaFolderName("测试/报告: 2026.md", "^a1"), "报告 2026-a1");
  // Every character that cannot appear in a path segment, in one name. `/` ends
  // the folder part (so the leading `a` is a directory, not part of the name);
  // `^` and `#` would break the wikilink that points into the folder.
  const name = mediaFolderName('a/b:c*d?e"f<g>h|i#j^k[l]m.md', "^x");
  assert.equal(name, "bcdefghijklm-x");
  assert.ok(!/[\\/:*?"<>|#^[\]]/.test(name), name);
});

test("a note with nothing usable left in its name still gets a folder", () => {
  assert.equal(mediaFolderName("测试/***.md", "^a1"), "未命名笔记-a1");
  assert.equal(mediaFolderName("", ""), "未命名笔记");
});

test("a long note name is truncated but stays recognisable", () => {
  const name = mediaFolderName(`${"很长的名字".repeat(20)}.md`, "^a1b2");
  assert.ok(name.length <= 40 + 1 + 24, name);
  assert.ok(name.endsWith("-a1b2"), name);
});

test("media files are named for the field they went into", () => {
  const at = new Date(2026, 2, 4, 15, 30, 12);
  assert.equal(mediaFileName("题干", "png", at), "题干 20260304-153012.png");
  assert.equal(mediaFileName("答案", "webm", at), "答案 20260304-153012.webm");
  // A label is user-facing text, so it must be able to be Chinese; but a slash in
  // it must not create a folder.
  assert.equal(mediaFileName("题干/材料", "png", at), "题干材料 20260304-153012.png");
  assert.equal(mediaFileName("", "png", at), "媒体 20260304-153012.png");
});

test("the path is under the plugin's own media root", () => {
  assert.equal(mediaPath("一、含义-a1b2", "题干 1.png"), `${MEDIA_ROOT}/一、含义-a1b2/题干 1.png`);
  // An empty folder still produces a usable path rather than a double slash.
  assert.equal(mediaPath("", "图.png"), `${MEDIA_ROOT}/图.png`);
});

test("the folder path used for the collision check has no trailing slash", () => {
  // `saveAttachment` lists the folder with `path.startsWith(folder + "/")`, so a
  // trailing slash here would make that prefix `${MEDIA_ROOT}//` and the "taken"
  // set would always come back empty -- a second insert in the same second would
  // then silently overwrite the first.
  for (const folder of ["一、含义-a1b2", "", "/周围有斜杠/"]) {
    const path = mediaPath(folder, "");
    assert.ok(!path.endsWith("/"), `trailing slash in ${path}`);
    assert.ok(path.startsWith(MEDIA_ROOT), path);
  }
  assert.equal(mediaPath("", ""), MEDIA_ROOT);
  assert.equal(mediaPath("/a/", ""), `${MEDIA_ROOT}/a`);
});

test("a second file in the same second is numbered, not overwritten", () => {
  const taken = new Set(["题干 1.png"]);
  assert.equal(uniqueName("题干 1.png", taken), "题干 1 2.png");
  taken.add("题干 1 2.png");
  assert.equal(uniqueName("题干 1.png", taken), "题干 1 3.png");
  assert.equal(uniqueName("别的.png", taken), "别的.png");
  // A name with no extension is still made unique.
  assert.equal(uniqueName("录音", new Set(["录音"])), "录音 2");
});

test("a medium nobody points at is reported, one that is used is not", () => {
  const files = [
    { path: "Flashcards/attachments/含义-a1/题干 1.png", name: "题干 1.png", size: 100 },
    { path: "Flashcards/attachments/含义-a1/答案 2.webm", name: "答案 2.webm", size: 200 },
    { path: "Flashcards/attachments/其他-b2/图 3.png", name: "图 3.png", size: 300 },
  ];
  const notes = [
    "# 一、含义",
    "![[Flashcards/attachments/含义-a1/题干 1.png]]",
    "这句话的录音：![[答案 2.webm]]",
  ].join("\n");
  const orphans = findOrphanMedia(files, notes);
  assert.deepEqual(
    orphans.map((file) => file.name),
    ["图 3.png"],
  );
});

test("both link forms count as a reference, so neither is reported as garbage", () => {
  const files = [{ path: "Flashcards/attachments/a/图.png", name: "图.png", size: 1 }];
  assert.equal(findOrphanMedia(files, "![](Flashcards/attachments/a/图.png)").length, 0);
  assert.equal(findOrphanMedia(files, "![[图.png]]").length, 0);
  // Windows separators in the note must not hide a reference either.
  assert.equal(findOrphanMedia(files, "![](Flashcards\\attachments\\a\\图.png)").length, 0);
  // Nothing pointing at it: reported.
  assert.equal(findOrphanMedia(files, "这里什么都没引用").length, 1);
});

test("a file with no references at all is reported, and nothing else is", () => {
  const files = [{ path: "Flashcards/attachments/a/孤.png", name: "孤.png", size: 9 }];
  assert.equal(findOrphanMedia(files, "").length, 1);
  assert.equal(findOrphanMedia([], "任何文字").length, 0);
});

test("code is not a reference, which is what keeps the exported index out of the scan", () => {
  // The exported index is a fenced JSON block full of embed paths. Counting it
  // would make every file look used and the cleanup would always report nothing.
  const note = [
    "# 一、含义",
    "正文引用了 ![[Flashcards/attachments/含义-a1/题干 1.png]]",
    "",
    "```sfc-index",
    '{"cards":{"b:x#y":{"content":{"body":"![[Flashcards/attachments/别的-b2/图 3.png]]"}}}}',
    "```",
    "",
    "行内的 `![](Flashcards/attachments/更多-c3/图 4.png)` 是示例，不算引用。",
  ].join("\n");
  const text = referencedText(note);
  assert.ok(text.includes("题干 1.png"), "a real embed must survive");
  assert.ok(!text.includes("图 3.png"), "a fenced block must be dropped");
  assert.ok(!text.includes("图 4.png"), "an inline code span must be dropped");
  assert.ok(text.includes("一、含义"), "prose must be kept");
});

test("a fence only ends on a fence at least as long as itself", () => {
  const note = ["````md", "```", "![[内层.png]]", "```", "````", "![[外面.png]]"].join("\n");
  const text = referencedText(note);
  assert.ok(!text.includes("内层.png"), "inner content stays inside the block");
  assert.ok(text.includes("外面.png"), "text after the fence is kept");
});

test("an unterminated fence swallows the rest rather than leaking it", () => {
  // The honest reading of a half-written code block: everything after it is
  // inside it. Erring this way keeps a file rather than deleting one.
  const text = referencedText("```\n![[里面.png]]\n");
  assert.equal(text.trim(), "");
});

test("the destination combines the folder, the field label and the collision check", () => {
  const at = new Date(2026, 2, 4, 15, 30, 12);
  const target = { folder: "一、含义-L12-a1b2", label: "题干" };

  const first = mediaDestination(target, "png", new Set(), at);
  assert.equal(first.name, "题干 20260304-153012.png");
  assert.equal(first.path, `${MEDIA_ROOT}/一、含义-L12-a1b2/题干 20260304-153012.png`);

  // The same second, twice: the second one is numbered rather than overwriting.
  const second = mediaDestination(target, "png", new Set([first.name]), at);
  assert.equal(second.name, "题干 20260304-153012 2.png");
  assert.equal(second.path, `${MEDIA_ROOT}/一、含义-L12-a1b2/题干 20260304-153012 2.png`);

  // A different field in the same second does not need a number.
  assert.equal(mediaDestination({ ...target, label: "答案" }, "png", new Set([first.name]), at).name,
    "答案 20260304-153012.png");
});

test("a marker added by the first card does not send the second card's media elsewhere", () => {
  // The bug this pins: saving the first card appends `^sfc-a1b2` to the passage,
  // so selecting the same paragraph again quotes the marker too. For a passage
  // shorter than the 24-character hash window that changes the key -- two cards
  // from one paragraph, two folders, one duplicated picture.
  const before = passageKey("广义的信息：", 12);
  const after = passageKey("广义的信息：^sfc-a1b2", 12);
  assert.equal(after, before, "the marker must not change the folder key");

  // And the marker alone is not a passage.
  assert.equal(passageKey("^sfc-a1b2", 7), "L8");
  assert.equal(passageKey("", 7), "L8");
  assert.equal(passageKey("   ", 7), "L8");
});

test("the passage key is stable across re-selection and differs across passages", () => {
  const long = "信息是事物表现的一种普遍形式，从本质上说，信息是事物自身的属性。";
  assert.equal(passageKey(long, 12), passageKey(long, 12));
  // Whitespace and newlines inside the quote are normalised, so a selection that
  // happens to include a trailing newline is the same passage.
  assert.equal(passageKey(`${long}\n`, 12), passageKey(long, 12));
  assert.equal(passageKey("信息是事物表现的另一个段落。", 12), passageKey("信息是事物表现的另一个段落。", 12));
  assert.notEqual(passageKey("第一段", 3), passageKey("第二段", 3));
  // Same text, different place in the note: a different passage.
  assert.notEqual(passageKey("第一段", 3), passageKey("第一段", 9));
});

test("references are extracted once, so a shared name is not mistaken for a link", () => {
  const names = mediaNamesIn([
    "![[Flashcards/attachments/a/图.png]]",
    "![说明](Flashcards/attachments/a/别的图.png)",
    "![[录音.webm|300]]",
    "[[笔记.md#^a1b2]]",
    "见 https://example.com/图.png 这个链接",
  ].join("\n"));
  assert.ok(names.has("Flashcards/attachments/a/图.png"));
  assert.ok(names.has("Flashcards/attachments/a/别的图.png"));
  assert.ok(names.has("录音.webm"), "an alias must not hide the target");
  assert.ok(names.has("笔记.md"), "a block reference must not hide the target");
  // A URL is not a vault link, and treating it as one would keep a file alive
  // forever because someone pasted a web address containing its name.
  assert.ok(!names.has("https://example.com/图.png"));
  assert.ok(!names.has("图.png"));
});

test("a percent-encoded target counts as a reference", () => {
  // Obsidian decodes the target when following the link, so the file's real name
  // is the decoded one -- comparing raw would call a used file an orphan.
  const names = mediaNamesIn("![[a/%E5%9B%BE%20%E4%B8%80.png]]");
  assert.ok(names.has("a/图 一.png"), [...names].join(","));
});

test("a name is not a reference just because the words appear in prose", () => {
  // Under the old substring rule this kept the file alive: the sentence contains
  // the file name. A link has to *name* it.
  const files = [{ path: "Flashcards/attachments/a/图.png", name: "图.png", size: 1 }];
  assert.equal(findOrphanMedia(files, "我把图.png 这个文件删掉了，正文里只是提到它。").length, 1);
  assert.equal(findOrphanMedia(files, "![[图.png]]").length, 0);
  assert.equal(findOrphanMedia(files, "![](Flashcards/attachments/a/图.png)").length, 0);
});

// -- one whole lifecycle, so the entry points are tested together -------------

test("insert, use, delete the card: the medium is listed as an orphan", () => {
  const at = new Date(2026, 2, 4, 15, 30, 12);
  const target = { folder: "一、含义-L13-0ef87bbf", label: "题干" };

  // 1. Insert: the file is named and filed, and the embed goes into the card.
  const saved = mediaDestination(target, "png", new Set(), at);
  const embed = embedMarkdown(saved.path);
  assert.equal(embed, `![[${saved.path}]]`);

  // 2. Still in the card: not an orphan. The card's text is what the scan reads.
  const cardText = referencedText(`这句话的图示：\n\n${embed}\n`);
  const files = [{ path: saved.path, name: saved.name, size: 4096 }];
  assert.equal(findOrphanMedia(files, cardText).length, 0);

  // 3. The note keeps its own copy of the embed, so deleting the card alone must
  //    NOT orphan the file -- the note still points at it.
  const noteWithEmbed = referencedText(`正文\n\n${embed}\n`);
  assert.equal(findOrphanMedia(files, noteWithEmbed).length, 0);

  // 4. Delete the card *and* the note's embed: now it is an orphan, which is
  //    exactly the case the cleanup entry exists for.
  const orphanReport = findOrphanMedia(files, referencedText("正文，已经不再引用任何图片。\n"));
  assert.deepEqual(orphanReport.map((file) => file.path), [saved.path]);
  assert.equal(orphanReport[0].size, 4096, "the report carries the size it will free");
});

test("the scan stays linear: a thousand notes and a thousand files, once", () => {
  // The old implementation asked `haystack.includes(name)` per file, each call
  // rescanning the whole haystack -- a million full scans at this size. This test
  // is a shape check, not a benchmark: it fails if the work per file ever becomes
  // proportional to the corpus again, because then this loop takes minutes.
  const notes = [];
  for (let i = 0; i < 1000; i += 1) {
    notes.push(`# 笔记 ${i}\n\n![[Flashcards/attachments/目录${i}/题干 ${i}.png]]\n`);
  }
  const corpus = referencedText(notes.join("\n"));
  const files = [];
  for (let i = 0; i < 1000; i += 1) {
    files.push({ path: `Flashcards/attachments/目录${i}/题干 ${i}.png`, name: `题干 ${i}.png`, size: 1 });
  }
  const started = Date.now();
  const orphans = findOrphanMedia(files, corpus);
  const elapsed = Date.now() - started;
  assert.equal(orphans.length, 0, "every file is referenced");
  assert.ok(elapsed < 2000, `scan took ${elapsed}ms`);
});