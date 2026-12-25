/**
 * Domain editor.
 *
 * Everything the map needs is editable here: the domain name, its regions
 * (name, motto, exam weight) and its nodes (name, region, deck prefixes).
 * Validation is the same function the store uses, so a domain that cannot be
 * saved cannot be saved from the editor either.
 */
import { Modal, Setting } from "obsidian";
import { confirmAction } from "../sdk/src/uiDialogs";
import { normalizeDomain, validateDomain, type DomainSpec } from "../sdk/src/domains";
import type SfcFlashcards from "./main";

export class DomainEditorModal extends Modal {
  private draft: DomainSpec | null = null;
  private problems: string[] = [];

  constructor(private readonly plugin: SfcFlashcards) {
    super(plugin.app);
  }

  onOpen(): void {
    this.titleEl.setText("认知域设置");
    this.draft = this.plugin.game.domain() ? (JSON.parse(JSON.stringify(this.plugin.game.domain())) as DomainSpec) : null;
    this.render();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("sfc-domain-editor");
    const store = this.plugin.game.domains;

    const top = root.createDiv({ cls: "sfc-domain-editor-top" });
    if (store.list().length) {
      const picker = top.createEl("select", { cls: "dropdown" });
      for (const domain of store.list()) {
        const option = picker.createEl("option", { text: domain.name + "（" + domain.nodes.length + " 节点）", value: domain.id });
        if (this.draft?.id === domain.id) option.selected = true;
      }
      picker.onchange = () => {
        this.draft = JSON.parse(JSON.stringify(store.list().find((domain) => domain.id === picker.value) ?? store.list()[0]));
        this.problems = [];
        this.render();
      };
    }
    const addButton = top.createEl("button", { cls: "sfc-btn sfc-small", text: "新建域" });
    addButton.onclick = () => {
      const name = "新域 " + (store.list().length + 1);
      const created = store.add(name);
      this.draft = JSON.parse(JSON.stringify(created));
      this.problems = [];
      this.render();
      this.plugin.refreshGameSurfaces();
    };
    if (this.draft) {
      const removeButton = top.createEl("button", { cls: "sfc-btn sfc-small", text: "删除此域" });
      removeButton.onclick = () => {
        const draft = this.draft;
        if (!draft) return;
        void (async () => {
          const proceed = await confirmAction(this.app, {
            title: `删除域「${draft.name}」？`,
            message: "复习记录不受影响。",
            cta: "删除",
            warning: true,
          });
          if (!proceed) return;
          store.remove(draft.id);
          this.draft = store.active() ? (JSON.parse(JSON.stringify(store.active())) as DomainSpec) : null;
          this.render();
          this.plugin.refreshGameSurfaces();
        })();
      };
    }

    if (!this.draft) {
      root.createDiv({ cls: "sfc-muted", text: "还没有域。先新建一个，或把卡片建好后再来。" });
      return;
    }
    const draft = this.draft;

    new Setting(root)
      .setName("域名称")
      .setDesc("显示在页头和域切换列表里。")
      .addText((text) => text.setValue(draft.name).onChange((value) => { draft.name = value; }));

    draft.regions.forEach((region, index) => {
      const box = root.createDiv({ cls: "sfc-domain-editor-block" });
      const head = box.createDiv({ cls: "sfc-domain-editor-head" });
      head.createSpan({ cls: "sfc-domain-editor-title", text: "区域 " + (index + 1) });
      const remove = head.createEl("button", { cls: "sfc-btn sfc-small", text: "删除" });
      remove.onclick = () => {
        if (draft.regions.length <= 1) {
          this.problems = ["至少保留一个区域"];
          this.render();
          return;
        }
        const moved = draft.nodes.filter((node) => node.region === region.id);
        if (moved.length) {
          this.problems = ["区域「" + region.name + "」下还有 " + moved.length + " 个节点，先移动或删除节点"];
          this.render();
          return;
        }
        draft.regions = draft.regions.filter((entry) => entry.id !== region.id);
        delete draft.weights[region.id];
        this.problems = [];
        this.render();
      };
      new Setting(box).setName("名称").addText((text) => text.setValue(region.name).onChange((value) => { region.name = value; }));
      new Setting(box).setName("一句话").addText((text) => text.setValue(region.motto).onChange((value) => { region.motto = value; }));
      new Setting(box)
        .setName("分值权重")
        .setDesc("留空表示等权；只在考场预估里使用。")
        .addText((text) =>
          text.setValue(draft.weights[region.id] ? String(draft.weights[region.id]) : "").onChange((value) => {
            const weight = Number(value);
            if (Number.isFinite(weight) && weight > 0) draft.weights[region.id] = weight;
            else delete draft.weights[region.id];
          }),
        );
    });

    const addRegion = root.createEl("button", { cls: "sfc-btn sfc-small", text: "添加区域" });
    addRegion.onclick = () => {
      const id = uniqueRegionId(draft);
      draft.regions.push({ id, name: "新区域", motto: "" });
      this.problems = [];
      this.render();
    };

    root.createDiv({ cls: "sfc-domain-editor-title", text: "节点（每个节点 = 一组牌组前缀）" });
    const deckList = this.plugin.game.deckNames();
    draft.nodes.forEach((node) => {
      const box = root.createDiv({ cls: "sfc-domain-editor-block" });
      const head = box.createDiv({ cls: "sfc-domain-editor-head" });
      head.createSpan({ cls: "sfc-domain-editor-title", text: node.name || "未命名节点" });
      const remove = head.createEl("button", { cls: "sfc-btn sfc-small", text: "删除" });
      remove.onclick = () => {
        draft.nodes = draft.nodes.filter((entry) => entry.id !== node.id);
        this.render();
      };
      new Setting(box).setName("名称").addText((text) => text.setValue(node.name).onChange((value) => { node.name = value; }));
      new Setting(box)
        .setName("所属区域")
        .addDropdown((dropdown) => {
          for (const region of draft.regions) dropdown.addOption(region.id, region.name);
          dropdown.setValue(node.region).onChange((value) => { node.region = value; });
        });
      const prefixSetting = new Setting(box)
        .setName("牌组前缀")
        .setDesc("逗号分隔。可以填完整牌组，也可以只填上级前缀；最长匹配优先。");
      prefixSetting.addTextArea((text) =>
        text.setValue(node.deckPrefixes.join(", ")).onChange((value) => {
          node.deckPrefixes = value.split(/[,，\n]/).map((part) => part.trim()).filter(Boolean);
        }),
      );
      if (deckList.length) {
        const chips = box.createDiv({ cls: "sfc-domain-editor-decks" });
        chips.createSpan({ cls: "sfc-muted sfc-small", text: "现有牌组：" });
        for (const deck of deckList) {
          if (node.deckPrefixes.includes(deck)) continue;
          const chip = chips.createEl("button", { cls: "sfc-tag", text: deck });
          chip.onclick = () => {
            node.deckPrefixes.push(deck);
            this.render();
          };
        }
      }
    });

    const addNode = root.createEl("button", { cls: "sfc-btn sfc-small", text: "添加节点" });
    addNode.onclick = () => {
      if (!draft.regions.length) {
        this.problems = ["先添加一个区域"];
        this.render();
        return;
      }
      draft.nodes.push({
        id: uniqueNodeId(draft),
        name: "新节点",
        region: draft.regions[0].id,
        deckPrefixes: [],
      });
      this.render();
    };

    if (this.problems.length) {
      const list = root.createDiv({ cls: "sfc-domain-editor-problems" });
      for (const problem of this.problems) list.createDiv({ cls: "sfc-small", text: "· " + problem });
    }

    const footer = root.createDiv({ cls: "sfc-actions sfc-domain-editor-footer" });
    const cancel = footer.createEl("button", { cls: "sfc-btn", text: "取消" });
    cancel.onclick = () => this.close();
    const save = footer.createEl("button", { cls: "sfc-btn sfc-primary", text: "保存" });
    save.onclick = () => {
      if (!this.draft) return;
      const normalized = normalizeDomain(this.draft);
      const problems = validateDomain(normalized);
      if (problems.length) {
        this.problems = problems;
        this.render();
        return;
      }
      const refused = this.plugin.game.domains.save(normalized);
      if (refused.length) {
        this.problems = refused;
        this.render();
        return;
      }
      this.close();
      this.plugin.refreshGameSurfaces();
    };
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

function uniqueRegionId(domain: DomainSpec): string {
  let index = domain.regions.length + 1;
  while (domain.regions.some((region) => region.id === "区域" + index)) index += 1;
  return "区域" + index;
}

function uniqueNodeId(domain: DomainSpec): string {
  let index = domain.nodes.length + 1;
  while (domain.nodes.some((node) => node.id === "node-" + index)) index += 1;
  return "node-" + index;
}
