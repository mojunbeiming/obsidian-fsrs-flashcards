// Compiles the Obsidian-free parts to plain ESM so `node --test` can import
// them directly. Only modules with no `obsidian` import may be listed here:
// stubbing the Obsidian API would only test the stub.
import fs from "node:fs";
import esbuild from "esbuild";

// `build()` has no `clean` option (only the context API does), and a missing
// clean is how a deleted source file's `.build/deck.js` survived for months.
fs.rmSync(".build", { recursive: true, force: true });

await esbuild.build({
  entryPoints: [
    "src/cards.ts",
    "src/store.ts",
    "src/settings.ts",
    "src/vault.ts",
    "src/scanQueue.ts",
    "src/foreign.ts",
    // v0.2: grading is the first of the new pure modules. Anything listed here
    // must stay free of `obsidian`, because the whole point of the list is that
    // `node --test` can import the real module rather than a stub.
    "src/question.ts",
    "src/wrong.ts",
    "src/marker.ts",
    "src/studio.ts",
    "src/embed.ts",
    "src/media.ts",
    // v0.2.x: the refresh-safety predicate, so a scan cannot erase an answer.
    "src/reviewState.ts",
    // v0.2.5: cloze template maths, also pure.
    "src/clozeDraft.ts",
    // v0.2.5: right-click menu structure and surface detection.
    "src/contextMenus.ts",
    "src/cardLists.ts",
    "src/queueEdits.ts",
    "src/session.ts",
    "src/overview.ts",
    "src/deckTree.ts",
    "src/statusBar.ts",
    // v0.3: AI card making. Pure on purpose -- the transport that opens a socket
    // lives in `src/aiProvider.ts`, which is deliberately absent from this list
    // because `node --test` must be able to import everything here.
    "src/aiCards.ts",

    // v0.5: recognition, the three material sources, and one-field generation.
    // All pure; the prompts and the write-back are the parts worth asserting.
    "src/aiMaterial.ts",
    "src/aiFields.ts",
    // v0.5: where the plugin's data actually lives, and the one-time rescue from
    // the old CWD-relative location. Pure, so the decision is testable with a
    // fake FsShim rather than by moving real files.
    "src/pluginDir.ts",
  ],
  bundle: true,
  outdir: ".build",
  format: "esm",
  target: "es2021",
  platform: "neutral",
  logLevel: "info",
});