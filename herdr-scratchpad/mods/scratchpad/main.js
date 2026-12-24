// Scratchpad (随手筆記 / 剪貼暫存區) Mod for Herdr
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState, InputState, Input } from "gpui-base";
import {
  theme, settings, props, closeOverlay, openOverlay,
  nextCommand, shared, setShared, notify
} from "herdr";
import { loadStore, saveStore, createDefaultTab, getDefaultStore } from "./storage.js";

const OPEN_OVERLAY = "scratchpad.open-overlay";
const STORE_KEY = "scratchpad.store";
const SAVE_DELAY_MS = 200;
const COPIED_LABEL_MS = 1500;

export default class Scratchpad extends View {
  init(initialProps, cx) {
    const p = initialProps ?? props() ?? {};
    this.overlayId = p.overlay ?? null;
    this.role = p.role ?? (this.overlayId ? "dialog" : "controller");

    if (this.role === "controller") {
      setShared(OPEN_OVERLAY, null);
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command !== "toggle") continue;
          try {
            this.toggle(cx);
          } catch (e) {
            console.error("Scratchpad toggle failed:", e);
          }
        }
      });
      return;
    }

    // Dialog mode
    const cached = shared(STORE_KEY);
    this.isCleanDefault = false;
    if (cached && Array.isArray(cached.tabs) && cached.tabs.length > 0) {
      this.tabs = cached.tabs;
      this.activeTabId = cached.activeTabId || this.tabs[0].id;
    } else {
      const def = getDefaultStore();
      this.tabs = def.tabs;
      this.activeTabId = def.activeTabId;
      this.isCleanDefault = true;
    }
    const startedEmpty = this.isCleanDefault;

    if (this.overlayId) {
      setShared(OPEN_OVERLAY, this.overlayId);
    }

    this.loading = false;
    this.copied = false;
    this.pendingSave = 0;
    this.loadFailed = false;
    this.saveFailed = false;
    this.removed = null; // the last closed or cleared note, for undo
    this.renamingTabId = null;
    this.renameInput = null;

    this.editor = null;
    this.handle = cx.focus_handle();

    // Setup initial editor immediately & request focus directly onto the end of text
    this.setupEditor(this.getActiveTab(), cx);
    this.focusToEnd();
    cx.timer.after(30, () => this.focusToEnd());
    cx.timer.after(100, () => this.focusToEnd());

    this.load(cx, startedEmpty);
  }

  focusToEnd() {
    if (!this.editor) return;
    try {
      this.editor.focus();
      const len = this.editor.value()?.length || 0;
      this.editor.set_selected_range({ start: len, end: len });
    } catch {}
  }

  toggle(cx) {
    const current = shared(OPEN_OVERLAY);
    if (current) {
      closeOverlay(current);
      setShared(OPEN_OVERLAY, null);
      return;
    }

    const id = openOverlay({
      mod: "scratchpad",
      kind: "dialog",
      modal: true,
      width: 800,
      height: 560,
      props: { role: "dialog" },
    });
    setShared(OPEN_OVERLAY, id);
  }

  async load(cx, startedEmpty) {
    cx.spawn(async (cx) => {
      try {
        const store = await loadStore();
        if (store && Array.isArray(store.tabs) && store.tabs.length > 0) {
          if (startedEmpty && !this.isCleanDefault) {
            // Typed before the notes arrived: that text becomes a note of its own
            const typed = { ...this.getActiveTab(), id: `tab-${Date.now().toString(36)}` };
            this.tabs = [...store.tabs, typed];
            this.activeTabId = typed.id;
            cx.notify();
            return;
          }

          const diskMax = Math.max(...store.tabs.map((t) => t.updatedAt || 0), 0);
          const currentMax = Math.max(...this.tabs.map((t) => t.updatedAt || 0), 0);

          const currentContent = this.getActiveTab()?.content || "";
          const isClean = this.isCleanDefault && !currentContent;

          // Only overwrite if this view was clean default OR disk is strictly newer
          if (isClean || diskMax > currentMax) {
            this.tabs = store.tabs;
            this.activeTabId = store.activeTabId || this.tabs[0].id;
            setShared(STORE_KEY, store);
            this.setupEditor(this.getActiveTab(), cx);
            cx.notify();
          }
        }
      } catch (err) {
        console.error("scratchpad load failed:", err);
        this.loadFailed = true;
        notify({ title: "讀不到已存的筆記", body: "檔案沒有被改動，這次輸入的內容也不會蓋掉它。", level: "error" });
      }
    });
  }

  getActiveTab() {
    return this.tabs.find((t) => t.id === this.activeTabId) || this.tabs[0];
  }

  setupEditor(tab, cx) {
    this.editor?.release();
    this.editor = null;

    if (!tab) return;
    const currentText = tab.content ?? "";

    this.editor = TextareaState.new({
      placeholder: "隨手記下你的筆記或暫存剪貼區內容...",
      value: currentText,
      rows: 24,
    });
    try {
      this.editor.set_soft_wrap(true);
    } catch {}

    const onUpdate = (_e, cx) => {
      const activeTab = this.getActiveTab();
      if (activeTab && this.editor) {
        activeTab.content = this.editor.value();
        activeTab.updatedAt = Date.now();
        this.isCleanDefault = false;
        // Immediately sync to shared memory (0ms delay, survives immediate close/Esc)
        setShared(STORE_KEY, {
          activeTabId: this.activeTabId,
          tabs: this.tabs,
        });
        this.scheduleSave(cx);
      }
    };

    this.editor.on("change", onUpdate);
    try {
      this.editor.on("paste_other", onUpdate);
    } catch {}
    try {
      this.editor.on("blur", () => {
        this.saveNow();
      });
    } catch {}

    this.focusToEnd();

    cx.notify();
  }

  scheduleSave(cx) {
    const save = ++this.pendingSave;
    cx.timer.after(SAVE_DELAY_MS, () => {
      if (save === this.pendingSave) this.saveNow();
    });
  }

  async saveNow() {
    this.pendingSave++;
    // Nothing typed yet: the notes on disk may still be loading
    if (this.isCleanDefault) return true;
    const currentTab = this.getActiveTab();
    if (currentTab && this.editor) {
      currentTab.content = this.editor.value();
      currentTab.updatedAt = Date.now();
    }
    const store = {
      activeTabId: this.activeTabId,
      tabs: this.tabs,
    };
    setShared(STORE_KEY, store);

    // Notes that could not be read must not be overwritten
    const saved = !this.loadFailed && (await saveStore(store));
    if (!saved && !this.saveFailed) {
      notify({ title: "筆記沒有存到檔案", body: "請先把內容複製到別的地方，再關閉視窗。", level: "error" });
    }
    this.saveFailed = !saved;
    return saved;
  }

  switchTab(tabId, cx) {
    if (tabId === this.activeTabId) return;
    // Save content of current tab before switching
    const currentTab = this.getActiveTab();
    if (currentTab && this.editor) {
      currentTab.content = this.editor.value();
      currentTab.updatedAt = Date.now();
    }

    this.activeTabId = tabId;
    this.setupEditor(this.getActiveTab(), cx);
    this.saveNow();
    cx.notify();
  }

  addTab(cx) {
    const currentTab = this.getActiveTab();
    if (currentTab && this.editor) {
      currentTab.content = this.editor.value();
    }

    this.isCleanDefault = false;
    const newId = "tab-" + Date.now().toString(36);
    const num = this.tabs.length + 1;
    const newTab = createDefaultTab(newId, `Note ${num}`);
    this.tabs.push(newTab);
    this.activeTabId = newId;

    this.setupEditor(newTab, cx);
    this.saveNow();
    cx.notify();
  }

  closeTab(tabId, cx) {
    if (this.tabs.length <= 1) {
      this.clearCurrent(cx);
      return;
    }

    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;

    if (this.activeTabId === tabId && this.editor) this.tabs[idx].content = this.editor.value();
    const [closed] = this.tabs.splice(idx, 1);
    this.rememberRemoved(closed, idx);
    if (this.activeTabId === tabId) {
      const nextIdx = Math.max(0, idx - 1);
      this.activeTabId = this.tabs[nextIdx].id;
      this.setupEditor(this.getActiveTab(), cx);
    }

    this.saveNow();
    cx.notify();
  }

  rememberRemoved(tab, index) {
    if (tab.content) this.removed = { tab: { ...tab }, index };
  }

  restoreRemoved(cx) {
    if (!this.removed) return;
    const { tab, index } = this.removed;
    this.removed = null;
    const cleared = this.tabs.find((t) => t.id === tab.id);
    if (cleared) cleared.content = tab.content;
    else this.tabs.splice(index, 0, tab);

    this.activeTabId = tab.id;
    this.setupEditor(this.getActiveTab(), cx);
    this.saveNow();
    cx.notify();
  }

  startRename(tabId, currentTitle, cx) {
    this.renamingTabId = tabId;
    this.renameInput = InputState.new({ value: currentTitle });
    this.renameInput.on("submit", (_e, cx) => this.finishRename(cx));
    cx.notify();
  }

  finishRename(cx) {
    if (this.renamingTabId && this.renameInput) {
      const val = this.renameInput.value()?.trim();
      const tab = this.tabs.find((t) => t.id === this.renamingTabId);
      if (tab && val) {
        tab.title = val;
        this.isCleanDefault = false;
      }
      this.renamingTabId = null;
      this.renameInput = null;
      this.saveNow();
      cx.notify();
    }
  }

  copyAll(cx) {
    const active = this.getActiveTab();
    const text = this.editor ? this.editor.value() : active?.content || "";
    try {
      cx.write_to_clipboard(text);
    } catch {}

    this.copied = true;
    cx.notify();
    cx.timer.after(COPIED_LABEL_MS, (cx) => {
      this.copied = false;
      cx.notify();
    });
  }

  clearCurrent(cx) {
    const active = this.getActiveTab();
    if (active) {
      const content = this.editor ? this.editor.value() : active.content;
      this.rememberRemoved({ ...active, content }, this.tabs.indexOf(active));
    }
    if (this.editor) {
      this.editor.set_value("");
    }
    if (active) {
      active.content = "";
      active.updatedAt = Date.now();
    }
    this.saveNow();
    cx.notify();
  }

  async close(cx) {
    await this.saveNow();
    const current = shared(OPEN_OVERLAY);
    setShared(OPEN_OVERLAY, null);
    if (current) {
      try {
        closeOverlay(current);
      } catch {}
    } else if (this.overlayId) {
      try {
        closeOverlay(this.overlayId);
      } catch {}
    }
  }

  renderHeader(t, cx) {
    return h_flex()
      .h(42)
      .flex_none()
      .px(10)
      .gap(8)
      .items_center()
      .justify_between()
      .border_b(1)
      .border_color(t.border)
      .bg(t.raised)
      // Left: Logo & Tab List
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .child(
            div()
              .text_size(13)
              .font_semibold()
              .text_color(t.foreground)
              .child("📝")
          )
          // Tabs
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(4)
              .items_center()
              .overflow_x_scrollbar()
              .children(
                this.tabs.map((tab) => {
                  const isActive = tab.id === this.activeTabId;
                  const isRenaming = this.renamingTabId === tab.id;

                  if (isRenaming && this.renameInput) {
                    return h_flex()
                      .h(26)
                      .px(6)
                      .rounded(5)
                      .bg(t.background)
                      .border_1()
                      .border_color(t.accent)
                      .items_center()
                      .child(Input.new(this.renameInput));
                  }

                  return h_flex()
                    .h(26)
                    .px(8)
                    .gap(6)
                    .rounded(5)
                    .items_center()
                    .cursor_pointer()
                    .when(isActive, (el) => el.bg(t.background).border_1().border_color(t.border))
                    .when(!isActive, (el) => el.hover((s) => s.bg(t.hover)))
                    .on_click((_e, cx) => this.switchTab(tab.id, cx))
                    .child(
                      div()
                        .text_size(11.5)
                        .font_medium()
                        .text_color(isActive ? t.foreground : t.dim)
                        .truncate()
                        .child(tab.title)
                    )
                    // Close tab button
                    .child(
                      div()
                        .px(2)
                        .rounded(3)
                        .hover((s) => s.bg(t.raised))
                        .text_size(10)
                        .text_color(t.dim)
                        .on_click((e, cx) => {
                          cx?.stop_propagation?.();
                          e?.stop_propagation?.();
                          this.closeTab(tab.id, cx);
                        })
                        .child("✕")
                    );
                })
              )
              // Add Tab button
              .child(
                div()
                  .px(6)
                  .h(24)
                  .rounded(4)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .text_size(13)
                  .font_semibold()
                  .text_color(t.dim)
                  .on_click((_e, cx) => this.addTab(cx))
                  .child("+")
              )
          )
      )
      // Right: Actions
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .when(Boolean(this.removed), (el) =>
            el.child(
              div()
                .id("scratchpad-restore")
                .px(6)
                .py(3)
                .rounded(5)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .text_size(11)
                .text_color(t.foreground)
                .on_click((_e, cx) => this.restoreRemoved(cx))
                .child(`↩ 復原「${this.removed.tab.title}」`)
            )
          )
          // Copy All
          .child(
            div()
              .px(8)
              .py(3)
              .rounded(5)
              .cursor_pointer()
              .bg(this.copied ? t.ansi2 : t.background)
              .border_1()
              .border_color(t.border)
              .hover((s) => s.bg(t.hover))
              .text_size(11)
              .text_color(this.copied ? t.solid_foreground : t.foreground)
              .on_click((_e, cx) => this.copyAll(cx))
              .child(this.copied ? "✓ Copied" : "📋 Copy All")
          )
          // Clear
          .child(
            div()
              .px(6)
              .py(3)
              .rounded(5)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .text_size(11)
              .text_color(t.dim)
              .on_click((_e, cx) => this.clearCurrent(cx))
              .child("🧹 Clear")
          )
          // Close Dialog
          .child(
            div()
              .p(3)
              .rounded(4)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .text_size(12)
              .text_color(t.dim)
              .on_click(() => this.close())
              .child("✕")
          )
      );
  }

  renderFooter(t) {
    const active = this.getActiveTab();
    const content = this.editor ? this.editor.value() : active?.content || "";
    const lines = content ? content.split("\n").length : 0;
    const chars = content.length;

    return h_flex()
      .h(24)
      .flex_none()
      .px(10)
      .justify_between()
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .bg(t.surface)
      .text_size(10.5)
      .text_color(t.dim)
      .child(
        h_flex()
          .gap(10)
          .child(div().child(`${lines} lines`))
          .child(div().child(`${chars} chars`))
      )
      .child(
        h_flex()
          .gap(6)
          .child(div().child("Esc to close · Ctrl+B s to toggle"))
      );
  }

  render(cx) {
    if (this.role === "controller") {
      return div().size(0);
    }

    const t = theme();

    return v_flex()
      .id("scratchpad-view")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .rounded(14)
      .overflow_hidden()
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.close(cx);
          cx.stop_propagation();
        }
      })
      .child(this.renderHeader(t, cx))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .p(6)
          .bg(t.surface)
          .cursor_text()
          .on_click(() => {
            this.focusToEnd();
          })
          .when(Boolean(this.editor), (el) =>
            el.child(
              Textarea.new(this.editor)
                .size_full()
            )
          )
      )
      .child(this.renderFooter(t));
  }
}
