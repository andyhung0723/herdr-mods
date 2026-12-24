// Agent Sessions — Left sidebar block listing Claude Code, Codex, and Antigravity sessions
// scoped to the active Space folder (with quick toggle to All Recent) and one-click Resume.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  spaces,
  panes,
  terminals,
  focused,
  theme,
  layout,
  home,
  notify,
  shared,
  setShared,
  window,
} from "herdr";
import {
  PROVIDERS,
  fetchSessions,
  resumeSessionInTab,
  formatResumeCommand,
  sessionKey,
  resolveDisplayTitle,
  loadSessionAliases,
  saveSessionAlias,
} from "./collector.js";

const MOD = "agent-sessions";
const REFRESH_INTERVAL_MS = 15000;
const SESSION_LIMIT = 15;
const MAX_VISIBLE_ALL = 25;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const isNarrowSidebar = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

export function resolveActiveWorkspace() {
  const spaceList = typeof spaces === "function" ? spaces() ?? [] : [];
  const f = typeof focused === "function" ? focused() : null;
  const activeSpace =
    (f?.space ? spaceList.find((s) => s?.id === f.space) : null) ??
    spaceList.find((s) => s?.active) ??
    null;

  const paneList = typeof panes === "function" ? panes() ?? [] : [];
  const termList = typeof terminals === "function" ? terminals() ?? [] : [];
  const activeTabId = f?.tab || activeSpace?.tabs?.find((t) => t?.active)?.id || null;

  const livePane =
    (f?.pane ? paneList.find((p) => p?.pane === f.pane && p?.cwd) : null) ??
    (activeTabId ? paneList.find((p) => p?.tab === activeTabId && p?.focused && p?.cwd) : null) ??
    (activeTabId ? paneList.find((p) => p?.tab === activeTabId && p?.cwd) : null) ??
    paneList.find((p) => p?.focused && p?.cwd) ??
    null;

  const targetTermId = f?.terminal || livePane?.terminal || null;
  const matchedTerm = targetTermId
    ? termList.find((tm) => (tm?.address === targetTermId || tm?.id === targetTermId) && tm?.cwd)
    : null;

  const folder =
    f?.cwd ||
    livePane?.cwd ||
    matchedTerm?.cwd ||
    activeSpace?.folder ||
    termList.find((tm) => tm?.cwd)?.cwd ||
    "";

  return {
    spaceId: activeSpace?.id ?? f?.space ?? "",
    spaceName: activeSpace?.name ?? "",
    folder,
  };
}

export function formatRelativeTime(updatedMs, nowMs = Date.now()) {
  if (!updatedMs || updatedMs <= 0) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - updatedMs) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d`;
  return `${Math.floor(diffSec / (86400 * 30))}mo`;
}

export function shortFolderName(p) {
  if (!p) return "";
  const clean = p.replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function tildePath(p) {
  if (!p) return "";
  const h = typeof home === "function" ? home() : "";
  return h && p.startsWith(h) ? `~${p.slice(h.length)}` : p;
}

function providerMeta(provider, t) {
  switch (provider) {
    case "claude":
      return {
        label: "Claude Code",
        icon: `mods/${MOD}/claude.svg`,
        tint: "#d97757",
        fullColor: false,
      };
    case "codex":
      return {
        label: "Codex",
        icon: `mods/${MOD}/codex.svg`,
        tint: t.foreground,
        fullColor: false,
      };
    case "antigravity":
      return {
        label: "Antigravity",
        icon: `mods/${MOD}/antigravity.svg`,
        tint: null,
        fullColor: true,
      };
    default:
      return {
        label: provider || "Agent",
        icon: `mods/${MOD}/folder.svg`,
        tint: t.muted,
        fullColor: false,
      };
  }
}

function renderProviderIcon(provider, t, size = 14) {
  const meta = providerMeta(provider, t);
  if (meta.fullColor) {
    return image(meta.icon).w(size).h(size).flex_none();
  }
  return svg(meta.icon).size(size).flex_none().text_color(meta.tint ?? t.muted);
}

export default class AgentSessions extends View {
  init(_props, cx) {
    this._initCx = cx;
    this.scope = shared?.("sessions.scope") === "all" ? "all" : "folder";
    this.provider = shared?.("sessions.provider") || "all";
    this.allSessions = [];
    this.scopeCache = new Map();
    this.aliases = {};
    this._aliasesRaw = null;
    this.menuKey = null;
    this.renamingSession = null;
    this.renameInput = null;
    this.loading = false;
    this.lastQueryKey = "";
    this._seq = 0;
    if (typeof cx?.timer?.every === "function") {
      cx.timer.every(REFRESH_INTERVAL_MS, () => {
        if (window()?.visible === false) return;
        this.loadSessions(this._initCx, { force: true, silent: true });
      });
    }
    this.loadAliases();
    this.loadSessions(this._initCx, { force: true });
  }

  async loadAliases() {
    const { aliases, raw } = await loadSessionAliases();
    this.aliases = aliases;
    this._aliasesRaw = raw;
    this.notifyView();
  }

  toggleMenu(session, cx) {
    const key = sessionKey(session);
    this.renamingSession = null;
    this.renameInput = null;
    this.menuKey = this.menuKey === key ? null : key;
    this.notifyView(cx);
  }

  closeMenu(cx) {
    if (!this.menuKey) return;
    this.menuKey = null;
    this.notifyView(cx);
  }

  startRename(session, cx) {
    const currentTitle = resolveDisplayTitle(session, this.aliases);
    this.menuKey = null;
    this.renamingSession = session;
    this.renameInput = InputState.new({ value: currentTitle });
    if (typeof this.renameInput?.set_selected_range === "function") {
      this.renameInput.set_selected_range({ start: 0, end: currentTitle.length });
    }
    if (typeof this.renameInput?.on === "function") {
      this.renameInput.on("submit", (_e, submitCx) => this.submitRename(submitCx || cx));
    }
    const timerCx = this._initCx ?? cx;
    if (typeof timerCx?.timer?.after === "function") {
      timerCx.timer.after(40, () => this.renameInput?.focus?.());
    }
    this.notifyView(cx);
  }

  cancelRename(cx) {
    if (!this.renamingSession) return;
    this.renamingSession = null;
    this.renameInput = null;
    this.notifyView(cx);
  }

  async submitRename(cx) {
    const target = this.renamingSession;
    const input = this.renameInput;
    if (!target || !input) return;
    const nextName = typeof input.value === "function" ? input.value().trim() : "";
    this.renamingSession = null;
    this.renameInput = null;
    this.notifyView(cx);

    const res = await saveSessionAlias(target, nextName, this.aliases, this._aliasesRaw);
    this.aliases = res.aliases;
    this._aliasesRaw = res.raw;
    this.notifyView(cx);
  }

  async resetRename(session, cx) {
    this.menuKey = null;
    const res = await saveSessionAlias(session, "", this.aliases, this._aliasesRaw);
    this.aliases = res.aliases;
    this._aliasesRaw = res.raw;
    this.notifyView(cx);
  }

  notifyView(cx) {
    (this._initCx ?? cx)?.notify?.();
  }

  getQueryKey(ws = resolveActiveWorkspace()) {
    return this.scope === "all" ? "__ALL__::all" : `${ws.folder}::folder`;
  }

  getVisibleSessions() {
    if (this.provider === "all") return this.allSessions.slice(0, MAX_VISIBLE_ALL);
    return this.allSessions.filter((s) => s?.provider === this.provider);
  }

  setScope(nextScope, cx) {
    const normalized = nextScope === "all" ? "all" : "folder";
    if (this.scope === normalized) return;
    this.scope = normalized;
    const key = this.getQueryKey();
    if (this.scopeCache.has(key)) {
      this.allSessions = this.scopeCache.get(key);
    }
    if (typeof setShared === "function") setShared("sessions.scope", normalized);
    this.loadSessions(this._initCx ?? cx, { force: false, silent: this.scopeCache.has(key) });
  }

  setProvider(nextProvider, cx) {
    const normalized = nextProvider || "all";
    if (this.provider === normalized) return;
    this.provider = normalized;
    if (typeof setShared === "function") setShared("sessions.provider", normalized);
    this.notifyView(cx);
  }

  async loadSessions(cx, { force = false, silent = false } = {}) {
    const ws = resolveActiveWorkspace();
    const queryKey = this.getQueryKey(ws);
    if (!force && queryKey === this.lastQueryKey) return;

    this.lastQueryKey = queryKey;
    const seq = ++this._seq;
    if (!silent) {
      this.loading = true;
      this.notifyView(cx);
    }

    try {
      const res = await fetchSessions({
        cwd: ws.folder,
        scope: this.scope,
        provider: "all",
        limit: SESSION_LIMIT,
        force,
      });

      if (seq !== this._seq) return;
      const list = Array.isArray(res?.sessions) ? res.sessions : [];
      this.allSessions = list;
      this.scopeCache.set(queryKey, list);
    } finally {
      if (seq === this._seq) {
        this.loading = false;
        this.notifyView(cx);
      }
    }
  }

  handleResume(session) {
    this.menuKey = null;
    const ws = resolveActiveWorkspace();
    const displayTitle = resolveDisplayTitle(session, this.aliases);
    const result = resumeSessionInTab(session, {
      spaceId: ws.spaceId,
      fallbackFolder: ws.folder,
      displayTitle,
    });
    if (!result.ok && typeof notify === "function") {
      notify({ title: "無法 Resume", body: result.error || "未知錯誤", level: "error" });
    }
  }

  handleCopyCommand(session, cx) {
    this.menuKey = null;
    const cmd = formatResumeCommand(session);
    if (!cmd) return;
    if (typeof cx?.write_to_clipboard === "function") {
      cx.write_to_clipboard(cmd);
      if (typeof notify === "function") {
        notify({ title: "已複製 Resume 指令", body: cmd, level: "success" });
      }
    }
    this.notifyView(cx);
  }

  buildTooltip(session, t) {
    const meta = providerMeta(session.provider, t);
    const displayTitle = resolveDisplayTitle(session, this.aliases);
    const lines = [displayTitle];
    if (displayTitle !== session.title) {
      lines.push(`原標題：${session.title}`);
    }
    const providerLabel = session.profile ? `${meta.label} (${session.profile})` : meta.label;
    const detail = [
      providerLabel,
      session.branch ? `⎇ ${session.branch}` : "",
      formatRelativeTime(session.updatedMs),
    ]
      .filter(Boolean)
      .join(" · ");
    if (detail) lines.push(detail);
    if (session.cwd) lines.push(tildePath(session.cwd));
    lines.push("左鍵直接 Resume · 右鍵操作選單");
    return lines.join("\n");
  }

  renderActionBar(session, t, cx) {
    const key = sessionKey(session);
    const hasAlias = Boolean(this.aliases && this.aliases[key]);
    const stop = (_e, scx) => scx?.stop_propagation?.();

    const actionChip = (id, label, onClick, accent = false) =>
      div()
        .id(id)
        .h(20)
        .px(6)
        .rounded(5)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_size(10.5)
        .text_color(accent ? t.foreground : t.muted)
        .bg(accent ? t.selected : t.raised)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, clickCx) => {
          clickCx?.stop_propagation?.();
          onClick(clickCx);
        })
        .child(label);

    return h_flex()
      .id(`sess-menu-${session.provider}-${session.id}`)
      .px(8)
      .py(3)
      .ml(18)
      .gap(4)
      .flex_none()
      .items_center()
      .rounded(6)
      .bg(t.surface ?? t.raised)
      .border(1)
      .border_color(t.border)
      .child(actionChip("sess-act-rename", "重新命名", (c) => this.startRename(session, c), true))
      .child(actionChip("sess-act-copy", "複製指令", (c) => this.handleCopyCommand(session, c)))
      .when(hasAlias, (el) =>
        el.child(actionChip("sess-act-reset", "恢復原名", (c) => this.resetRename(session, c)))
      );
  }

  renderRow(session, t, collapsed, cx) {
    const tip = this.buildTooltip(session, t);
    const key = sessionKey(session);
    const displayTitle = resolveDisplayTitle(session, this.aliases);

    if (collapsed) {
      return h_flex()
        .id(`sess-${session.provider}-${session.id}`)
        .w(34)
        .h(30)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(8)
        .cursor_pointer()
        .tooltip(tip)
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.handleResume(session))
        .on_mouse_down("right", (_e, rcx) => {
          rcx?.stop_propagation?.();
          this.handleCopyCommand(session, rcx);
        })
        .child(renderProviderIcon(session.provider, t, 15));
    }

    const isRenaming = Boolean(this.renamingSession && sessionKey(this.renamingSession) === key && this.renameInput);
    const isMenuOpen = this.menuKey === key;
    const relTime = formatRelativeTime(session.updatedMs);
    const folderBadge = this.scope === "all" && session.cwd ? shortFolderName(session.cwd) : "";
    const stop = (_e, scx) => scx?.stop_propagation?.();

    if (isRenaming) {
      return h_flex()
        .id(`sess-rename-${session.provider}-${session.id}`)
        .h(28)
        .px(6)
        .gap(4)
        .flex_none()
        .items_center()
        .rounded(7)
        .bg(t.raised)
        .on_key_down((e, kcx) => {
          if (e?.key === "escape") {
            kcx?.stop_propagation?.();
            this.cancelRename(kcx);
          }
        })
        .child(renderProviderIcon(session.provider, t, 13))
        .child(
          Input.new(this.renameInput)
            .flex_1()
            .h(22)
            .px(4)
            .rounded(4)
            .border_1()
            .border_color(t.accent ?? t.border)
            .bg(t.background ?? t.raised)
            .text_size(12)
            .text_color(t.foreground)
            .on_click(stop)
            .on_mouse_down("left", stop)
            .on_mouse_down("right", stop)
        )
        .child(
          div()
            .id("sess-rename-ok")
            .size(20)
            .rounded(5)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .text_size(11)
            .text_color(t.foreground)
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click((_e, c) => this.submitRename(c))
            .child("✓")
        )
        .child(
          div()
            .id("sess-rename-cancel")
            .size(20)
            .rounded(5)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .text_size(11)
            .text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, c) => this.cancelRename(c))
            .child("✕")
        );
    }

    const row = h_flex()
      .id(`sess-${session.provider}-${session.id}`)
      .h(folderBadge ? 34 : 26)
      .px(8)
      .gap(7)
      .flex_none()
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .tooltip(tip)
      .when(isMenuOpen, (el) => el.bg(t.selected))
      .when(!isMenuOpen, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => this.handleResume(session))
      .on_mouse_down("right", (_e, rcx) => {
        rcx?.stop_propagation?.();
        this.toggleMenu(session, rcx);
      })
      .child(renderProviderIcon(session.provider, t, 13))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .justify_center()
          .child(
            div()
              .min_w(0)
              .overflow_hidden()
              .whitespace_nowrap()
              .text_ellipsis()
              .text_size(12)
              .text_color(t.foreground)
              .child(displayTitle)
          )
          .when(Boolean(folderBadge), (el) =>
            el.child(
              div()
                .min_w(0)
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .text_size(10)
                .text_color(t.dim)
                .child(folderBadge)
            )
          )
      )
      .when(Boolean(session.profile), (el) =>
        el.child(
          div()
            .flex_none()
            .px(4)
            .h(15)
            .rounded(4)
            .bg(t.raised)
            .flex()
            .items_center()
            .text_size(9.5)
            .text_color(t.muted)
            .child(session.profile)
        )
      )
      .when(Boolean(relTime), (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(10.5)
            .text_color(t.dim)
            .child(relTime)
        )
      );

    if (!isMenuOpen) return row;
    return v_flex()
      .flex_none()
      .gap(2)
      .child(row)
      .child(this.renderActionBar(session, t, cx));
  }

  renderHeader(t, ws, visibleCount, cx) {
    const isAll = this.scope === "all";
    const folderShort = shortFolderName(ws.folder);
    const scopeButtonText = isAll ? "All" : (folderShort || "Dir");
    const scopeLabel = isAll
      ? "全部近期（點此切換為目前資料夾）"
      : `目前資料夾：${tildePath(ws.folder) || "未指定"}（點此切換為全部近期）`;

    return h_flex()
      .id("sessions-header")
      .h(30)
      .pl(14)
      .pr(8)
      .gap(6)
      .flex_none()
      .items_center()
      .justify_between()
      .child(
        h_flex()
          .items_center()
          .gap(6)
          .flex_none()
          .child(div().text_size(11.5).text_color(t.dim).child("Sessions"))
          .when(visibleCount > 0, (el) =>
            el.child(
              div()
                .px(5)
                .h(16)
                .rounded(5)
                .bg(t.raised)
                .flex()
                .items_center()
                .justify_center()
                .text_size(10)
                .text_color(t.muted)
                .child(String(visibleCount))
            )
          )
      )
      .child(
        h_flex()
          .items_center()
          .min_w(0)
          .gap(2)
          .child(
            h_flex()
              .id("sessions-scope-toggle")
              .h(22)
              .max_w(116)
              .px(6)
              .gap(4)
              .rounded(6)
              .items_center()
              .cursor_pointer()
              .tooltip(scopeLabel)
              .when(isAll, (el) => el.bg(t.selected).text_color(t.foreground))
              .when(!isAll, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
              .on_click((_e, clickCx) => this.setScope(isAll ? "folder" : "all", clickCx))
              .child(svg(`mods/${MOD}/${isAll ? "globe" : "folder"}.svg`).size(12).flex_none())
              .child(
                div()
                  .min_w(0)
                  .overflow_hidden()
                  .whitespace_nowrap()
                  .text_ellipsis()
                  .text_size(10.5)
                  .child(scopeButtonText)
              )
          )
          .child(
            div()
              .id("sessions-refresh")
              .size(22)
              .rounded(6)
              .flex()
              .items_center()
              .justify_center()
              .cursor_pointer()
              .text_color(t.dim)
              .tooltip("重新整理 Sessions")
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, clickCx) => this.loadSessions(clickCx, { force: true }))
              .child(
                svg(`mods/${MOD}/refresh.svg`)
                  .size(12)
                  .flex_none()
                  .when(this.loading, (el) => el.spin(900))
              )
          )
      );
  }

  renderProviderTabs(t, cx) {
    return h_flex()
      .id("sessions-providers")
      .px(10)
      .pb(5)
      .gap(4)
      .flex_none()
      .items_center()
      .children(
        PROVIDERS.map((p) => {
          const active = this.provider === p.key;
          return h_flex()
            .id(`sessions-filter-${p.key}`)
            .h(20)
            .px(6)
            .gap(4)
            .rounded(6)
            .items_center()
            .justify_center()
            .cursor_pointer()
            .tooltip(p.label)
            .when(active, (el) =>
              el.bg(t.selected).border(1).border_color(t.border).text_color(t.foreground)
            )
            .when(!active, (el) =>
              el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            )
            .on_click((_e, clickCx) => this.setProvider(p.key, clickCx))
            .when(Boolean(p.icon), (el) => el.child(renderProviderIcon(p.key, t, 11)))
            .when(!p.icon, (el) => el.child(div().text_size(10.5).child(p.label)));
        })
      );
  }

  render(cx) {
    const t = theme();
    const collapsed = isNarrowSidebar();
    const ws = resolveActiveWorkspace();

    const expectedKey = this.getQueryKey(ws);
    if (expectedKey !== this.lastQueryKey) {
      const hasCached = this.scopeCache.has(expectedKey);
      if (hasCached) {
        this.allSessions = this.scopeCache.get(expectedKey);
      }
      queueMicrotask(() =>
        this.loadSessions(this._initCx ?? cx, { force: false, silent: hasCached })
      );
    }

    const visibleSessions = this.getVisibleSessions();
    const rows = visibleSessions.map((s) => this.renderRow(s, t, collapsed, cx));
    const emptyText = this.loading
      ? "讀取中…"
      : this.scope === "folder" && !ws.folder
        ? "目前 Space 未綁定資料夾"
        : this.scope === "folder"
          ? "此資料夾尚無歷史 Session"
          : "尚無近期 Session";

    return v_flex()
      .id("agent-sessions")
      .size_full()
      .min_h(0)
      .text_size(12.5)
      .when(!collapsed, (el) =>
        el
          .child(this.renderHeader(t, ws, visibleSessions.length, cx))
          .child(this.renderProviderTabs(t, cx))
      )
      .when(rows.length === 0 && !collapsed, (el) =>
        el.child(
          div()
            .px(14)
            .pt(4)
            .text_size(11.5)
            .text_color(t.dim)
            .child(emptyText)
        )
      )
      .child(
        v_flex()
          .id("sessions-list")
          .flex_1()
          .min_h(0)
          .when(collapsed, (el) => el.px(0).pt(6).pb(6).items_center().gap(4))
          .when(!collapsed, (el) => el.px(6).pb(8).gap(1))
          .overflow_y_scrollbar()
          .mode("always")
          .children(rows)
      );
  }
}
