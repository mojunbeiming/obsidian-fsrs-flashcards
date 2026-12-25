/**
 * Pairing: the only screen that works before this browser is trusted.
 *
 * The code is six digits shown on the desktop. It is deliberately short -- it
 * is read off one screen and typed on another -- which is why the server rate
 * limits attempts and locks out after twenty. Nothing here is stored by the
 * page: the session cookie is HttpOnly and set by the server's response.
 */

import { api, ApiError, OfflineError } from "../api";
import { go, session } from "../store";
import { el } from "../ui/dom";
import { icon } from "../ui/icons";

export function pairPage(context: { rerender: () => void }): HTMLElement {
  const host = el("div", "page page-pair");
  const card = el("div", "pair-card");

  const brand = el("div", "pair-brand");
  brand.appendChild(icon("cards", 30));
  brand.appendChild(el("span", "pair-brand-name", session.serverName || "闪卡"));
  card.appendChild(brand);

  card.appendChild(el("h1", "pair-title", "配对这台设备"));
  card.appendChild(el("p", "pair-sub", "在电脑上打开「打开手机复习页面」，把 6 位配对码填在这里。同一 Wi-Fi 下只需配对一次。"));

  const form = el("form", "pair-form");
  const input = el("input", "input pair-input");
  input.type = "text";
  input.inputMode = "numeric";
  input.autocomplete = "one-time-code";
  input.maxLength = 6;
  input.placeholder = "000000";
  input.setAttribute("aria-label", "6 位配对码");
  form.appendChild(input);

  const note = el("p", "pair-note", " ");
  form.appendChild(note);

  const submit = el("button", "btn btn-primary btn-wide", "配对");
  submit.type = "submit";
  form.appendChild(submit);
  card.appendChild(form);

  const help = el("div", "pair-help");
  help.appendChild(el("p", "muted small", "配对码 10 分钟内有效，用一次就换新的。找不到地址时，在电脑上执行命令「打开手机复习页面」即可看到。"));
  card.appendChild(help);

  host.appendChild(card);

  let busy = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = input.value.replace(/\s+/g, "");
    if (busy) return;
    if (!/^\d{6}$/.test(code)) {
      note.textContent = "配对码是 6 位数字。";
      note.className = "pair-note is-warn";
      input.focus();
      return;
    }
    busy = true;
    submit.disabled = true;
    note.textContent = "配对中…";
    note.className = "pair-note";
    void (async () => {
      try {
        await api.pair(code);
        await api.probe();
        go("home");
        context.rerender();
      } catch (caught) {
        if (caught instanceof OfflineError) {
          note.textContent = "连不上电脑，确认手机和电脑在同一个 Wi-Fi。";
        } else if (caught instanceof ApiError) {
          note.textContent = caught.message;
        } else {
          note.textContent = "配对失败，请重试。";
        }
        note.className = "pair-note is-warn";
        submit.disabled = false;
        busy = false;
      }
    })();
  });

  window.setTimeout(() => input.focus(), 80);
  return host;
}
