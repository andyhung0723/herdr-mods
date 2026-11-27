// Agent Scheduled Tasks & Inbox mod for Herdr.
// Supports Right-Side Panel mode (440px) and Wide Popup Workbench (1040x700, Ctrl+B k).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, EditorState, Editor, TextView } from "gpui-base";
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
  AGENT_ENGINES,
  PERMISSION_MODES,
  CADENCES,
  WEEKDAYS,
  TASK_PRESETS,
  SHARED_STORE_VERSION_KEY,
  createEmptyTask,
  sanitizeTask,
  formatCadence,
  formatRelativeTime,
  loadTasksStore,
  saveTasksStore,
  loadInboxStore,
  saveInboxStore,
  checkSchedulerStatus,
  runTaskNow,
  buildFollowUpPrompt,
  resolveAvailableAgents,
  sendPromptToAgent,
  copyTextToClipboard,
} from "./store.js";

const MOD = "agent-schedule";
const OVERLAY_KEY = "agent-schedule.open-overlay";

const ICON_CLOCK = `mods/${MOD}/schedule.svg`;
const ICON_INBOX = `mods/${MOD}/inbox.svg`;
const ICON_PLAY = `mods/${MOD}/play.svg`;
const ICON_PLUS = `mods/${MOD}/plus.svg`;
const ICON_TRASH = `mods/${MOD}/trash.svg`;
const ICON_COPY = `mods/${MOD}/copy.svg`;
const ICON_EXTERNAL = `mods/${MOD}/external-link.svg`;
const ICON_SEND = `mods/${MOD}/send.svg`;
const ICON_REFRESH = `mods/${MOD}/refresh.svg`;
const ICON_X = `mods/${MOD}/x.svg`;
const ICON_LOCK = `mods/${MOD}/lock.svg`;
const ICON_UNLOCK = `mods/${MOD}/unlock.svg`;

function withAlpha(hex, alphaHex = "22") {
  if (typeof hex !== "string" || !hex.startsWith("#")) return `#3b82f6${alphaHex}`;
  return hex.slice(0, 7) + alphaHex;
}

function agentBadgeColors(t, agent) {
  if (agent === "claude") {
    const fg = t.ansi3 ?? "#f9e2af";
    return { fg, bg: withAlpha(fg, "22") };
  }
  if (agent === "codex") {
    const fg = t.ansi2 ?? "#a6e3a1";
    return { fg, bg: withAlpha(fg, "22") };
  }
  const fg = t.accent ?? "#89b4fa";
  return { fg, bg: withAlpha(fg, "22") };
}

function safeNotify(payload) {
  try {
    if (typeof notify === "function") notify(payload);
  } catch {}
}

export default class AgentScheduleView extends View {
  init(initialProps, cx) {
    const runtimeProps = typeof props === "function" ? props() : {};
    const p = { ...(runtimeProps || {}), ...(initialProps || {}) };
    this.overlayId = p.overlay ?? null;
    this.role = p.role ?? (this.overlayId ? "dialog" : "panel");
    this.asyncCx = cx;

    this.tasks = [];
    this.runs = [];
    this.tasksExpectedRaw = null;
    this.inboxExpectedRaw = null;
    this.lastInboxUpdatedAt = 0;
    this.lastStoreVersion = shared(SHARED_STORE_VERSION_KEY) ?? null;
    this.daemonStatus = { ok: false, daemonLoaded: false, agents: {} };

    this.activeTab = "inbox"; // inbox | tasks
    this.inboxFilter = "all"; // all | unread | failed
    this.reportMode = "markdown"; // markdown | raw
    this.selectedRunId = null;
    this.runningTaskId = null;
    this.showTaskForm = false;
    this.editingTask = null;
    this.feedbackMsg = "";
    this.feedbackTone = "muted";

    const t = typeof theme === "function" ? theme() : {};
    const syntax = {
      keyword: t.ansi5 ?? "#cba6f7",
      string: t.ansi2 ?? "#a6e3a1",
      comment: t.dim ?? "#6c7086",
      function: t.ansi4 ?? "#89b4fa",
      type: t.ansi3 ?? "#f9e2af",
      number: t.ansi1 ?? "#f38ba8",
      constant: t.ansi6 ?? "#94e2d5",
    };

    this.handle = cx.focus_handle();
    this.taskNameInput = InputState.new({ placeholder: "Task name (e.g. Daily PR & Git Digest)" });
    this.taskTimeInput = InputState.new({ placeholder: "HH:MM (e.g. 09:00)" });
    this.taskIntervalInput = InputState.new({ placeholder: "Minutes (e.g. 60)" });
    this.taskCwdInput = InputState.new({ placeholder: "/path/to/project" });
    this.taskPromptEditor = EditorState.new({
      language: "markdown",
      value: "",
      font_size: 11.5,
      line_numbers: false,
      soft_wrap: true,
      syntax,
    });
    this.reportViewer = EditorState.new({
      language: "markdown",
      value: "",
      font_size: 11.5,
      line_numbers: false,
      readonly: true,
      soft_wrap: true,
      syntax,
    });

    if (this.role === "dialog") {
      this.handle.focus();
    }

    this.reloadAll(cx, { checkDaemon: true });

    // Poll inbox every 4s so background launchd runs appear live & trigger Herdr toast
    cx.timer?.every?.(4000, (tcx) => {
      this.pollInbox(tcx);
    });
  }

  setFeedback(msg, tone = "muted") {
    this.feedbackMsg = String(msg || "");
    this.feedbackTone = tone;
  }

  getUnreadCount() {
    return this.runs.filter((r) => r.unread).length;
  }

  getSelectedRun() {
    return this.runs.find((r) => r.id === this.selectedRunId) || null;
  }

  async reloadAll(cx, { checkDaemon = false } = {}) {
    const [tStore, iStore] = await Promise.all([loadTasksStore(), loadInboxStore()]);
    this.tasks = tStore.tasks;
    this.tasksExpectedRaw = tStore.lastExpectedRaw;
    this.runs = iStore.runs;
    this.inboxExpectedRaw = iStore.lastExpectedRaw;
    this.lastInboxUpdatedAt = iStore.updatedAt;
    if (!this.selectedRunId && this.runs.length > 0 && this.role === "dialog") {
      this.selectedRunId = this.runs[0].id;
      this.reportViewer.set_value(this.runs[0].output || "");
    }
    if (checkDaemon) {
      this.daemonStatus = await checkSchedulerStatus();
    }
    (this.asyncCx ?? cx)?.notify?.();
  }

  async pollInbox(cx) {
    const sharedVer = shared(SHARED_STORE_VERSION_KEY);
    if (sharedVer && sharedVer !== this.lastStoreVersion) {
      this.lastStoreVersion = sharedVer;
      await this.reloadAll(cx);
      return;
    }
    const iStore = await loadInboxStore();
    if (iStore.updatedAt && iStore.updatedAt !== this.lastInboxUpdatedAt) {
      const prevTop = this.runs[0]?.id;
      this.runs = iStore.runs;
      this.inboxExpectedRaw = iStore.lastExpectedRaw;
      this.lastInboxUpdatedAt = iStore.updatedAt;
      const newest = this.runs[0];
      if (newest && newest.id !== prevTop && newest.unread) {
        safeNotify({
          title: `Scheduled Task ${newest.ok ? "Done" : "Failed"}`,
          body: `${newest.taskName}: ${newest.summary || ""}`,
        });
      }
      const tStore = await loadTasksStore();
      this.tasks = tStore.tasks;
      this.tasksExpectedRaw = tStore.lastExpectedRaw;
      (this.asyncCx ?? cx)?.notify?.();
    }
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

  // --- Task Actions -------------------------------------------------------

  openTaskForm(task = null, preset = null, cx = null) {
    const draft = task ? sanitizeTask(task) : createEmptyTask(preset);
    this.editingTask = draft;
    this.showTaskForm = true;
    this.activeTab = "tasks";
    this.taskNameInput.set_value(draft.name || "");
    this.taskTimeInput.set_value(draft.time || "09:00");
    this.taskIntervalInput.set_value(String(draft.intervalMinutes || 60));
    this.taskCwdInput.set_value(draft.cwd || "");
    this.taskPromptEditor.set_value(draft.prompt || "");
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleSaveTask(cx) {
    if (!this.editingTask) return;
    const prompt = this.taskPromptEditor.value().trim();
    if (!prompt) {
      this.setFeedback("Task prompt cannot be empty", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }
    const draft = sanitizeTask({
      ...this.editingTask,
      name: this.taskNameInput.value().trim() || this.editingTask.name,
      time: this.taskTimeInput.value().trim() || "09:00",
      intervalMinutes: Number(this.taskIntervalInput.value().trim()) || 60,
      cwd: this.taskCwdInput.value().trim(),
      prompt,
      updatedAt: Date.now(),
    });

    const idx = this.tasks.findIndex((t) => t.id === draft.id);
    this.tasks = idx >= 0 ? this.tasks.map((t, i) => (i === idx ? draft : t)) : [draft, ...this.tasks];
    this.tasksExpectedRaw = await saveTasksStore(this.tasks, this.tasksExpectedRaw);
    this.showTaskForm = false;
    this.editingTask = null;
    this.setFeedback(`Saved "${draft.name}" (${formatCadence(draft)})`, "ok");
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleToggleTask(taskId, cx) {
    this.tasks = this.tasks.map((t) => (t.id === taskId ? { ...t, enabled: !t.enabled } : t));
    this.tasksExpectedRaw = await saveTasksStore(this.tasks, this.tasksExpectedRaw);
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleDeleteTask(taskId, cx) {
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
    this.tasksExpectedRaw = await saveTasksStore(this.tasks, this.tasksExpectedRaw);
    this.showTaskForm = false;
    this.editingTask = null;
    this.setFeedback("Task deleted", "muted");
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleRunTaskNow(task, cx) {
    if (!task || this.runningTaskId) return;
    this.runningTaskId = task.id;
    this.setFeedback(`Running "${task.name}" via ${task.agent}…`, "muted");
    (cx ?? this.asyncCx)?.notify?.();

    const res = await runTaskNow(task.id, task.timeoutSec);
    this.runningTaskId = null;
    await this.reloadAll(cx);
    if (res.ok && res.run) {
      this.selectedRunId = res.run.id;
      this.reportViewer.set_value(res.run.output || "");
      this.activeTab = "inbox";
      this.setFeedback(`Completed "${task.name}" in ${Math.round((res.run.elapsedMs || 0) / 1000)}s`, "ok");
    } else {
      this.setFeedback(res.error || "Task run failed", "error");
    }
    (cx ?? this.asyncCx)?.notify?.();
  }

  // --- Inbox Actions ------------------------------------------------------

  async handleSelectRun(run, cx) {
    if (!run) return;
    this.selectedRunId = run.id;
    this.reportViewer.set_value(run.output || "(no output)");
    if (run.unread) {
      this.runs = this.runs.map((r) => (r.id === run.id ? { ...r, unread: false } : r));
      this.inboxExpectedRaw = await saveInboxStore(this.runs, this.inboxExpectedRaw);
    }
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleMarkAllRead(cx) {
    if (this.getUnreadCount() === 0) return;
    this.runs = this.runs.map((r) => ({ ...r, unread: false }));
    this.inboxExpectedRaw = await saveInboxStore(this.runs, this.inboxExpectedRaw);
    this.setFeedback("Marked all inbox reports as read", "ok");
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleDeleteRun(runId, cx) {
    this.runs = this.runs.filter((r) => r.id !== runId);
    if (this.selectedRunId === runId) {
      this.selectedRunId = null;
      this.reportViewer.set_value("");
    }
    this.inboxExpectedRaw = await saveInboxStore(this.runs, this.inboxExpectedRaw);
    (cx ?? this.asyncCx)?.notify?.();
  }

  async handleSendRunToAgent(run, cx) {
    if (!run) return;
    const { selected } = resolveAvailableAgents();
    if (!selected) {
      this.setFeedback("No active Agent terminal found", "warn");
      (cx ?? this.asyncCx)?.notify?.();
      return;
    }
    const out = await sendPromptToAgent(buildFollowUpPrompt(run), selected.address);
    this.setFeedback(
      out.ok ? `Sent report to ${selected.shortLabel}` : out.error || "Failed to send",
      out.ok ? "ok" : "error"
    );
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

  renderIconBtn(id, icon, tooltip, onClick) {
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
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(svg(icon).size(12).flex_none());
  }

  renderHeader(t) {
    const isDialog = this.role === "dialog";
    const unread = this.getUnreadCount();
    const daemonOk = Boolean(this.daemonStatus?.daemonLoaded);
    const daemonFg = daemonOk ? (t.ansi2 ?? "#a6e3a1") : (t.ansi3 ?? "#f9e2af");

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
          .child(svg(ICON_CLOCK).size(14).text_color(t.accent ?? t.foreground).flex_none())
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child("Scheduler"))
          .child(
            this.renderBadge(
              daemonOk ? "launchd ON" : "launchd OFF",
              daemonFg,
              withAlpha(daemonFg, "22")
            )
          )
      )
      .child(
        h_flex()
          .gap(4)
          .items_center()
          .child(
            div()
              .id("sched-tab-inbox")
              .px(7)
              .py(2)
              .rounded(6)
              .cursor_pointer()
              .text_size(11)
              .bg(this.activeTab === "inbox" ? t.selected : "#00000000")
              .text_color(this.activeTab === "inbox" ? t.foreground : t.muted)
              .on_click((_e, cx) => {
                this.activeTab = "inbox";
                cx.notify();
              })
              .child(unread > 0 ? `Inbox (${unread})` : "Inbox")
          )
          .child(
            div()
              .id("sched-tab-tasks")
              .px(7)
              .py(2)
              .rounded(6)
              .cursor_pointer()
              .text_size(11)
              .bg(this.activeTab === "tasks" ? t.selected : "#00000000")
              .text_color(this.activeTab === "tasks" ? t.foreground : t.muted)
              .on_click((_e, cx) => {
                this.activeTab = "tasks";
                cx.notify();
              })
              .child(`Tasks (${this.tasks.length})`)
          )
          .child(this.renderIconBtn("sched-new", ICON_PLUS, "New Scheduled Task", (_e, cx) => this.openTaskForm(null, null, cx)))
          .child(this.renderIconBtn("sched-refresh", ICON_REFRESH, "Refresh", (_e, cx) => this.reloadAll(cx, { checkDaemon: true })))
          .when(!isDialog, (el) =>
            el.child(this.renderIconBtn("sched-popup", ICON_EXTERNAL, "Open Wide View (Ctrl+B K)", () => this.openWideDialog()))
          )
          .when(isDialog, (el) =>
            el.child(this.renderIconBtn("sched-close", ICON_X, "Close (Esc)", () => this.close()))
          )
      );
  }

  renderTaskForm(t) {
    const task = this.editingTask;
    const isExisting = this.tasks.some((x) => x.id === task.id);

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
          .child(div().text_size(12).font_semibold().text_color(t.foreground).child(isExisting ? "Edit Scheduled Task" : "New Scheduled Task"))
          .child(
            h_flex()
              .gap(4)
              .children(
                AGENT_ENGINES.map((eng) => {
                  const on = task.agent === eng;
                  return div()
                    .id(`sf-eng-${eng}`)
                    .px(7)
                    .py(2)
                    .rounded(5)
                    .cursor_pointer()
                    .text_size(10.5)
                    .bg(on ? t.selected : "#00000000")
                    .border(1)
                    .border_color(on ? (t.accent ?? t.border) : t.border)
                    .text_color(on ? t.foreground : t.muted)
                    .on_click((_e, cx) => {
                      this.editingTask.agent = eng;
                      cx.notify();
                    })
                    .child(eng.toUpperCase());
                })
              )
          )
      )
      .when(!isExisting, (el) =>
        el.child(
          h_flex()
            .gap(4)
            .flex_wrap()
            .items_center()
            .child(div().text_size(10).text_color(t.muted).child("Presets:"))
            .children(
              TASK_PRESETS.map((p) =>
                div()
                  .id(p.id)
                  .px(6)
                  .py(2)
                  .rounded(5)
                  .cursor_pointer()
                  .border(1)
                  .border_color(t.border)
                  .text_size(10)
                  .text_color(t.muted)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => this.openTaskForm(null, p, cx))
                  .child(p.name)
              )
            )
        )
      )
      .child(Input.new(this.taskNameInput).text_size(11.5))
      .child(
        h_flex()
          .gap(4)
          .flex_wrap()
          .items_center()
          .children(
            CADENCES.map((c) => {
              const on = task.cadence === c;
              return div()
                .id(`sf-cad-${c}`)
                .px(7)
                .py(2)
                .rounded(5)
                .cursor_pointer()
                .text_size(10)
                .bg(on ? t.selected : "#00000000")
                .border(1)
                .border_color(on ? (t.accent ?? t.border) : t.border)
                .text_color(on ? t.foreground : t.muted)
                .on_click((_e, cx) => {
                  this.editingTask.cadence = c;
                  cx.notify();
                })
                .child(c);
            })
          )
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .when(task.cadence === "interval", (el) =>
            el.child(v_flex().w(120).gap(2).child(div().text_size(10).text_color(t.muted).child("Every (min)")).child(Input.new(this.taskIntervalInput).text_size(11)))
          )
          .when(task.cadence !== "interval" && task.cadence !== "manual", (el) =>
            el.child(v_flex().w(100).gap(2).child(div().text_size(10).text_color(t.muted).child("Time (HH:MM)")).child(Input.new(this.taskTimeInput).text_size(11)))
          )
          .when(task.cadence === "weekly", (el) =>
            el.child(
              h_flex()
                .gap(3)
                .children(
                  WEEKDAYS.map((d, idx) => {
                    const on = (task.dayOfWeek ?? 0) === idx;
                    return div()
                      .id(`sf-day-${idx}`)
                      .px(5)
                      .py(2)
                      .rounded(4)
                      .cursor_pointer()
                      .text_size(10)
                      .bg(on ? t.selected : "#00000000")
                      .text_color(on ? t.foreground : t.muted)
                      .on_click((_e, cx) => {
                        this.editingTask.dayOfWeek = idx;
                        cx.notify();
                      })
                      .child(d);
                  })
                )
            )
          )
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .children(
                PERMISSION_MODES.map((m) => {
                  const on = task.mode === m;
                  const fg = m === "safe" ? (t.ansi2 ?? "#a6e3a1") : (t.ansi3 ?? "#f9e2af");
                  return h_flex()
                    .id(`sf-mode-${m}`)
                    .px(7)
                    .py(3)
                    .gap(4)
                    .rounded(5)
                    .items_center()
                    .cursor_pointer()
                    .text_size(10)
                    .bg(on ? withAlpha(fg, "22") : "#00000000")
                    .border(1)
                    .border_color(on ? withAlpha(fg, "55") : t.border)
                    .text_color(on ? fg : t.muted)
                    .on_click((_e, cx) => {
                      this.editingTask.mode = m;
                      cx.notify();
                    })
                    .child(svg(m === "safe" ? ICON_LOCK : ICON_UNLOCK).size(10).flex_none())
                    .child(m === "safe" ? "Safe (RO)" : "Standard");
                })
              )
          )
      )
      .child(Input.new(this.taskCwdInput).text_size(11))
      .child(
        div()
          .h(90)
          .w_full()
          .rounded(6)
          .border(1)
          .border_color(t.border)
          .bg(t.input ?? t.background)
          .overflow_hidden()
          .child(Editor.new(this.taskPromptEditor).size_full())
      )
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(
            h_flex()
              .gap(6)
              .child(
                div()
                  .id("sf-save")
                  .px(12)
                  .py(4)
                  .rounded(6)
                  .cursor_pointer()
                  .bg(t.accent ?? "#89b4fa")
                  .text_color("#11111b")
                  .text_size(11)
                  .font_semibold()
                  .on_click((_e, cx) => this.handleSaveTask(cx))
                  .child("Save Task")
              )
              .child(
                div()
                  .id("sf-cancel")
                  .px(8)
                  .py(4)
                  .rounded(6)
                  .cursor_pointer()
                  .text_size(11)
                  .text_color(t.muted)
                  .on_click((_e, cx) => {
                    this.showTaskForm = false;
                    this.editingTask = null;
                    cx.notify();
                  })
                  .child("Cancel")
              )
          )
          .when(isExisting, (el) =>
            el.child(
              this.renderIconBtn("sf-delete", ICON_TRASH, "Delete Task", (_e, cx) => this.handleDeleteTask(task.id, cx))
            )
          )
      );
  }

  renderTasksList(t) {
    if (this.tasks.length === 0) {
      return v_flex()
        .p(16)
        .gap(8)
        .child(div().text_size(12).text_color(t.muted).child("No scheduled tasks yet."))
        .child(
          div()
            .id("sched-empty-new")
            .px(10)
            .py(5)
            .rounded(6)
            .cursor_pointer()
            .w(150)
            .bg(t.selected)
            .border(1)
            .border_color(t.border)
            .text_size(11)
            .text_color(t.foreground)
            .on_click((_e, cx) => this.openTaskForm(null, TASK_PRESETS[0], cx))
            .child("+ Create from Preset")
        );
    }

    return v_flex()
      .id("sched-tasks-scroll")
      .flex_1()
      .min_h(0)
      .p(8)
      .gap(6)
      .overflow_y_scrollbar()
      .children(
        this.tasks.map((task) => {
          const ac = agentBadgeColors(t, task.agent);
          const isRunning = this.runningTaskId === task.id;
          const modeFg = task.mode === "safe" ? (t.ansi2 ?? "#a6e3a1") : (t.ansi3 ?? "#f9e2af");

          return v_flex()
            .id(`task-card-${task.id}`)
            .p(8)
            .gap(5)
            .rounded(8)
            .border(1)
            .border_color(t.border)
            .bg(withAlpha(t.selected, task.enabled ? "66" : "22"))
            .child(
              h_flex()
                .items_center()
                .justify_between()
                .gap(6)
                .child(
                  h_flex()
                    .gap(5)
                    .items_center()
                    .min_w(0)
                    .flex_1()
                    .child(this.renderBadge(task.agent.toUpperCase(), ac.fg, ac.bg))
                    .child(div().min_w(0).flex_1().truncate().text_size(11.5).font_semibold().text_color(task.enabled ? t.foreground : t.muted).child(task.name))
                )
                .child(
                  h_flex()
                    .gap(4)
                    .items_center()
                    .flex_none()
                    .child(
                      div()
                        .id(`toggle-${task.id}`)
                        .px(6)
                        .py(2)
                        .rounded(5)
                        .cursor_pointer()
                        .text_size(10)
                        .bg(task.enabled ? withAlpha(t.ansi2 ?? "#a6e3a1", "22") : "#00000000")
                        .border(1)
                        .border_color(t.border)
                        .text_color(task.enabled ? (t.ansi2 ?? "#a6e3a1") : t.muted)
                        .on_click((_e, cx) => this.handleToggleTask(task.id, cx))
                        .child(task.enabled ? "ON" : "OFF")
                    )
                    .child(
                      h_flex()
                        .id(`run-${task.id}`)
                        .h(22)
                        .px(7)
                        .gap(3)
                        .rounded(5)
                        .items_center()
                        .cursor_pointer()
                        .bg(t.accent ?? "#89b4fa")
                        .text_color("#11111b")
                        .text_size(10)
                        .font_semibold()
                        .on_click((_e, cx) => this.handleRunTaskNow(task, cx))
                        .child(svg(ICON_PLAY).size(10).flex_none())
                        .child(isRunning ? "Running" : "Run")
                    )
                    .child(
                      div()
                        .id(`edit-${task.id}`)
                        .px(6)
                        .py(2)
                        .rounded(5)
                        .cursor_pointer()
                        .text_size(10)
                        .text_color(t.muted)
                        .hover((s) => s.bg(t.hover).text_color(t.foreground))
                        .on_click((_e, cx) => this.openTaskForm(task, null, cx))
                        .child("Edit")
                    )
                )
            )
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(div().text_size(10).text_color(t.muted).child(formatCadence(task)))
                .child(div().text_size(10).text_color(modeFg).child(task.mode === "safe" ? "Safe (RO)" : "Standard"))
                .child(div().text_size(10).text_color(t.dim ?? t.muted).child(`Last: ${formatRelativeTime(task.lastRunAt)}`))
            )
            .when(Boolean(task.lastSummary), (el) =>
              el.child(div().truncate().text_size(10.5).text_color(t.muted).child(task.lastSummary))
            );
        })
      );
  }

  renderInboxList(t) {
    const filtered = this.runs.filter((r) => {
      if (this.inboxFilter === "unread") return r.unread;
      if (this.inboxFilter === "failed") return !r.ok;
      return true;
    });

    return v_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .child(
        h_flex()
          .h(28)
          .px(10)
          .gap(4)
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
                  ["all", "All"],
                  ["unread", "Unread"],
                  ["failed", "Failed"],
                ].map(([id, label]) => {
                  const on = this.inboxFilter === id;
                  return div()
                    .id(`flt-${id}`)
                    .px(7)
                    .py(2)
                    .rounded(5)
                    .cursor_pointer()
                    .text_size(10.5)
                    .bg(on ? t.selected : "#00000000")
                    .text_color(on ? t.foreground : t.muted)
                    .on_click((_e, cx) => {
                      this.inboxFilter = id;
                      cx.notify();
                    })
                    .child(label);
                })
              )
          )
          .when(this.getUnreadCount() > 0, (el) =>
            el.child(
              div()
                .id("sched-mark-all-read")
                .px(6)
                .py(2)
                .rounded(4)
                .cursor_pointer()
                .text_size(10)
                .text_color(t.accent ?? "#89b4fa")
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.handleMarkAllRead(cx))
                .child("Mark all read")
            )
          )
      )
      .child(
        v_flex()
          .id("sched-inbox-scroll")
          .flex_1()
          .min_h(0)
          .p(8)
          .gap(5)
          .overflow_y_scrollbar()
          .children(
            filtered.length === 0
              ? [div().p(12).text_size(11.5).text_color(t.muted).child("Inbox is empty. Run a task or wait for the next schedule.")]
              : filtered.map((run) => {
                  const sel = this.selectedRunId === run.id;
                  const ac = agentBadgeColors(t, run.agent);
                  const stFg = run.ok ? (t.ansi2 ?? "#a6e3a1") : (t.ansi1 ?? "#f38ba8");
                  return v_flex()
                    .id(`run-item-${run.id}`)
                    .p(8)
                    .gap(3)
                    .rounded(7)
                    .cursor_pointer()
                    .border(1)
                    .border_color(sel ? (t.accent ?? t.border) : run.unread ? withAlpha(t.accent ?? "#89b4fa", "55") : t.border)
                    .bg(sel ? t.selected : run.unread ? withAlpha(t.selected, "55") : "#00000000")
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => this.handleSelectRun(run, cx))
                    .child(
                      h_flex()
                        .items_center()
                        .justify_between()
                        .gap(6)
                        .child(
                          h_flex()
                            .gap(5)
                            .items_center()
                            .min_w(0)
                            .flex_1()
                            .child(this.renderBadge(run.ok ? "OK" : "ERR", stFg, withAlpha(stFg, "22")))
                            .child(this.renderBadge(String(run.agent || "claude").toUpperCase(), ac.fg, ac.bg))
                            .child(div().min_w(0).flex_1().truncate().text_size(11.5).font_semibold().text_color(t.foreground).child(run.taskName || "Task"))
                        )
                        .child(div().text_size(10).text_color(t.dim ?? t.muted).flex_none().child(formatRelativeTime(run.finishedAt)))
                    )
                    .child(div().truncate().text_size(10.5).text_color(t.muted).child(run.summary || "(no summary)"));
                })
          )
      );
  }

  renderReportReader(t, run) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .p(10)
      .gap(8)
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(6)
          .child(
            v_flex()
              .min_w(0)
              .flex_1()
              .child(div().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(run.taskName || "Report"))
              .child(div().text_size(10).text_color(t.muted).child(`${run.agent} · ${run.mode} · ${Math.round((run.elapsedMs || 0) / 1000)}s · ${formatRelativeTime(run.finishedAt)}`))
          )
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .child(
                div()
                  .id("run-mode-toggle")
                  .h(24)
                  .px(7)
                  .rounded(6)
                  .cursor_pointer()
                  .border(1)
                  .border_color(t.border)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .tooltip("Switch between Rendered Markdown and Raw Text")
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    this.reportMode = this.reportMode === "markdown" ? "raw" : "markdown";
                    cx.notify();
                  })
                  .child(this.reportMode === "markdown" ? "Raw" : "MD")
              )
              .child(
                h_flex()
                  .id("run-send-agent")
                  .h(24)
                  .px(8)
                  .gap(4)
                  .rounded(6)
                  .items_center()
                  .cursor_pointer()
                  .border(1)
                  .border_color(t.border)
                  .text_size(10.5)
                  .text_color(t.foreground)
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.handleSendRunToAgent(run, cx))
                  .child(svg(ICON_SEND).size(11).flex_none())
                  .child("Follow up → Agent")
              )
              .child(
                this.renderIconBtn("run-copy", ICON_COPY, "Copy Report", async (_e, cx) => {
                  const out = await copyTextToClipboard(run.output || "", cx);
                  this.setFeedback(out.ok ? "Copied report" : out.error, out.ok ? "ok" : "error");
                  cx.notify();
                })
              )
              .child(this.renderIconBtn("run-del", ICON_TRASH, "Delete Report", (_e, cx) => this.handleDeleteRun(run.id, cx)))
              .when(this.role !== "dialog", (el) =>
                el.child(
                  this.renderIconBtn("run-back", ICON_X, "Back to Inbox", (_e, cx) => {
                    this.selectedRunId = null;
                    cx.notify();
                  })
                )
              )
          )
      )
      .child(
        this.reportMode === "raw"
          ? div()
              .flex_1()
              .min_h(0)
              .w_full()
              .rounded(8)
              .border(1)
              .border_color(t.border)
              .bg(t.input ?? t.background)
              .overflow_hidden()
              .child(Editor.new(this.reportViewer).size_full())
          : v_flex()
              .id(`report-md-scroll-${run.id}`)
              .flex_1()
              .min_h(0)
              .min_w(0)
              .w_full()
              .p(12)
              .rounded(8)
              .border(1)
              .border_color(t.border)
              .bg(t.input ?? t.background)
              .overflow_y_scrollbar()
              .child(
                TextView.markdown(`report-md-${run.id}`, run.output || "*No output*")
                  .selectable(true)
                  .scrollable(true)
              )
      );
  }

  renderFooter(t) {
    const toneColor =
      this.feedbackTone === "ok"
        ? (t.ansi2 ?? "#a6e3a1")
        : this.feedbackTone === "warn"
        ? (t.ansi3 ?? "#f9e2af")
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
      .child(div().min_w(0).flex_1().truncate().text_size(10.5).text_color(toneColor).child(this.feedbackMsg || "Ready · Safe Plan/RO default"))
      .child(div().text_size(10).text_color(t.dim ?? t.muted).flex_none().child("Ctrl+B K"));
  }

  render() {
    const t = theme();
    const isDialog = this.role === "dialog";
    const selectedRun = this.getSelectedRun();

    let body;
    if (this.activeTab === "tasks") {
      body = this.renderTasksList(t);
    } else if (isDialog) {
      body = h_flex()
        .flex_1()
        .min_h(0)
        .min_w(0)
        .child(div().w(340).flex_none().h_full().min_h(0).border_r(1).border_color(t.border).child(this.renderInboxList(t)))
        .child(
          selectedRun
            ? this.renderReportReader(t, selectedRun)
            : div().flex_1().p(20).text_size(12).text_color(t.muted).child("Select an inbox report to read its full output.")
        );
    } else {
      body = selectedRun ? this.renderReportReader(t, selectedRun) : this.renderInboxList(t);
    }

    return v_flex()
      .id(isDialog ? "agent-schedule-dialog" : "agent-schedule-panel")
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape" && isDialog) this.close();
      })
      .size_full()
      .min_h(0)
      .min_w(0)
      .bg(isDialog ? (t.popover ?? t.background) : "#00000000")
      .when(isDialog, (el) => el.rounded(12).border(1).border_color(t.border))
      .child(this.renderHeader(t))
      .when(Boolean(this.showTaskForm && this.editingTask), (el) => el.child(this.renderTaskForm(t)))
      .child(body)
      .child(this.renderFooter(t));
  }
}
