/**
 * The pairing sheet shown on the desktop.
 *
 * The 6-digit code is the only thing a phone needs to type, so it is the
 * largest element on the screen and it is refreshed on open rather than only
 * when the server starts. The address list is read from the live network
 * interfaces instead of being guessed, because "192.168.1.x" on the poster is
 * wrong on every other router.
 */

import { App, Modal, Notice, Setting } from "obsidian";
import { readAutoStart, writeAutoStart, type LanStorage, type LanWebServer } from "./lanServer";

function copyText(text: string): Promise<boolean> {
  const clipboard = navigator.clipboard;
  if (clipboard?.writeText) {
    return clipboard.writeText(text).then(() => true, () => false);
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return Promise.resolve(ok);
}

function timeLeft(expiresAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((expiresAt - now) / 1000));
  const minutes = Math.floor(seconds / 60);
  return String(minutes).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0");
}

export class LanPairModal extends Modal {
  private timer: number | null = null;
  private codeEl: HTMLElement | null = null;
  private noteEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly server: LanWebServer,
    private readonly storage: LanStorage,
    private readonly onChange?: () => void,
  ) {
    super(app);
  }

  override onOpen(): void {
    this.modalEl.addClass("sfc-lan-modal");
    this.render();
    this.timer = window.setInterval(() => this.tick(), 1000);
  }

  override onClose(): void {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.contentEl.empty();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "手机 / 平板复习" });
    contentEl.createEl("p", {
      text: "让手机和电脑连同一个 Wi-Fi，在手机浏览器打开下面的地址，输入配对码。配对一次后手机会记住登录状态。",
      cls: "setting-item-description",
    });

    const status = this.server.status();
    if (!status.running) {
      contentEl.createEl("p", { text: "局域网服务当前没有运行。", cls: "mod-warning" });
    } else {
      const list = contentEl.createEl("div", { cls: "sfc-lan-addresses" });
      const urls = status.addresses.length ? status.addresses : ["http://localhost:" + status.port];
      for (const url of urls) {
        const row = list.createEl("div", { cls: "sfc-lan-address" });
        row.createEl("code", { text: url });
        const copy = row.createEl("button", { text: "复制" });
        copy.addEventListener("click", () => {
          void copyText(url).then((ok) => new Notice(ok ? "已复制地址" : "复制失败，请手动输入"));
        });
      }
      contentEl.createEl("p", {
        text: "手机扫不了码也没关系，直接在浏览器地址栏输入上面的地址。",
        cls: "setting-item-description",
      });

      // The HTTP addresses above always work. The HTTPS pair is the opt-in
      // that unlocks the service worker, so it is presented as a second step
      // with its own reason rather than as an alternative first address --
      // picking it without installing the CA just shows a certificate warning.
      if (status.httpsAddresses.length) {
        contentEl.createEl("h3", { text: "关掉电脑也能打开（可选）" });
        contentEl.createEl("p", {
          text: "先在这台手机上安装下面的证书，再用 HTTPS 地址打开一次。之后页面会被手机缓存，电脑关着也能看和复习。",
          cls: "setting-item-description",
        });
        const secure = contentEl.createEl("div", { cls: "sfc-lan-addresses" });
        for (const url of status.httpsAddresses) {
          const row = secure.createEl("div", { cls: "sfc-lan-address" });
          row.createEl("code", { text: url });
          const copy = row.createEl("button", { text: "复制" });
          copy.addEventListener("click", () => {
            void copyText(url).then((ok) => new Notice(ok ? "已复制地址" : "复制失败，请手动输入"));
          });
        }
        const caRow = secure.createEl("div", { cls: "sfc-lan-address" });
        const caLink = caRow.createEl("a", { text: "安装证书（ca.pem）", href: status.caUrl });
        caLink.setAttr("download", "sfc-flashcards-ca.crt");
        const copyCa = caRow.createEl("button", { text: "复制证书地址" });
        copyCa.addEventListener("click", () => {
          void copyText(status.caUrl).then((ok) => new Notice(ok ? "已复制证书地址" : "复制失败"));
        });
        contentEl.createEl("p", {
          text: "鸿蒙：设置 → 安全 → 加密和凭据 → 安装证书 → CA 证书。安卓：设置 → 安全 → 加密与凭据 → 安装证书。装完再打开 HTTPS 地址，第一次浏览器会问是否信任，选继续。",
          cls: "setting-item-description",
        });
      }
    }

    const codeBox = contentEl.createEl("div", { cls: "sfc-lan-code-box" });
    codeBox.createEl("div", { text: "配对码", cls: "sfc-lan-code-label" });
    this.codeEl = codeBox.createEl("div", { text: status.code.code, cls: "sfc-lan-code" });
    this.noteEl = codeBox.createEl("div", { text: "", cls: "sfc-lan-code-note" });
    this.tick();

    const buttons = contentEl.createEl("div", { cls: "sfc-lan-buttons" });
    const copyCode = buttons.createEl("button", { text: "复制配对码", cls: "mod-cta" });
    copyCode.addEventListener("click", () => {
      void copyText(this.server.ensureCode().code).then((ok) => new Notice(ok ? "已复制配对码" : "复制失败"));
    });
    const refresh = buttons.createEl("button", { text: "换一个配对码" });
    refresh.addEventListener("click", () => {
      this.server.reset();
      new Notice("已换新配对码；已经配对的设备需要重新配对。");
      this.render();
      this.onChange?.();
    });

    new Setting(contentEl)
      .setName("打开 Obsidian 时自动启动")
      .setDesc("关掉后，只有运行命令“打开手机复习页面”才会启动局域网服务。")
      .addToggle((toggle) =>
        toggle.setValue(readAutoStart(this.storage)).onChange((value) => {
          writeAutoStart(this.storage, value);
          this.onChange?.();
        }),
      );

    contentEl.createEl("p", {
      text: "服务只监听本机，同一 Wi-Fi 下才能连上。HTTP 那组是明文；HTTPS 那组用的是本插件自己生成的证书，只该装在你自己的设备上。公共 Wi-Fi 不要长期开着。",
      cls: "setting-item-description",
    });
    this.contentEl.addClass("sfc-lan-modal-content");
  }

  private tick(): void {
    const status = this.server.status();
    if (this.codeEl) this.codeEl.setText(status.code.code);
    if (this.noteEl) {
      const base = "有效期还剩 " + timeLeft(status.expiresAt, Date.now());
      this.noteEl.setText(status.locked ? "尝试次数过多，已暂时锁定，请稍后再试。" : base);
    }
  }
}
