// Secure DB Workbench (SQLite, PostgreSQL, MySQL/MariaDB) mod for Herdr.
// Supports Right-Side Panel mode (440px) and Popup Dialog mode (1040x700, Ctrl+B d).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, EditorState, Editor } from "gpui-base";
import {
  theme,
  props,
  closeOverlay,
  openOverlay,
  setShared,
  shared,
  notify,
} from "herdr";
import {
  ENGINES,
  DEFAULT_PORTS,
  SSL_MODES,
  ROW_LIMITS,
  SHARED_STORE_VERSION_KEY,
  uid,
  isSensitiveColumn,
  maskCellValue,
  createEmptyConnection,
  sanitizeConnectionForDisk,
  loadStore,
  saveStore,
  setKeychainPassword,
  deleteKeychainPassword,
  testConnection,
  listTables,
  getTableSchema,
  runQuery,
  buildPreviewSql,
  formatRowsAsJson,
  formatRowsAsMarkdown,
  buildAgentSchemaPrompt,
  buildAgentMaskedSamplePrompt,
  resolveAvailableAgents,
  sendPromptToAgent,
  copyTextToClipboard,
} from "./store.js";

const MOD = "db-client";
const OVERLAY_KEY = "db-client.open-overlay";

const ICON_DB = `mods/${MOD}/db.svg`;
const ICON_LOCK = `mods/${MOD}/lock.svg`;
const ICON_UNLOCK = `mods/${MOD}/unlock.svg`;
const ICON_PLAY = `mods/${MOD}/play.svg`;
const ICON_EYE = `mods/${MOD}/eye.svg`;
const ICON_PLUS = `mods/${MOD}/plus.svg`;
const ICON_TRASH = `mods/${MOD}/trash.svg`;
const ICON_COPY = `mods/${MOD}/copy.svg`;
const ICON_EXTERNAL = `mods/${MOD}/external-link.svg`;
const ICON_SEND = `mods/${MOD}/send.svg`;
const ICON_REFRESH = `mods/${MOD}/refresh.svg`;
const ICON_X = `mods/${MOD}/x.svg`;

function withAlpha(hex, alphaHex = "22") {
  if (typeof hex !== "string" || !hex.startsWith("#")) return `#3b82f6${alphaHex}`;
  return hex.slice(0, 7) + alphaHex;
}

function engineLabel(engine) {
  if (engine === "postgres") return "PG";
  if (engine === "mysql") return "MYSQL";
  return "SQLITE";
}

function engineColors(t, engine) {
  if (engine === "postgres") {
    const fg = t.accent ?? "#89b4fa";
    return { fg, bg: withAlpha(fg, "22") };
  }
  if (engine === "mysql") {
    const fg = t.ansi3 ?? t.blocked ?? "#f9e2af";
    return { fg, bg: withAlpha(fg, "22") };
  }
  const fg = t.ansi2 ?? t.working ?? "#a6e3a1";
  return { fg, bg: withAlpha(fg, "22") };
}

function safeNotify(payload) {
  try {
    if (typeof notify === "function") notify(payload);
  } catch {}
}

export default class DbClientView extends View {
  init(initialProps, cx) {
    const runtimeProps = typeof props === "function" ? props() : {};
    const p = { ...(runtimeProps || {}), ...(initialProps || {}) };
    this.overlayId = p.overlay ?? null;
    this.role = p.role ?? (this.overlayId ? "dialog" : "panel");
    this.asyncCx = cx;

    this.loaded = false;
    this.connections = [];
    this.activeConnId = null;
    this.savedQueries = [];
    this.history = [];
    this.rowLimit = 200;
    this.maskSecrets = true;
    this.lastExpectedRaw = null;
    this.lastStoreVersion = shared(SHARED_STORE_VERSION_KEY) ?? null;

    this.tables = [];
    this.selectedTable = null;
    this.tableSchema = null;
    this.queryResult = null;
    this.pendingConfirm = null; // { sql, reasons }
    this.selectedRowIdx = null;
    this.busy = false;
    this.feedbackMsg = "";
    this.feedbackTone = "muted"; // muted | ok | warn | error

    this.resultTab = "data"; // data | schema
    this.sidebarTab = "tables"; // connections | tables | history
    this.showConnForm = false;
    this.editingConn = null;
    this.showConnPicker = false;
    this.selectedAgentAddress = null;

    const t = typeof theme === "function" ? theme() : {};
    const editorSyntax = {
      keyword: t.ansi5 ?? "#cba6f7",
      string: t.ansi2 ?? "#a6e3a1",
      comment: t.dim ?? "#6c7086",
      function: t.ansi4 ?? "#89b4fa",
      type: t.ansi3 ?? "#f9e2af",
      number: t.ansi1 ?? "#f38ba8",
      constant: t.ansi6 ?? "#94e2d5",
    };

    this.handle = cx.focus_handle();
    this.sqlEditor = EditorState.new({
      language: "sql",
      value: "-- Select a connection & table, or write SQL here\n",
      font_size: 11.5,
      line_numbers: true,
      folding: true,
      soft_wrap: true,
      syntax: editorSyntax,
    });

    // Connection editor inputs
    this.connNameInput = InputState.new({ placeholder: "Connection name (e.g. Local App DB)" });
    this.connFileInput = InputState.new({ placeholder: "/path/to/database.sqlite" });
    this.connHostInput = InputState.new({ placeholder: "127.0.0.1" });
    this.connPortInput = InputState.new({ placeholder: "5432" });
    this.connDbInput = InputState.new({ placeholder: "Database name" });
    this.connUserInput = InputState.new({ placeholder: "Username" });
    this.connPassInput = InputState.new({ placeholder: "Password (stored in macOS Keychain only)" });

    if (this.role === "dialog") {
      this.handle.focus();
    }

    this.reloadStore(cx);

    cx.timer?.every?.(1200, (tcx) => {
      const sharedVer = shared(SHARED_STORE_VERSION_KEY);
      if (sharedVer && sharedVer !== this.lastStoreVersion) {
        this.lastStoreVersion = sharedVer;
        this.reloadStore(tcx);
      }
    });
  }

  getActiveConnection() {
    return this.connections.find((c) => c.id === this.activeConnId) || this.connections[0] || null;
  }

  setFeedback(msg, tone = "muted") {
    this.feedbackMsg = String(msg || "");
    this.feedbackTone = tone;
  }

  async reloadStore(cx) {
    const store = await loadStore();
    this.connections = store.connections;
    this.activeConnId = store.activeConnId;
    this.savedQueries = store.savedQueries;
    this.history = store.history;
    this.rowLimit = store.rowLimit;
    this.maskSecrets = store.maskSecrets;
    this.lastExpectedRaw = store.lastExpectedRaw ?? null;
    this.loaded = true;
    (this.asyncCx ?? cx)?.notify?.();

    const active = this.getActiveConnection();
    if (active && this.tables.length === 0) {
      this.handleRefreshTables(cx);
    }
  }

  async persistStore(cx) {
    const serialized = await saveStore({
      connections: this.connections,
      activeConnId: this.activeConnId,
      savedQueries: this.savedQueries,
      history: this.history,
      rowLimit: this.rowLimit,
      maskSecrets: this.maskSecrets,
      lastExpectedRaw: this.lastExpectedRaw,
    });
    this.lastExpectedRaw = serialized;
    this.lastStoreVersion = shared(SHARED_STORE_VERSION_KEY) ?? this.lastStoreVersion;
    (this.asyncCx ?? cx)?.notify?.();
  }

  openWideDialog() {
    if (this.overlayId) return;
    const existing = shared(OVERLAY_KEY);
    if (existing) closeOverlay(existing);
    const id = openOverlay({
      mod: MOD,
      kind: "dialog",
      width: 1040,
      height: 700,
      props: { role: "dialog" },
    });
    setShared(OVERLAY_KEY, id);
  }

  close() {
    if (this.overlayId) {
      closeOverlay(this.overlayId);
      setShared(OVERLAY_KEY, null);
    }
  }

  // --- Connection Management ----------------------------------------------

  openConnectionForm(conn = null, cx = null) {
    const draft = conn ? sanitizeConnectionForDisk(conn) : createEmptyConnection("sqlite");
    this.editingConn = draft;
    this.showConnForm = true;
    this.showConnPicker = false;
    this.connNameInput.set_value(draft.name || "");
    this.connFileInput.set_value(draft.filePath || "");
    this.connHostInput.set_value(draft.host || "127.0.0.1");
    this.connPortInput.set_value(String(draft.port || DEFAULT_PORTS[draft.engine] || ""));
    this.connDbInput.set_value(draft.database || "");
    this.connUserInput.set_value(draft.user || "");
    this.connPassInput.set_value("");
    (cx ?? this.asyncCx)?.notify?.();
  }

  readConnFormDraft() {
    const base = this.editingConn || createEmptyConnection("sqlite");
    const eng = base.engine || "sqlite";
    return sanitizeConnectionForDisk({
      ...base,
      name: this.connNameInput.value().trim() || base.name,
      filePath: this.connFileInput.value().trim(),
      host: this.connHostInput.value().trim() || "127.0.0.1",
      port: Number(this.connPortInput.value().trim()) || DEFAULT_PORTS[eng] || 0,
      database: this.connDbInput.value().trim(),
      user: this.connUserInput.value().trim(),
      updatedAt: Date.now(),
    });
  }

  async handleSaveConnection(cx) {
    const draft = this.readConnFormDraft();
    const rawPassword = this.connPassInput.value();
    // Clear password field immediately from UI memory
    this.connPassInput.set_value("");

    if (draft.engine === "sqlite" && !draft.filePath) {
      this.setFeedback("Please specify a SQLite file path", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }

    if (draft.engine !== "sqlite" && rawPassword) {
      this.setFeedback("Saving password to macOS Keychain…", "muted");
      (cx ?? this.asyncCx)?.notify?.();
      const kc = await setKeychainPassword(draft.id, rawPassword);
      if (!kc.ok) {
        this.setFeedback(kc.error || "Failed to store password in Keychain", "error");
        (cx ?? this.asyncCx)?.notify?.();
        return;
      }
      draft.hasPassword = true;
    }

    const idx = this.connections.findIndex((c) => c.id === draft.id);
    if (idx >= 0) {
      this.connections = this.connections.map((c, i) => (i === idx ? draft : c));
    } else {
      this.connections = [...this.connections, draft];
    }
    this.activeConnId = draft.id;
    this.showConnForm = false;
    this.editingConn = null;
    this.tables = [];
    this.selectedTable = null;
    this.tableSchema = null;
    this.setFeedback(`Saved connection "${draft.name}"`, "ok");
    await this.persistStore(cx);
    await this.handleRefreshTables(cx);
  }

  async handleTestFormConnection(cx) {
    const draft = this.readConnFormDraft();
    const rawPassword = this.connPassInput.value();
    if (draft.engine !== "sqlite" && rawPassword) {
      await setKeychainPassword(draft.id, rawPassword);
      draft.hasPassword = true;
      this.connPassInput.set_value("");
    }
    this.busy = true;
    this.setFeedback("Testing connection…", "muted");
    (cx ?? this.asyncCx)?.notify?.();

    const res = await testConnection(draft);
    this.busy = false;
    if (res.ok) {
      this.setFeedback(`Connected (${res.elapsedMs}ms): ${res.version || res.engine}`, "ok");
    } else {
      this.setFeedback(res.error || "Connection failed", "error");
    }
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleDeleteConnection(connId, cx) {
    await deleteKeychainPassword(connId).catch(() => null);
    this.connections = this.connections.filter((c) => c.id !== connId);
    if (this.activeConnId === connId) {
      this.activeConnId = this.connections[0]?.id || null;
      this.tables = [];
      this.selectedTable = null;
      this.tableSchema = null;
      this.queryResult = null;
    }
    this.showConnForm = false;
    this.editingConn = null;
    this.setFeedback("Connection and Keychain secret removed", "muted");
    await this.persistStore(cx);
  }

  async handleSelectConnection(connId, cx) {
    this.activeConnId = connId;
    this.showConnPicker = false;
    this.tables = [];
    this.selectedTable = null;
    this.tableSchema = null;
    this.queryResult = null;
    this.selectedRowIdx = null;
    this.pendingConfirm = null;
    await this.persistStore(cx);
    await this.handleRefreshTables(cx);
  }

  async handleToggleReadOnly(cx) {
    const active = this.getActiveConnection();
    if (!active) return;
    const nextRo = active.readOnly === false ? true : false;
    this.connections = this.connections.map((c) => (c.id === active.id ? { ...c, readOnly: nextRo } : c));
    this.pendingConfirm = null;
    this.setFeedback(
      nextRo ? "Read-Only Safe Mode ON (writes locked)" : "Read-Write Mode unlocked (destructive SQL still guarded)",
      nextRo ? "ok" : "warn"
    );
    await this.persistStore(cx);
  }

  // --- Tables, Schema & Query ---------------------------------------------

  async handleRefreshTables(cx) {
    const active = this.getActiveConnection();
    if (!active) return;
    this.busy = true;
    this.setFeedback("Loading tables…", "muted");
    (cx ?? this.asyncCx)?.notify?.();

    const res = await listTables(active);
    this.busy = false;
    if (res.ok) {
      this.tables = Array.isArray(res.tables) ? res.tables : [];
      this.setFeedback(`${this.tables.length} tables loaded`, "ok");
    } else {
      this.tables = [];
      this.setFeedback(res.error || "Failed to load tables", "error");
    }
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleSelectTable(tbl, { preview = false } = {}, cx = null) {
    const active = this.getActiveConnection();
    if (!active || !tbl) return;
    this.selectedTable = tbl;
    this.selectedRowIdx = null;
    (cx ?? this.asyncCx)?.notify?.();

    const schemaRes = await getTableSchema(active, tbl.name, tbl.schema || "");
    if (schemaRes.ok) {
      this.tableSchema = schemaRes;
    } else {
      this.setFeedback(schemaRes.error || "Failed to load schema", "error");
    }

    if (preview) {
      const sql = buildPreviewSql(active, tbl.name, tbl.schema || "", Math.min(100, this.rowLimit));
      this.sqlEditor.set_value(sql);
      this.resultTab = "data";
      await this.handleRunQuery({ confirmDestructive: false }, cx);
      return;
    }
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleRunQuery({ confirmDestructive = false } = {}, cx = null) {
    const active = this.getActiveConnection();
    if (!active) {
      this.setFeedback("Create or select a connection first", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }
    const sql = this.sqlEditor.value().trim();
    if (!sql) {
      this.setFeedback("Enter a SQL query first", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }

    this.busy = true;
    this.pendingConfirm = null;
    this.selectedRowIdx = null;
    this.setFeedback("Executing query…", "muted");
    (cx ?? this.asyncCx)?.notify?.();

    const res = await runQuery(active, sql, {
      readOnly: active.readOnly !== false,
      confirmDestructive,
      limit: this.rowLimit,
      timeoutSec: 10,
    });

    this.busy = false;
    if (res.requiresConfirm) {
      this.pendingConfirm = { sql, reasons: res.reasons || [res.error || "Destructive SQL detected"] };
      this.setFeedback("Destructive SQL blocked — confirmation required", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }

    this.queryResult = res;
    this.resultTab = "data";
    if (res.ok) {
      const extra = res.hasMore ? ` (capped at ${res.limit})` : "";
      this.setFeedback(
        res.columns?.length
          ? `${res.rowCount} rows${extra} · ${res.elapsedMs}ms`
          : `OK (${res.affectedRows ?? 0} affected) · ${res.elapsedMs}ms`,
        "ok"
      );
    } else {
      this.setFeedback(res.error || "Query failed", "error");
    }

    // Record redacted SQL only (never result rows) in history
    this.history = [
      {
        id: uid("h"),
        connId: active.id,
        connName: active.name,
        engine: active.engine,
        sql,
        ok: Boolean(res.ok),
        rowCount: Number(res.rowCount || 0),
        elapsedMs: Number(res.elapsedMs || 0),
        at: Date.now(),
      },
      ...this.history,
    ].slice(0, 50);

    await this.persistStore(cx);
  }

  async handleSendToAgent(includeMaskedSample, cx) {
    const active = this.getActiveConnection();
    const { selected } = resolveAvailableAgents(this.selectedAgentAddress);
    if (!selected) {
      this.setFeedback("No active Agent terminal found", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }
    const sql = this.sqlEditor.value();
    const tableName = this.selectedTable?.name || "";
    const prompt = includeMaskedSample
      ? buildAgentMaskedSamplePrompt(active, tableName, this.tableSchema, this.queryResult, sql)
      : buildAgentSchemaPrompt(active, tableName, this.tableSchema, this.queryResult?.error || "", sql);

    const out = await sendPromptToAgent(prompt, selected.address);
    if (out.ok) {
      const label = includeMaskedSample ? "Masked sample (≤5 rows)" : "Schema only";
      this.setFeedback(`Sent ${label} to ${selected.shortLabel}`, "ok");
      safeNotify({ title: "DB Workbench", body: `Sent ${label} to ${selected.shortLabel}` });
    } else {
      this.setFeedback(out.error || "Failed to send to Agent", "error");
    }
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleCopyResult(format, cx) {
    if (!this.queryResult?.columns?.length) return;
    const text =
      format === "md"
        ? formatRowsAsMarkdown(this.queryResult.columns, this.queryResult.rows, this.maskSecrets)
        : formatRowsAsJson(this.queryResult.columns, this.queryResult.rows, this.maskSecrets);
    const out = await copyTextToClipboard(text, cx);
    this.setFeedback(out.ok ? `Copied ${format.toUpperCase()} (${this.maskSecrets ? "masked" : "raw"})` : out.error, out.ok ? "ok" : "error");
    (cx ?? this.asyncCx)?.notify?.();
  }

  // --- Render Helpers -----------------------------------------------------

  renderBadge(text, fg, bg) {
    return div()
      .px(6)
      .py(1)
      .rounded(5)
      .bg(bg)
      .text_color(fg)
      .text_size(10)
      .font_semibold()
      .flex_none()
      .child(text);
  }

  renderIconButton(id, iconPath, tooltip, onClick, { fg, bg, border } = {}) {
    const t = theme();
    return h_flex()
      .id(id)
      .h(24)
      .px(6)
      .rounded(6)
      .items_center()
      .justify_center()
      .cursor_pointer()
      .flex_none()
      .tooltip(tooltip)
      .bg(bg ?? "#00000000")
      .border(1)
      .border_color(border ?? "#00000000")
      .text_color(fg ?? t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(svg(iconPath).size(12).flex_none());
  }

  renderHeader(t, active) {
    const isDialog = this.role === "dialog";
    const isRo = active ? active.readOnly !== false : true;
    const lockFg = isRo ? (t.ansi2 ?? t.working ?? "#a6e3a1") : (t.ansi3 ?? t.blocked ?? "#f9e2af");
    const lockBg = withAlpha(lockFg, "22");

    return h_flex()
      .h(34)
      .px(10)
      .gap(6)
      .items_center()
      .justify_between()
      .border_b(1)
      .border_color(t.border)
      .flex_none()
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .min_w(0)
          .flex_1()
          .child(svg(ICON_DB).size(14).text_color(t.accent ?? t.foreground).flex_none())
          .child(
            h_flex()
              .id("db-conn-trigger")
              .h(24)
              .px(8)
              .gap(5)
              .rounded(6)
              .items_center()
              .min_w(0)
              .flex_1()
              .cursor_pointer()
              .bg(t.selected)
              .border(1)
              .border_color(t.border)
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                this.showConnPicker = !this.showConnPicker;
                cx.notify();
              })
              .when(Boolean(active), (el) => {
                const ec = engineColors(t, active.engine);
                return el.child(this.renderBadge(engineLabel(active.engine), ec.fg, ec.bg));
              })
              .child(
                div()
                  .min_w(0)
                  .flex_1()
                  .truncate()
                  .text_size(11.5)
                  .text_color(active ? t.foreground : t.muted)
                  .child(active ? active.name : "No connection — click +")
              )
          )
      )
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .flex_none()
          .when(Boolean(active), (el) =>
            el.child(
              h_flex()
                .id("db-ro-toggle")
                .h(24)
                .px(7)
                .gap(4)
                .rounded(6)
                .items_center()
                .cursor_pointer()
                .bg(lockBg)
                .border(1)
                .border_color(withAlpha(lockFg, "55"))
                .text_color(lockFg)
                .text_size(10.5)
                .font_semibold()
                .tooltip(isRo ? "Read-Only Safe Mode ON (click to unlock RW)" : "Read-Write Mode ON (click to lock RO)")
                .on_click((_e, cx) => this.handleToggleReadOnly(cx))
                .child(svg(isRo ? ICON_LOCK : ICON_UNLOCK).size(11).flex_none())
                .child(isRo ? "RO" : "RW")
            )
          )
          .child(this.renderIconButton("db-add-conn", ICON_PLUS, "New Connection", (_e, cx) => this.openConnectionForm(null, cx)))
          .child(this.renderIconButton("db-refresh", ICON_REFRESH, "Refresh Tables", (_e, cx) => this.handleRefreshTables(cx)))
          .when(!isDialog, (el) =>
            el.child(
              this.renderIconButton("db-popup", ICON_EXTERNAL, "Open Wide Workbench (Ctrl+B D)", () => this.openWideDialog())
            )
          )
          .when(isDialog, (el) =>
            el.child(this.renderIconButton("db-close", ICON_X, "Close (Esc)", () => this.close()))
          )
      );
  }

  renderConnPicker(t) {
    if (!this.showConnPicker) return null;
    return v_flex()
      .p(8)
      .gap(4)
      .bg(t.popover ?? t.background)
      .border_b(1)
      .border_color(t.border)
      .flex_none()
      .children(
        this.connections.length === 0
          ? [div().text_size(11).text_color(t.muted).px(4).py(4).child("No saved connections yet.")]
          : this.connections.map((c) => {
              const ec = engineColors(t, c.engine);
              const isAct = c.id === this.activeConnId;
              return h_flex()
                .id(`pick-${c.id}`)
                .h(26)
                .px(8)
                .gap(6)
                .rounded(6)
                .items_center()
                .justify_between()
                .cursor_pointer()
                .bg(isAct ? t.selected : "#00000000")
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.handleSelectConnection(c.id, cx))
                .child(
                  h_flex()
                    .gap(6)
                    .items_center()
                    .min_w(0)
                    .flex_1()
                    .child(this.renderBadge(engineLabel(c.engine), ec.fg, ec.bg))
                    .child(div().min_w(0).flex_1().truncate().text_size(11.5).text_color(t.foreground).child(c.name))
                )
                .child(
                  h_flex()
                    .gap(4)
                    .items_center()
                    .flex_none()
                    .child(
                      div()
                        .id(`edit-${c.id}`)
                        .px(6)
                        .py(2)
                        .rounded(4)
                        .text_size(10)
                        .text_color(t.muted)
                        .hover((s) => s.bg(t.selected).text_color(t.foreground))
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          this.openConnectionForm(c, cx);
                        })
                        .child("Edit")
                    )
                );
            })
      );
  }

  renderConnForm(t) {
    if (!this.showConnForm || !this.editingConn) return null;
    const eng = this.editingConn.engine;
    const isExisting = this.connections.some((c) => c.id === this.editingConn.id);

    const fieldRow = (label, inputState) =>
      v_flex()
        .gap(3)
        .min_w(0)
        .flex_1()
        .child(div().text_size(10).text_color(t.muted).child(label))
        .child(Input.new(inputState).text_size(11.5));

    return v_flex()
      .p(10)
      .gap(8)
      .bg(t.popover ?? t.background)
      .border_b(1)
      .border_color(t.border)
      .flex_none()
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child(isExisting ? "Edit Connection" : "New Connection"))
          .child(
            h_flex()
              .gap(4)
              .children(
                ENGINES.map((e) => {
                  const on = eng === e;
                  return div()
                    .id(`eng-${e}`)
                    .px(8)
                    .py(3)
                    .rounded(6)
                    .cursor_pointer()
                    .text_size(10.5)
                    .bg(on ? t.selected : "#00000000")
                    .border(1)
                    .border_color(on ? (t.accent ?? t.border) : t.border)
                    .text_color(on ? t.foreground : t.muted)
                    .on_click((_ev, cx) => {
                      this.editingConn.engine = e;
                      if (e !== "sqlite") {
                        this.connPortInput.set_value(String(DEFAULT_PORTS[e]));
                      }
                      cx.notify();
                    })
                    .child(e.toUpperCase());
                })
              )
          )
      )
      .child(fieldRow("Name", this.connNameInput))
      .when(eng === "sqlite", (el) => el.child(fieldRow("SQLite File Path", this.connFileInput)))
      .when(eng !== "sqlite", (el) =>
        el
          .child(
            h_flex()
              .gap(6)
              .child(fieldRow("Host", this.connHostInput))
              .child(v_flex().w(76).flex_none().gap(3).child(div().text_size(10).text_color(t.muted).child("Port")).child(Input.new(this.connPortInput).text_size(11.5)))
          )
          .child(
            h_flex()
              .gap(6)
              .child(fieldRow("Database", this.connDbInput))
              .child(fieldRow("User", this.connUserInput))
          )
          .child(fieldRow("Password (stored in macOS Keychain — never written to JSON)", this.connPassInput))
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(10).text_color(t.muted).child("SSL:"))
              .children(
                SSL_MODES.map((m) => {
                  const on = (this.editingConn.sslMode || "prefer") === m;
                  return div()
                    .id(`ssl-${m}`)
                    .px(6)
                    .py(2)
                    .rounded(5)
                    .cursor_pointer()
                    .text_size(10)
                    .bg(on ? t.selected : "#00000000")
                    .border(1)
                    .border_color(on ? (t.accent ?? t.border) : t.border)
                    .text_color(on ? t.foreground : t.muted)
                    .on_click((_ev, cx) => {
                      this.editingConn.sslMode = m;
                      cx.notify();
                    })
                    .child(m);
                })
              )
          )
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(6)
              .child(
                div()
                  .id("db-form-test")
                  .px(10)
                  .py(4)
                  .rounded(6)
                  .cursor_pointer()
                  .text_size(11)
                  .border(1)
                  .border_color(t.border)
                  .text_color(t.foreground)
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.handleTestFormConnection(cx))
                  .child("Test")
              )
              .child(
                div()
                  .id("db-form-save")
                  .px(12)
                  .py(4)
                  .rounded(6)
                  .cursor_pointer()
                  .text_size(11)
                  .font_semibold()
                  .bg(t.accent ?? "#89b4fa")
                  .text_color("#11111b")
                  .on_click((_e, cx) => this.handleSaveConnection(cx))
                  .child("Save")
              )
              .child(
                div()
                  .id("db-form-cancel")
                  .px(8)
                  .py(4)
                  .rounded(6)
                  .cursor_pointer()
                  .text_size(11)
                  .text_color(t.muted)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    this.showConnForm = false;
                    this.editingConn = null;
                    this.connPassInput.set_value("");
                    cx.notify();
                  })
                  .child("Cancel")
              )
          )
          .when(isExisting, (el) =>
            el.child(
              this.renderIconButton("db-form-delete", ICON_TRASH, "Delete Connection & Keychain Secret", (_e, cx) =>
                this.handleDeleteConnection(this.editingConn.id, cx)
              )
            )
          )
      );
  }

  renderDestructiveBanner(t) {
    if (!this.pendingConfirm) return null;
    const danger = t.ansi1 ?? "#f38ba8";
    return v_flex()
      .mx(10)
      .mt(6)
      .p(10)
      .gap(6)
      .rounded(8)
      .bg(withAlpha(danger, "20"))
      .border(1)
      .border_color(danger)
      .flex_none()
      .child(
        div()
          .text_size(11.5)
          .font_semibold()
          .text_color(danger)
          .child("Destructive SQL Blocked — Confirm Execution")
      )
      .children(
        this.pendingConfirm.reasons.map((r) =>
          div().text_size(11).text_color(t.foreground).child(`• ${r}`)
        )
      )
      .child(
        h_flex()
          .gap(8)
          .mt(2)
          .child(
            div()
              .id("db-confirm-exec")
              .px(10)
              .py(4)
              .rounded(6)
              .cursor_pointer()
              .bg(danger)
              .text_color("#11111b")
              .text_size(11)
              .font_semibold()
              .on_click((_e, cx) => this.handleRunQuery({ confirmDestructive: true }, cx))
              .child("Confirm Execute")
          )
          .child(
            div()
              .id("db-confirm-cancel")
              .px(10)
              .py(4)
              .rounded(6)
              .cursor_pointer()
              .border(1)
              .border_color(t.border)
              .text_color(t.foreground)
              .text_size(11)
              .on_click((_e, cx) => {
                this.pendingConfirm = null;
                cx.notify();
              })
              .child("Cancel")
          )
      );
  }

  renderQuickTablesStrip(t) {
    if (this.role === "dialog" || this.tables.length === 0) return null;
    return h_flex()
      .h(30)
      .px(10)
      .gap(4)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .overflow_x_hidden()
      .flex_none()
      .children(
        this.tables.slice(0, 12).map((tbl) => {
          const on = this.selectedTable?.name === tbl.name;
          return div()
            .id(`qt-${tbl.name}`)
            .px(7)
            .py(2)
            .rounded(5)
            .cursor_pointer()
            .flex_none()
            .text_size(10.5)
            .bg(on ? t.selected : "#00000000")
            .border(1)
            .border_color(on ? (t.accent ?? t.border) : t.border)
            .text_color(on ? t.foreground : t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.handleSelectTable(tbl, { preview: true }, cx))
            .child(tbl.name);
        })
      );
  }

  renderSqlSection(t) {
    const isDialog = this.role === "dialog";
    const maskFg = this.maskSecrets ? (t.ansi2 ?? t.working ?? "#a6e3a1") : (t.ansi3 ?? t.blocked ?? "#f9e2af");

    return v_flex()
      .px(10)
      .pt(8)
      .pb(6)
      .gap(6)
      .border_b(1)
      .border_color(t.border)
      .flex_none()
      .child(
        div()
          .h(isDialog ? 150 : 105)
          .w_full()
          .rounded(8)
          .border(1)
          .border_color(t.border)
          .bg(t.input ?? t.background)
          .overflow_hidden()
          .child(Editor.new(this.sqlEditor).size_full())
      )
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .justify_between()
          .flex_wrap()
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .child(
                h_flex()
                  .id("db-run-btn")
                  .h(24)
                  .px(10)
                  .gap(4)
                  .rounded(6)
                  .items_center()
                  .cursor_pointer()
                  .bg(t.accent ?? "#89b4fa")
                  .text_color("#11111b")
                  .text_size(11)
                  .font_semibold()
                  .on_click((_e, cx) => this.handleRunQuery({ confirmDestructive: false }, cx))
                  .child(svg(ICON_PLAY).size(11).flex_none())
                  .child(this.busy ? "Running…" : "Run")
              )
              .child(
                div()
                  .id("db-limit-cycle")
                  .h(24)
                  .px(7)
                  .rounded(6)
                  .cursor_pointer()
                  .border(1)
                  .border_color(t.border)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    const idx = ROW_LIMITS.indexOf(this.rowLimit);
                    this.rowLimit = ROW_LIMITS[(idx + 1) % ROW_LIMITS.length];
                    this.persistStore(cx);
                  })
                  .child(`Limit ${this.rowLimit}`)
              )
              .child(
                h_flex()
                  .id("db-mask-toggle")
                  .h(24)
                  .px(7)
                  .gap(4)
                  .rounded(6)
                  .items_center()
                  .cursor_pointer()
                  .bg(withAlpha(maskFg, "18"))
                  .border(1)
                  .border_color(withAlpha(maskFg, "44"))
                  .text_size(10.5)
                  .text_color(maskFg)
                  .tooltip("Auto-mask sensitive columns (password, token, secret, api_key, ssn)")
                  .on_click((_e, cx) => {
                    this.maskSecrets = !this.maskSecrets;
                    this.persistStore(cx);
                  })
                  .child(svg(ICON_EYE).size(11).flex_none())
                  .child(this.maskSecrets ? "Mask: ON" : "Mask: OFF")
              )
          )
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .child(
                h_flex()
                  .id("db-send-schema")
                  .h(24)
                  .px(7)
                  .gap(4)
                  .rounded(6)
                  .items_center()
                  .cursor_pointer()
                  .border(1)
                  .border_color(t.border)
                  .text_size(10.5)
                  .text_color(t.foreground)
                  .tooltip("Send Schema Only to active Agent (zero data rows)")
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.handleSendToAgent(false, cx))
                  .child(svg(ICON_SEND).size(11).flex_none())
                  .child("Schema → Agent")
              )
              .when(isDialog, (el) =>
                el.child(
                  div()
                    .id("db-send-sample")
                    .h(24)
                    .px(7)
                    .rounded(6)
                    .cursor_pointer()
                    .border(1)
                    .border_color(t.border)
                    .text_size(10.5)
                    .text_color(t.muted)
                    .tooltip("Send max 5 redacted rows + schema to active Agent")
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click((_e, cx) => this.handleSendToAgent(true, cx))
                    .child("Masked Sample")
                )
              )
          )
      );
  }

  renderRecordDetail(t) {
    if (this.selectedRowIdx === null || !this.queryResult?.columns?.length) return null;
    const row = this.queryResult.rows?.[this.selectedRowIdx];
    if (!row) return null;
    const cols = this.queryResult.columns;

    return v_flex()
      .mx(10)
      .mb(6)
      .p(8)
      .gap(4)
      .rounded(8)
      .bg(t.popover ?? t.selected)
      .border(1)
      .border_color(t.border)
      .max_h(160)
      .overflow_y_scrollbar()
      .flex_none()
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().text_size(10.5).font_semibold().text_color(t.accent ?? t.foreground).child(`Row #${this.selectedRowIdx + 1}`))
          .child(
            div()
              .id("db-row-close")
              .px(5)
              .cursor_pointer()
              .text_size(10.5)
              .text_color(t.muted)
              .on_click((_e, cx) => {
                this.selectedRowIdx = null;
                cx.notify();
              })
              .child("Close")
          )
      )
      .children(
        cols.map((col, i) => {
          const raw = row[i];
          const masked = this.maskSecrets && isSensitiveColumn(col);
          const display = masked ? maskCellValue(raw) : raw === null || raw === undefined ? "NULL" : String(raw);
          return h_flex()
            .gap(8)
            .items_start()
            .child(div().w(110).flex_none().truncate().text_size(10.5).text_color(t.muted).child(col))
            .child(div().min_w(0).flex_1().text_size(10.5).text_color(t.foreground).child(display));
        })
      );
  }

  renderDataTable(t) {
    const res = this.queryResult;
    if (!res) {
      return div().p(14).text_size(11.5).text_color(t.muted).child("Run a query or click a table to preview rows.");
    }
    if (!res.ok) {
      return div().p(12).text_size(11.5).text_color(t.ansi1 ?? "#f38ba8").child(res.error || "Query failed");
    }
    const cols = res.columns || [];
    const rows = res.rows || [];
    if (cols.length === 0) {
      return div()
        .p(14)
        .text_size(11.5)
        .text_color(t.ansi2 ?? t.foreground)
        .child(`Statement executed successfully (${res.affectedRows ?? 0} rows affected · ${res.elapsedMs}ms).`);
    }

    const colW = this.role === "dialog" ? 150 : 124;

    return v_flex()
      .size_full()
      .min_h(0)
      .min_w(0)
      .child(
        div()
          .id("db-result-scroll")
          .flex_1()
          .min_h(0)
          .min_w(0)
          .overflow_scrollbar()
          .child(
            v_flex()
              .min_w(cols.length * colW + 40)
              .child(
                h_flex()
                  .h(26)
                  .bg(t.selected)
                  .border_b(1)
                  .border_color(t.border)
                  .items_center()
                  .child(div().w(36).flex_none().px(6).text_size(10).text_color(t.muted).child("#"))
                  .children(
                    cols.map((col) => {
                      const sens = isSensitiveColumn(col);
                      return div()
                        .w(colW)
                        .flex_none()
                        .px(6)
                        .truncate()
                        .text_size(10.5)
                        .font_semibold()
                        .text_color(sens ? (t.ansi3 ?? "#f9e2af") : t.foreground)
                        .child(sens ? `🔒 ${col}` : col);
                    })
                  )
              )
              .children(
                rows.map((row, rIdx) => {
                  const selected = this.selectedRowIdx === rIdx;
                  return h_flex()
                    .id(`db-row-${rIdx}`)
                    .h(24)
                    .items_center()
                    .cursor_pointer()
                    .border_b(1)
                    .border_color(withAlpha(t.border, "55"))
                    .bg(selected ? t.selected : rIdx % 2 === 1 ? withAlpha(t.hover, "33") : "#00000000")
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      this.selectedRowIdx = selected ? null : rIdx;
                      cx.notify();
                    })
                    .child(div().w(36).flex_none().px(6).text_size(10).text_color(t.muted).child(String(rIdx + 1)))
                    .children(
                      cols.map((col, cIdx) => {
                        const raw = row[cIdx];
                        const masked = this.maskSecrets && isSensitiveColumn(col);
                        const isNull = raw === null || raw === undefined;
                        const text = masked ? maskCellValue(raw) : isNull ? "NULL" : String(raw);
                        return div()
                          .w(colW)
                          .flex_none()
                          .px(6)
                          .truncate()
                          .text_size(11)
                          .text_color(isNull ? t.dim ?? t.muted : masked ? (t.ansi3 ?? "#f9e2af") : t.foreground)
                          .child(text);
                      })
                    );
                })
              )
          )
      )
      .when(this.selectedRowIdx !== null, (el) => el.child(this.renderRecordDetail(t)));
  }

  renderSchemaView(t) {
    if (!this.tableSchema?.columns?.length) {
      return div().p(14).text_size(11.5).text_color(t.muted).child("Select a table to inspect its columns and foreign keys.");
    }
    return v_flex()
      .id("db-schema-scroll")
      .size_full()
      .min_h(0)
      .p(10)
      .gap(4)
      .overflow_y_scrollbar()
      .child(
        div()
          .text_size(11.5)
          .font_semibold()
          .text_color(t.foreground)
          .mb(4)
          .child(`Table: ${this.tableSchema.table}`)
      )
      .children(
        this.tableSchema.columns.map((c) =>
          h_flex()
            .h(24)
            .px(8)
            .gap(6)
            .rounded(5)
            .items_center()
            .bg(withAlpha(t.selected, "55"))
            .child(div().min_w(0).flex_1().truncate().text_size(11).text_color(t.foreground).child(c.name))
            .child(div().text_size(10.5).text_color(t.accent ?? "#89b4fa").flex_none().child(c.type))
            .when(c.pk, (el) => el.child(this.renderBadge("PK", t.ansi3 ?? "#f9e2af", withAlpha(t.ansi3 ?? "#f9e2af", "22"))))
            .when(!c.nullable, (el) => el.child(this.renderBadge("NN", t.muted, withAlpha(t.border, "55"))))
        )
      )
      .when((this.tableSchema.foreignKeys || []).length > 0, (el) =>
        el
          .child(div().text_size(11).font_semibold().text_color(t.muted).mt(8).child("Foreign Keys"))
          .children(
            this.tableSchema.foreignKeys.map((fk) =>
              div()
                .px(8)
                .py(3)
                .text_size(10.5)
                .text_color(t.foreground)
                .child(`${fk.column} → ${fk.refTable}.${fk.refColumn}`)
            )
          )
      );
  }

  renderResultsArea(t) {
    const hasRows = Boolean(this.queryResult?.columns?.length);
    return v_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .child(
        h_flex()
          .h(28)
          .px(10)
          .gap(6)
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(t.border)
          .flex_none()
          .child(
            h_flex()
              .gap(4)
              .children(
                [
                  ["data", "Data"],
                  ["schema", "Schema"],
                ].map(([id, label]) => {
                  const on = this.resultTab === id;
                  return div()
                    .id(`res-tab-${id}`)
                    .px(8)
                    .py(2)
                    .rounded(5)
                    .cursor_pointer()
                    .text_size(11)
                    .bg(on ? t.selected : "#00000000")
                    .text_color(on ? t.foreground : t.muted)
                    .on_click((_e, cx) => {
                      this.resultTab = id;
                      cx.notify();
                    })
                    .child(label);
                })
              )
          )
          .when(hasRows, (el) =>
            el.child(
              h_flex()
                .gap(4)
                .items_center()
                .child(
                  div()
                    .id("db-copy-json")
                    .px(6)
                    .py(2)
                    .rounded(4)
                    .cursor_pointer()
                    .text_size(10)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click((_e, cx) => this.handleCopyResult("json", cx))
                    .child("Copy JSON")
                )
                .child(
                  div()
                    .id("db-copy-md")
                    .px(6)
                    .py(2)
                    .rounded(4)
                    .cursor_pointer()
                    .text_size(10)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click((_e, cx) => this.handleCopyResult("md", cx))
                    .child("Copy MD")
                )
            )
          )
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .min_w(0)
          .child(this.resultTab === "schema" ? this.renderSchemaView(t) : this.renderDataTable(t))
      );
  }

  renderDialogSidebar(t) {
    return v_flex()
      .w(240)
      .flex_none()
      .h_full()
      .min_h(0)
      .border_r(1)
      .border_color(t.border)
      .child(
        h_flex()
          .h(30)
          .px(8)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .flex_none()
          .children(
            [
              ["tables", "Tables"],
              ["connections", "Conns"],
              ["history", "History"],
            ].map(([id, label]) => {
              const on = this.sidebarTab === id;
              return div()
                .id(`sb-${id}`)
                .px(7)
                .py(2)
                .rounded(5)
                .cursor_pointer()
                .text_size(10.5)
                .bg(on ? t.selected : "#00000000")
                .text_color(on ? t.foreground : t.muted)
                .on_click((_e, cx) => {
                  this.sidebarTab = id;
                  cx.notify();
                })
                .child(label);
            })
          )
      )
      .child(
        v_flex()
          .id("db-sb-scroll")
          .flex_1()
          .min_h(0)
          .p(6)
          .gap(3)
          .overflow_y_scrollbar()
          .when(this.sidebarTab === "tables", (el) =>
            el.children(
              this.tables.length === 0
                ? [div().p(8).text_size(11).text_color(t.muted).child("No tables loaded.")]
                : this.tables.map((tbl) => {
                    const on = this.selectedTable?.name === tbl.name;
                    return h_flex()
                      .id(`sb-tbl-${tbl.name}`)
                      .h(26)
                      .px(8)
                      .gap(6)
                      .rounded(6)
                      .items_center()
                      .justify_between()
                      .cursor_pointer()
                      .bg(on ? t.selected : "#00000000")
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => this.handleSelectTable(tbl, { preview: true }, cx))
                      .child(div().min_w(0).flex_1().truncate().text_size(11).text_color(on ? t.foreground : t.muted).child(tbl.name))
                      .child(div().text_size(9.5).text_color(t.dim ?? t.muted).flex_none().child(tbl.type));
                  })
            )
          )
          .when(this.sidebarTab === "connections", (el) =>
            el.children(
              this.connections.map((c) => {
                const ec = engineColors(t, c.engine);
                const on = c.id === this.activeConnId;
                return h_flex()
                  .id(`sb-conn-${c.id}`)
                  .h(28)
                  .px(8)
                  .gap(6)
                  .rounded(6)
                  .items_center()
                  .cursor_pointer()
                  .bg(on ? t.selected : "#00000000")
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.handleSelectConnection(c.id, cx))
                  .child(this.renderBadge(engineLabel(c.engine), ec.fg, ec.bg))
                  .child(div().min_w(0).flex_1().truncate().text_size(11).text_color(t.foreground).child(c.name));
              })
            )
          )
          .when(this.sidebarTab === "history", (el) =>
            el.children(
              this.history.length === 0
                ? [div().p(8).text_size(11).text_color(t.muted).child("No query history yet.")]
                : this.history.map((h) =>
                    v_flex()
                      .id(`sb-hist-${h.id}`)
                      .p(6)
                      .gap(2)
                      .rounded(6)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => {
                        this.sqlEditor.set_value(h.sql);
                        cx.notify();
                      })
                      .child(div().truncate().text_size(10.5).text_color(t.foreground).child(h.sql.replace(/\s+/g, " ")))
                      .child(div().text_size(9.5).text_color(t.muted).child(`${h.connName} · ${h.rowCount}r · ${h.elapsedMs}ms`))
                  )
            )
          )
      );
  }

  renderFooter(t) {
    const toneColor =
      this.feedbackTone === "ok"
        ? (t.ansi2 ?? t.working ?? "#a6e3a1")
        : this.feedbackTone === "warn"
        ? (t.ansi3 ?? t.blocked ?? "#f9e2af")
        : this.feedbackTone === "error"
        ? (t.ansi1 ?? "#f38ba8")
        : t.muted;

    return h_flex()
      .h(24)
      .px(10)
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color(t.border)
      .flex_none()
      .child(div().min_w(0).flex_1().truncate().text_size(10.5).text_color(toneColor).child(this.feedbackMsg || "Ready · Keychain + RO Safe Mode"))
      .child(div().text_size(10).text_color(t.dim ?? t.muted).flex_none().child("Ctrl+B D"));
  }

  render() {
    const t = theme();
    const active = this.getActiveConnection();
    const isDialog = this.role === "dialog";

    const mainWorkArea = v_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .when(this.role !== "dialog" && this.tables.length > 0, (el) => el.child(this.renderQuickTablesStrip(t)))
      .child(this.renderSqlSection(t))
      .when(Boolean(this.pendingConfirm), (el) => el.child(this.renderDestructiveBanner(t)))
      .child(this.renderResultsArea(t));

    return v_flex()
      .id(isDialog ? "db-workbench-dialog" : "db-workbench-panel")
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape" && isDialog) this.close();
      })
      .size_full()
      .min_h(0)
      .min_w(0)
      .bg(isDialog ? (t.popover ?? t.background) : "#00000000")
      .when(isDialog, (el) => el.rounded(12).border(1).border_color(t.border))
      .child(this.renderHeader(t, active))
      .when(this.showConnPicker, (el) => el.child(this.renderConnPicker(t)))
      .when(Boolean(this.showConnForm && this.editingConn), (el) => el.child(this.renderConnForm(t)))
      .child(
        isDialog
          ? h_flex().flex_1().min_h(0).min_w(0).child(this.renderDialogSidebar(t)).child(mainWorkArea)
          : mainWorkArea
      )
      .child(this.renderFooter(t));
  }
}
