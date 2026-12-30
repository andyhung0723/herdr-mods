// Agent Quotas mod for Herdr
// A card in the sidebar and a window with every Claude Code, Codex and Antigravity quota.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, closeOverlay, layout, openOverlay, setShared, shared, window } from "herdr";
import {
  accountSummary,
  age,
  antigravitySummary,
  asOfNow,
  expectedWindows,
  formatTokenCount,
  lastUsed,
  money,
  planName,
  readLimits,
  resetText,
  windowName,
} from "./collector.js";

const OVERLAY_KEY = "agent-quotas.open-overlay";
const NAMES = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };
const REFRESH_EVERY_MS = 20_000;

const EMPTY_TITLE = "No coding agents found";
const EMPTY_HINT = "Quotas show up after you use Claude Code, Codex or Antigravity.";
const READ_ERROR = "Couldn't read the quotas";
const NO_NUMBERS_HINT = "Open /usage in this account once, or save your status line to keep it live. See the README.";

function getBarColor(t, percent) {
  if (percent === null) return t.dim;
  if (percent >= 90) return t.ansi1; // red / warning
  if (percent >= 70) return t.blocked || "#e3814f"; // yellow / warning
  return t.ansi2; // green / normal
}

const find = (node, id) =>
  node?.id === id ? node : ((node?.children ?? []).map((child) => find(child, id)).find(Boolean) ?? null);

// Dragging the sidebar's edge narrows it too, so this goes by its width
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

const icon = (tool, size) => image(`mods/agent-quotas/${tool}.svg`).w(size).h(size).flex_none();

const gauge = (t, size) => svg("mods/agent-quotas/gauge.svg").size(size).flex_none().text_color(t.accent);

function bar(t, percent, height, track) {
  return h_flex()
    .h(height)
    .w_full()
    .rounded(height / 2)
    .bg(track)
    .overflow_hidden()
    .when(percent !== null, (el) =>
      el.child(
        div()
          .h_full()
          .w(`${Math.max(2, Math.min(100, percent))}%`)
          .bg(getBarColor(t, percent))
          .rounded(height / 2),
      ),
    );
}

const line = (left, right) => h_flex().items_center().justify_between().gap(8).child(left).child(right);

const box = (t) => v_flex().p(8).gap(6).rounded(6).bg(t.background);

const label = (t, text, color = t.accent) => div().text_size(11.5).font_semibold().text_color(color).child(text);

function meter(t, limit) {
  const used = limit.used === null ? "—" : `${limit.used}% used`;
  const resets = resetText(limit);
  return box(t)
    .child(
      line(
        h_flex()
          .gap(6)
          .items_center()
          .child(label(t, `${windowName(limit.minutes, "card")}:`))
          .child(div().text_size(12).font_medium().text_color(getBarColor(t, limit.used)).child(used)),
        div()
          .text_size(10.5)
          .text_color(t.dim)
          .when(Boolean(resets), (el) => el.px(5).py(1).rounded(4).bg(t.surface).child(resets)),
      ),
    )
    .child(bar(t, limit.used, 6, t.surface));
}

function metric(t, name, value) {
  return v_flex()
    .flex_1()
    .p(10)
    .rounded(6)
    .bg(t.background)
    .gap(2)
    .child(div().text_size(11).text_color(t.dim).child(name))
    .child(div().text_size(17).font_semibold().text_color(t.foreground).child(value));
}

/** Two in a row. The only one gets the whole row. */
function inPairs(cards, gap) {
  if (cards.length < 2) return cards;
  const rows = [];
  for (let i = 0; i < cards.length; i += 2) {
    const [left, right = div()] = cards.slice(i, i + 2);
    rows.push(h_flex().items_stretch().gap(gap).child(left.w("50%").min_w(0)).child(right.w("50%").min_w(0)));
  }
  return rows;
}

export default class AgentQuotas extends View {
  init(initialProps, cx) {
    const p = initialProps ?? props() ?? {};
    this.overlayId = p.overlay ?? null;
    this.role = p.role ?? "dialog";
    this.data = p.initialData ?? null;
    this.error = null;
    this.asking = false;
    this.round = null;
    this.isClosed = false;

    this.handle = cx.focus_handle();
    if (this.role === "dialog") {
      this.handle.focus();
    }

    // Codex is only asked when someone opens the window or presses Refresh
    this.refresh(cx, this.overlayId ? ["codex"] : []);
    cx.timer.every(REFRESH_EVERY_MS, (cx) => {
      if (window()?.visible !== false) this.refresh(cx);
    });
  }

  /** Quiet unless there is a tool to ask. A press on Refresh waits for a quiet round, and the
   *  next press does nothing until that one is done. */
  refresh(cx, ask = []) {
    if (this.asking || (this.round && !ask.length)) return;
    this.asking = ask.length > 0;
    cx.notify();

    const before = this.round;
    const round = new Promise((done) => {
      cx.spawn(async (cx) => {
        const justAsked = (await before) ?? [];
        const missing = ask.filter((tool) => !justAsked.includes(tool));
        const asked = await this.update(cx, missing);
        if (this.round === round) {
          this.round = null;
          this.asking = false;
        }
        cx.notify();
        done(asked);
      });
    });
    this.round = round;
  }

  /** The tools are asked separately, so that a slow one doesn't hold up the others */
  async update(cx, ask) {
    await this.read(cx);
    if (this.isClosed) return [];
    const answers = ask.map((tool) => this.read(cx, tool, "--now"));
    const isDue = this.data?.antigravity?.due && !ask.includes("antigravity");
    if (isDue) answers.push(this.read(cx, "antigravity"));
    await Promise.all(answers);
    return isDue ? [...ask, "antigravity"] : ask;
  }

  async read(cx, tool, ...options) {
    try {
      const found = await readLimits(...(tool ? ["--ask", tool, ...options] : []));
      this.data = tool && this.data ? { ...this.data, [tool]: found[tool] } : found;
      this.error = null;
    } catch (err) {
      this.error = err.message ?? String(err);
    }
    cx.notify();
  }

  openDetailedDialog() {
    if (this.overlayId) return;
    const existing = shared(OVERLAY_KEY);
    if (existing) {
      closeOverlay(existing);
    }
    const id = openOverlay({
      mod: "agent-quotas",
      kind: "dialog",
      width: 780,
      height: 700,
      props: { role: "dialog", initialData: this.data },
    });
    setShared(OVERLAY_KEY, id);
  }

  close() {
    if (this.overlayId) {
      this.isClosed = true;
      closeOverlay(this.overlayId);
      setShared(OVERLAY_KEY, null);
    }
  }

  // --- Compact card in the sidebar ---
  renderWidget(t) {
    const { claude, codex, antigravity } = asOfNow(this.data ?? { claude: [], codex: [], antigravity: null });
    const isNarrow = narrow();
    const rows = [];
    for (const [tool, accounts] of Object.entries({ claude, codex })) {
      if (!accounts.length) continue;
      const account = lastUsed(accounts);
      const name = accounts.length > 1 ? account.name : "";
      rows.push(this.widgetRow(t, tool, name, accountSummary(account), isNarrow));
    }
    if (antigravity) rows.push(this.widgetRow(t, "antigravity", "", antigravitySummary(antigravity), isNarrow));

    return v_flex()
      .id("agent-quotas-widget")
      .size_full()
      .p(10)
      .gap(6)
      .rounded(8)
      .bg(t.surface)
      .border_1()
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.raised))
      .on_click(() => this.openDetailedDialog())
      .child(
        isNarrow
          ? h_flex().justify_center().child(gauge(t, 14))
          : line(
              h_flex()
                .gap(6)
                .items_center()
                .child(gauge(t, 14))
                .child(div().font_semibold().text_size(11.5).text_color(t.foreground).child("Agent Quotas")),
              div()
                .text_size(10.5)
                .text_color(t.dim)
                .child(this.data || this.error ? "Details ↗" : "Updating…"),
            ),
      )
      .children(rows)
      .when(Boolean(this.data || this.error) && !rows.length && !isNarrow, (el) =>
        el.child(
          div()
            .text_size(11)
            .text_color(t.dim)
            .child(this.data ? EMPTY_TITLE : READ_ERROR),
        ),
      );
  }

  widgetRow(t, tool, account, { text, used }, isNarrow) {
    const name = account ? `${NAMES[tool]} · ${account}` : NAMES[tool];
    const value = isNarrow ? (used === null ? "—" : `${used}%`) : text;
    return v_flex()
      .id(`quota-row-${tool}`)
      .tooltip(`${name} ${text}`)
      .gap(2)
      .child(
        line(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(5)
            .items_center()
            .child(icon(tool, 12))
            .when(!isNarrow, (el) =>
              el.child(div().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(name)),
            ),
          div().flex_none().text_size(10.5).font_medium().text_color(getBarColor(t, used)).child(value),
        ),
      )
      .child(bar(t, used, 4, t.background));
  }

  // --- Window ---
  renderDialog(t) {
    return v_flex()
      .id("agent-quotas-dialog")
      .track_focus(this.handle)
      .w(780)
      .h(700)
      .size_full()
      .bg(t.popover)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .overflow_hidden()
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.overlayId) {
          this.close();
          cx.stop_propagation();
        }
      })
      .child(this.renderHeader(t))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(16).gap(14).children(this.renderCards(t)))
      .child(
        h_flex()
          .h(30)
          .flex_none()
          .px(16)
          .items_center()
          .justify_end()
          .bg(t.surface)
          .border_t(1)
          .border_color(t.border)
          .child(div().text_size(11).text_color(t.dim).child("Press Esc to close")),
      );
  }

  renderHeader(t) {
    const button = (id) =>
      h_flex()
        .id(id)
        .h(26)
        .rounded(5)
        .items_center()
        .justify_center()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover));
    const isRefreshing = this.asking || !(this.data || this.error);

    return h_flex()
      .h(46)
      .flex_none()
      .px(16)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .child(gauge(t, 19))
      .child(div().font_semibold().text_size(14).text_color(t.foreground).child("Coding Agent Quotas & Usage"))
      .child(div().flex_1())
      .child(
        button("quota-refresh")
          .px(8)
          .on_click((_e, cx) => this.refresh(cx, ["codex", "antigravity"]))
          .child(
            div()
              .text_size(12)
              .text_color(t.muted)
              .child(isRefreshing ? "Refreshing…" : "↻ Refresh"),
          ),
      )
      .child(
        button("quota-close")
          .w(26)
          .on_click(() => this.close())
          .child(div().text_size(14).text_color(t.muted).child("✕")),
      );
  }

  renderCards(t) {
    if (!this.data) return this.error ? [this.message(t, READ_ERROR, this.error)] : [];
    const { claude, codex, antigravity } = asOfNow(this.data);
    const cards = [
      ...inPairs(
        claude.map((account) => this.claudeCard(t, account, claude.length > 1)),
        14,
      ),
      ...inPairs(
        codex.map((account) => this.codexCard(t, account, codex.length > 1)),
        14,
      ),
    ];
    if (antigravity) cards.push(this.antigravityCard(t, antigravity));
    return cards.length ? cards : [this.message(t, EMPTY_TITLE, EMPTY_HINT)];
  }

  message(t, title, detail) {
    return v_flex()
      .p(40)
      .gap(6)
      .items_center()
      .child(gauge(t, 24))
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .child(div().text_size(12).text_color(t.dim).child(detail));
  }

  card(t, tool, { id, tag = "", at }) {
    return v_flex()
      .id(`quota-${id}`)
      .p(14)
      .gap(10)
      .rounded(10)
      .bg(t.surface)
      .border_1()
      .border_color(t.border)
      .child(
        line(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(8)
            .items_center()
            .child(icon(tool, 18))
            .child(div().flex_none().font_semibold().text_size(14).text_color(t.foreground).child(NAMES[tool]))
            .when(Boolean(tag), (el) =>
              el.child(
                div()
                  .id(`quota-tag-${id}`)
                  .min_w(0)
                  .truncate()
                  .tooltip(tag)
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .bg(t.raised)
                  .text_size(10.5)
                  .text_color(t.dim)
                  .child(tag),
              ),
            ),
          div().flex_none().text_size(11).text_color(t.dim).child(age(at)),
        ),
      );
  }

  claudeCard(t, account, isNamed) {
    const { folder, name, at, windows, extra } = account;
    return this.card(t, "claude", { id: folder.split("/").pop(), tag: isNamed ? name : "", at })
      .children(expectedWindows("claude", windows).map((limit) => meter(t, limit)))
      .when(!at, (el) => el.child(div().text_size(11).text_color(t.muted).child(NO_NUMBERS_HINT)))
      .when(Boolean(extra), (el) => el.child(this.extraCredit(t, extra)));
  }

  extraCredit(t, { spent, limit, currency, used, at }) {
    const amounts = [spent, limit].filter((amount) => amount !== null).map((amount) => money(amount, currency));
    return box(t)
      .child(
        line(
          h_flex()
            .gap(6)
            .items_center()
            .child(label(t, "Extra Credit:"))
            .child(div().text_size(12).font_medium().text_color(t.foreground).child(amounts.join(" / "))),
          div().text_size(10.5).text_color(t.dim).child(age(at)),
        ),
      )
      .when(used !== null, (el) => el.child(bar(t, used, 6, t.surface)));
  }

  codexCard(t, account, isNamed) {
    const { folder, name, plan, at, windows, resets, tokensToday, turnsToday } = account;
    const tag = [isNamed && name, planName(plan)].filter(Boolean).join(" · ");
    return this.card(t, "codex", { id: folder.split("/").pop(), tag, at })
      .children(expectedWindows("codex", windows).map((limit) => meter(t, limit)))
      .when(resets > 0, (el) =>
        el.child(
          box(t).child(
            line(
              label(t, "✨ Free Resets:", t.ansi2),
              div().text_size(12).font_medium().text_color(t.foreground).child(`${resets} available`),
            ),
          ),
        ),
      )
      .child(
        h_flex()
          .gap(10)
          .child(metric(t, "Today's Token Volume", formatTokenCount(tokensToday)))
          .child(metric(t, "Today's Active Turns", String(turnsToday ?? "—"))),
      );
  }

  antigravityCard(t, { at, groups, stepsToday, sessionsToday }) {
    return this.card(t, "antigravity", { id: "antigravity", at })
      .children(
        inPairs(
          groups.map((group) => this.antigravityGroup(t, group)),
          8,
        ),
      )
      .child(
        h_flex()
          .gap(10)
          .child(metric(t, "Today's Steps", formatTokenCount(stepsToday)))
          .child(metric(t, "Active Sessions", String(sessionsToday ?? "—"))),
      );
  }

  antigravityGroup(t, { name, active, windows }) {
    const row = (limit) => {
      const resets = resetText(limit);
      const used = limit.used === null ? "—" : `${limit.used}% (${100 - limit.used}% left)`;
      return v_flex()
        .gap(3)
        .child(
          line(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(11).text_color(t.foreground).child(windowName(limit.minutes, "group")))
              .when(Boolean(resets), (el) =>
                el.child(div().text_size(10.5).text_color(t.dim).child(`(${resets.toLowerCase()})`)),
              ),
            div().text_size(11).font_semibold().text_color(getBarColor(t, limit.used)).child(used),
          ),
        )
        .child(bar(t, limit.used, 5, t.surface));
    };

    return box(t)
      .border_1()
      .border_color(active ? t.accent : t.border)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            div()
              .text_size(12)
              .font_semibold()
              .text_color(active ? t.accent : t.foreground)
              .child(name),
          )
          .when(active, (el) =>
            el.child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(t.accent)
                .text_size(9.5)
                .font_semibold()
                .text_color(t.accent_foreground)
                .child("ACTIVE"),
            ),
          ),
      )
      .children(windows.map(row));
  }

  render() {
    const t = theme();
    return this.role === "widget" ? this.renderWidget(t) : this.renderDialog(t);
  }
}
