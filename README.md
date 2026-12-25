# FSRS Flashcards

**English** · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md)

[![Latest release](https://img.shields.io/github/v/release/mojunbeiming/obsidian-fsrs-flashcards?label=release)](https://github.com/mojunbeiming/obsidian-fsrs-flashcards/releases/latest) [![Obsidian](https://img.shields.io/badge/Obsidian-%E2%89%A51.7.2-7c3aed)](https://obsidian.md) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Turn notes you already write into active-recall cards, then review them at the right moment with **FSRS-5**. FSRS Flashcards brings card creation, spaced repetition, wrong-answer review, analytics, and optional local AI assistance into one Obsidian vault.

![FSRS Flashcards card centre showing today's reviews, a 14-day activity heatmap, and recent study activity](docs/assets/fsrs-home.png)

> The screenshots show the real plugin with synthetic demo cards. The interface is currently Simplified Chinese.

## Highlights

- **Cards from your notes, not a separate silo.** Start from a selected passage, or write a card in the studio. Linked cards keep a reference to their source block, so you can find the original note while reviewing; live prompts can follow your edits, and the plugin can detect moved or missing sources.
- **Seven question types.** Recall, single- or multiple-choice, fill-in-the-blank, true/false, short answer, essay or worked solution, and custom cards. Use what fits the material instead of forcing every note into one template.
- **Automatic feedback where it helps.** Choice, fill-in-the-blank, true/false, and short-answer cards can be graded in the review flow; short-answer tolerance is configurable. Recall, essay, and other subjective cards stay self-assessed.
- **FSRS-5 scheduling with transparent choices.** Reveal the answer, see the next interval offered by each grade, then choose **重来 / 困难 / 良好 / 简单** (Again / Hard / Good / Easy). Keyboard shortcuts, undo, pause, and “bury until today is over” keep a session flowing.
- **More than a due queue.** Saved card lists, a searchable card library, wrong-answer review and sprint practice, daily activity streaks, a study heatmap, charts, and mastery diagnostics help you find and close gaps.
- **Rich, familiar card faces.** Markdown, links, embedded images, and audio are rendered inside Obsidian. The same vault can hold text explanations, diagrams, or language practice with audio.
- **Optional growth layer.** Enable Cognitive Domain mode in settings for a knowledge map, progress tiers, achievements, and guided review quests. It is off by default.
- **Take review with you.** Core features work on Obsidian desktop and mobile. An optional local DSH Agent adds conversational card drafting on desktop, and a built-in LAN page lets a phone or tablet on the same Wi-Fi join your reviews.

## A closer look

**Recall, then rate.** After revealing an answer, the four FSRS buttons preview the interval each choice would schedule.

![A recall card with its answer, explanation and four FSRS rating buttons](docs/assets/fsrs-review-answer.png)

**Multiple choice with immediate feedback.** Pick all that apply, submit, and see the correct set and explanation before grading your memory of the card.

![A multiple-choice flashcard with three options selected](docs/assets/fsrs-choice.png)

## Installation

### Community plugins

1. Open **Settings → Community plugins → Browse** in Obsidian.
2. Search for **FSRS Flashcards**, then choose **Install** and **Enable**.
3. To update an existing installation, use **Check for updates** on the plugin detail page (or update all community plugins), then reload it if Obsidian asks.

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/mojunbeiming/obsidian-fsrs-flashcards/releases/latest).
2. Create `<vault>/.obsidian/plugins/sfc-flashcards/` and copy all three files into it.
3. Reload Obsidian, then enable **FSRS Flashcards** under **Settings → Community plugins**.

The plugin ID is `sfc-flashcards`. Obsidian 1.7.2 or newer is required.

## Getting started

1. Open a note you want to study and select a passage. Right-click and choose **从选中内容制作卡片**, or run it from the command palette. The studio can also be opened from the card centre's **制卡** tab.
2. Choose a question type, write or refine the prompt and answer, assign a deck, and save. A linked card adds an `^sfc-xxxx` marker to tie the card to that block without overwriting the selected text.
3. Open the card centre with the ribbon book icon or the command **打开卡片中心**. The **主页** dashboard shows what is due and lets you continue or start today's review.
4. Reveal the answer, respond as prompted for that question type, then give the card an FSRS grade: **重来** (Again), **困难** (Hard), **良好** (Good), or **简单** (Easy). The schedule and dashboard update as you go.

Useful commands include **从选中内容制作卡片（制卡页）**, **打开卡列表**, **新建卡列表**, **复习今日列表**, **复习一个卡列表**, **重新扫描全库卡片**, **撤销上一次作答**, and **显示诊断信息**. Commands are searchable from the palette; command names are currently in Simplified Chinese.

## Optional features

### Local DSH Agent — desktop, off by default

The **DSH Agent** tab is an optional bridge from your vault to a locally installed DeepSeek Harness (DSH) CLI over the Agent Client Protocol (ACP). No API key for the agent needs to be stored in the flashcard plugin.

- **Explicit opt-in.** Enable DSH Agent in the flashcard settings and grant consent before Obsidian may launch the local agent process. Point the settings at your DSH executable/profile if it is not found automatically.
- **Conversation with a vault-aware skill.** The plugin supplies a DSH skill and its `window.sfcFlashcards` API, so the agent can inspect the context you provide and stage card drafts based on your notes. It can also help think through study plans.
- **Drafts stay drafts.** Agent-generated cards appear in the **AI 草稿收件箱** (AI Draft Inbox). Review, edit, or discard them; only cards you explicitly save join the deck.
- **Your DSH configuration, your model.** Model choice, credentials, tool permissions, and provider traffic belong to the separate DSH installation. Using the agent can send note text to whichever model provider you configured there.

This local DSH workflow supersedes the older AI Host companion integration for flashcard drafting. The agent and LAN host are desktop-only; the core flashcard features do not depend on them.

### Phone and tablet review over Wi-Fi — desktop host

The desktop plugin embeds the mobile web app in `main.js` and starts its LAN review server when Obsidian opens, so a phone on the same network can connect without installing anything from an app store. You can turn off **打开 Obsidian 时自动启动** in the pairing window if you do not want that.

1. Run **打开手机复习页面** from the command palette on the desktop.
2. On the phone or tablet, open the shown LAN address and enter the pairing code. Pairing lets that browser access the review API; no Obsidian mobile installation is needed.
3. Review with the same cards and FSRS history as the desktop. An optional HTTPS address uses a certificate generated by the plugin on your computer; installing that certificate and revisiting the HTTPS address lets the page be cached for offline review.

**Network note.** The LAN service binds to the local network while it is running. The plain HTTP address is unencrypted, and the optional HTTPS certificate is self-signed, so only trust and install it on your own devices. Do not use the service on public or untrusted Wi-Fi. Choose **重置局域网配对** to invalidate existing paired browsers.

## Privacy, data, and network access

- **No telemetry, ads, or third-party analytics.** The core study workflow and bundled phone assets work without an internet connection. The plugin does not fetch its interface from a CDN.
- **Your vault holds the data.** Cards, schedules, review history, and plugin settings live in the vault's configuration folder under `.obsidian/plugins/sfc-flashcards/`; source passages remain in your Markdown notes. When you create a linked card, the plugin adds a block marker to that note on your behalf. On desktop it uses local Node APIs for atomic state writes and for the LAN service.
- **Permissions follow your actions.** The vault and attachments are read to display and review cards. Clipboard, speech, and other system capabilities are used only when you choose the matching action or enable the corresponding option.
- **Two network-capable features to know about.** The LAN review server is on by default on desktop and listens on your local network, protected by pairing for vault data; plain HTTP traffic is not encrypted. The DSH Agent is off by default and, when enabled, starts a local process that may contact the model provider configured in DSH. Nothing is sent to the plugin author.

## Development

The public repository contains the TypeScript sources, shared SDK, build scripts, and verification checks.

```bash
npm ci
npm run typecheck
npm run build
npm run verify
```

`build` produces the release bundle `main.js`; `verify` checks the generated artifact. Releases are published from version tags, and the tag must match `manifest.json`.

## License

MIT © 2026 Helfas. See [LICENSE](LICENSE). Third-party acknowledgements, including the FSRS reference projects, are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
