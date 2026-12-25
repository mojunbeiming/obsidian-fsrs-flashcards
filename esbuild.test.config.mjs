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
    "src/cardQuery.ts",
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
    // v0.6: the game layer's two pure halves -- the quest map and the profile file.
    "src/gameStore.ts",
    "src/achievementStore.ts",
    "src/domainStore.ts",
    // v0.6: the ACP update reducer is pure; the process/framing half stays out
    // because it imports the Obsidian platform module.
    "src/dsh/acpEvents.ts",
    // v0.8: local chat records for the conversation sidebar. Pure, so a
    // reload/trim/corrupt test is real rather than a mock.
    "src/dshChats.ts",
    // v0.8: local voice encoding and task planning are pure.
    "src/wav.ts",
    "src/taskPlan.ts",
    "src/taskDrafts.ts",
    "src/memoryStore.ts",
    "src/memoryRecall.ts",
    "src/memoryRedact.ts",
    "src/memoryPrompt.ts",
    // v0.6: agent output and plans are private snapshots, tested with memoryFs.
    "src/aiDrafts.ts",
    "src/planStore.ts",
    // v0.7: the agent contract, context and installable skill. Pure on purpose:
    // the Obsidian reader and the installer are separate modules.
    "src/agentGuide.ts",
    "src/agentContext.ts",
    // v0.9: the local ACP permission policy is pure and must be testable.
    "src/permissionPolicy.ts",
    "src/agentApi.ts",
    "src/agentSkill.ts",
    // v0.13: the five-part explanation is parsed here so the answer face can
    // lay out blocks instead of one collapsed paragraph.
    "src/explanation.ts",
    // v0.14: the LAN review page. The socket lives in web/lanServer.ts and is
    // deliberately absent here; these four are what node --test can drive
    // without opening a port or importing obsidian.
    "src/answerFace.ts",
    "src/web/protocol.ts",
    "src/web/httpServer.ts",
    "src/web/webApp.ts",
    // The self-contained LAN client payload: the same decoder that main.ts uses.
    "src/web/clientBundle.ts",
    // v0.15: the offline pack and the sync contract. Both are pure, which is
    // what lets the tests fix a clock and a replay window without a browser.
    "src/web/pack.ts",
    "src/web/sync.ts",
    // v0.16: the ring log and the daily recap. Both pure, and both are the
    // parts of the new surface where the arithmetic can silently go wrong.
    "src/web/log.ts",
    "src/web/recap.ts",
    // v0.18: the one-file offline page. Pure by design -- it takes the CSS, the
    // bundle and the payload as strings, so escaping and budgets are testable.
    "src/web/offline.ts",
    // v0.18: the pomodoro's arithmetic and the timer's answers for the phone.
    // The component that draws it imports the DOM and stays out of this list.
    "src/web/client/ui/pomodoroState.ts",
    // v0.18: the standalone backend the single file boots. It imports only the
    // API's error types, so node can drive it with a localStorage shim and
    // check that grading and the event log agree with the online endpoints.
    "src/web/client/offline/standalone.ts",
    // v0.20: the card library's filter rules and the route-depth table. Both
    // are the parts of "tap the chip again" and "which way does this page
    // slide" that can be wrong without looking wrong, so node --test holds
    // them still. The DOM half of each lives in its own module.
    "src/web/client/lib/cardsQuery.ts",
    "src/web/client/lib/navMotion.ts",
    // v0.21: how a collection is drawn (rows / wall / dense rows) and where the
    // choice is remembered. Pure so the fallbacks -- unknown value, storage
    // that refuses to write -- are asserted rather than hoped for.
    "src/web/client/lib/viewMode.ts",
    // v0.23: the review focus preference, visibility clock and the one shared
    // pomodoro session. All three are pure; their DOM halves stay out.
    "src/web/client/lib/focusMode.ts",
    "src/web/client/lib/activeClock.ts",
    "src/web/client/lib/pomodoroSession.ts",
  ],
  bundle: true,
  outdir: ".build",
  format: "esm",
  target: "es2021",
  platform: "neutral",
  logLevel: "info",
});

// v0.21: the self-signed certificate is Node-only by nature (it is the TLS half
// of the listener), so it cannot join the neutral build above: `node:crypto`
// is a builtin that a browser-targeted bundle must not resolve. It still has no
// Obsidian import and no port, so it is built separately for node and tested
// with a fake store instead of a disk.
await esbuild.build({
  entryPoints: ["src/web/tls.ts"],
  bundle: true,
  outdir: ".build",
  format: "esm",
  target: "es2021",
  platform: "node",
  packages: "external",
  logLevel: "info",
});
