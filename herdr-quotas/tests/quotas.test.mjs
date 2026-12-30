import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {
  DAY,
  HOUR,
  MINUTE,
  byId,
  element,
  elements,
  pretendComputer,
  until,
  words,
} from "../../tests/pretend-computer.mjs";

const MOD = new URL("../mods/agent-quotas/", import.meta.url);
const APP_HOME = "/app";
const THEME = {
  surface: "#181825",
  background: "#1e1e2e",
  popover: "#181825",
  border: "#313244",
  foreground: "#cdd6f4",
  muted: "#a6adc8",
  dim: "#6c7086",
  accent: "#89b4fa",
  raised: "#313244",
  hover: "#45475a",
  ansi1: "red",
  ansi2: "green",
  blocked: "yellow",
};

/** The mod as Herdr loads it, on a pretend computer. */
async function openHerdr(t) {
  const computer = pretendComputer(t);
  const herdr = { windowState: { visible: true }, sidebar: 268, ran: [], readFiles: [], overlays: [], shared: {} };
  const api = {
    home: () => computer.home,
    appHome: () => APP_HOME,
    theme: () => THEME,
    props: () => ({}),
    window: () => herdr.windowState,
    layout: () => ({ id: "root", children: [{ id: "work" }, { id: "sidebar", size: { px: herdr.sidebar } }] }),
    exec: (command, args) => (herdr.ran.push([command, ...args]), (herdr.exec ?? computer.exec)(command, args)),
    readTextFile: async (path) => (herdr.readFiles.push(path), computer.read(path)),
    openOverlay: (spec) => `overlay-${herdr.overlays.push(spec)}`,
    closeOverlay: () => {},
    shared: (key) => herdr.shared[key],
    setShared: (key, value) => (herdr.shared[key] = value),
  };

  const context = vm.createContext({ Date: { now: () => Date.now() } });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [name, value] of Object.entries(values)) this.setExport(name, value);
      },
      { context },
    );
  const modules = {
    herdr: synthetic(api),
    "gpui-kit": synthetic({ View: class {}, div: element, image: element, svg: element }),
    "gpui-base": synthetic({ v_flex: () => element(), h_flex: () => element() }),
  };
  const load = async (file) => {
    const module = new vm.SourceTextModule(await readFile(new URL(file, MOD), "utf8"), { context });
    await module.link((name) => modules[name] ?? load(name));
    await module.evaluate();
    return module;
  };
  const View = (await load("main.js")).namespace.default;

  const open = (props) => {
    const view = new View();
    const timers = [];
    const cx = {
      focus_handle: () => ({ focus() {} }),
      spawn: (work) => void work(cx),
      timer: { every: (ms, tick) => timers.push(tick) },
      notify() {},
    };
    view.init(props, cx);
    return {
      view,
      draw: () => view.render(cx),
      words: () => words(view.render(cx)),
      click: (id) => byId(view.render(cx), id).click({}, cx),
      tick: () => timers.forEach((tick) => tick(cx)),
      done: () => view.round,
      card: (folder) => words(byId(view.render(cx), `quota-${folder}`)),
    };
  };
  const opened = async (props) => {
    const it = open(props);
    await it.done();
    return it;
  };
  return {
    computer,
    herdr,
    openDialog: () => opened({ overlay: "o" }),
    openCard: () => opened({ role: "widget" }),
    open,
  };
}

const asked = (herdr) =>
  herdr.ran.filter((command) => command.includes("--ask")).map((command) => command.slice(2).join(" "));

test("there is one card for each Claude and Codex account, two in a row", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [42, 2 * HOUR + 10.5 * MINUTE], week: [18, 6 * DAY + 1.5 * HOUR] });
  computer.claude(".claude-work", { five: [76, 80.5 * MINUTE], week: [61, 2 * DAY + 4.5 * HOUR], at: -8 * MINUTE });
  computer.codex(".codex", { week: [34, 4 * DAY + 3.5 * HOUR], at: -26 * MINUTE });
  computer.codex(".codex-work", { week: [55, DAY + 9.5 * HOUR], plan: "business", at: -5 * HOUR });
  const dialog = await openDialog();

  assert.equal(
    dialog.card(".claude"),
    "Claude Code Just now 5hr Window: 42% used Resets in 2h 10m Week Limit: 18% used Resets in 6d 1h",
  );
  assert.equal(
    dialog.card(".claude-work"),
    "Claude Code work 8m ago 5hr Window: 76% used Resets in 1h 20m Week Limit: 61% used Resets in 2d 4h",
  );
  assert.match(dialog.card(".codex"), /^Codex Plus 26m ago Week Limit: 34% used Resets in 4d 3h /);
  assert.match(dialog.card(".codex-work"), /^Codex work · Business 5h ago Week Limit: 55% used Resets in 1d 9h /);

  const rows = elements(dialog.draw()).filter(
    (seen) => seen.children.filter((c) => /^quota-\./.test(c?.seen?.id)).length === 2,
  );
  assert.deepEqual(
    rows.map((row) => row.children.map((card) => card.seen.id)),
    [
      ["quota-.claude", "quota-.claude-work"],
      ["quota-.codex", "quota-.codex-work"],
    ],
  );
});

test("a third account gets half a row, so all cards of a tool have the same width", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  for (const folder of [".claude", ".claude-a", ".claude-b"]) computer.claude(folder);
  const dialog = await openDialog();
  const row = elements(dialog.draw()).find(
    (seen) => seen.children.some((c) => c?.seen?.id === "quota-.claude-b") && seen.children.length === 2,
  );
  assert.deepEqual(
    row?.children.map((half) => half.seen.calls.w?.[0]),
    ["50%", "50%"],
  );
});

test("the only account has no name on its card", async (t) => {
  const { computer, openDialog, openCard } = await openHerdr(t);
  computer.claude(".claude-work", { five: [1, HOUR] });
  computer.codex(".codex-work", { week: [2, DAY] });
  assert.doesNotMatch((await openDialog()).words(), /work/);
  assert.doesNotMatch((await openCard()).words(), /work/);
});

test("a long account name is cut off and shown in full when pointed at", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.codex(".codex");
  computer.codex(".codex-client-northwind-staging-europe", { week: [7, DAY] });
  const tag = byId((await openDialog()).draw(), "quota-tag-.codex-client-northwind-staging-europe");
  assert.equal(tag.tooltip, "client-northwind-staging-europe · Plus");
  assert.ok(tag.calls.truncate);
});

test("without numbers a card shows a dash and how to get them, not 0% or a guess", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: undefined });
  computer.codex(".codex");
  computer.write(".gemini/antigravity-cli/settings.json", {});
  const dialog = await openDialog();
  assert.equal(
    dialog.card(".claude"),
    "Claude Code No numbers yet 5hr Window: — Week Limit: — " +
      "Open /usage in this account once, or save your status line to keep it live. See the README.",
  );
  assert.equal(
    dialog.card(".codex"),
    "Codex No numbers yet Week Limit: — Today's Token Volume — Today's Active Turns —",
  );
  assert.equal(dialog.card("antigravity"), "Antigravity No numbers yet Today's Steps — Active Sessions —");
  assert.doesNotMatch(dialog.words(), /\d%|PROLITE|Pro\/Team|Personal|Gemini|GPT/);
});

test("a number is not shown after its window has reset", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [76, -3 * HOUR], week: [61, DAY + 5.5 * HOUR], at: -DAY - HOUR });
  computer.codex(".codex", { week: [90, -2 * DAY], at: -5 * DAY });
  const dialog = await openDialog();
  assert.equal(
    dialog.card(".claude"),
    "Claude Code Yesterday 5hr Window: — Reset 3h ago Week Limit: 61% used Resets in 1d 5h",
  );
  assert.match(dialog.card(".codex"), /^Codex Plus 5d ago Week Limit: — Reset 2d ago /);
});

test("a number disappears when its window resets, even when nothing newer was read", async (t) => {
  const { computer, herdr, openDialog, openCard } = await openHerdr(t);
  computer.claude(".claude", { five: [74, HOUR], week: [61, DAY] });
  computer.codex(".codex", { week: [90, HOUR] });
  computer.antigravity();
  const [dialog, card] = [await openDialog(), await openCard()];
  assert.match(dialog.card(".claude"), /74% used/);
  assert.match(card.words(), /5h: 74% .* 12%/);

  herdr.exec = async () => Promise.reject(new Error("can't start"));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 4 * HOUR });
  assert.match(dialog.card(".claude"), /5hr Window: — Reset 3h ago Week Limit: 61% used/);
  assert.match(dialog.card(".codex"), /Week Limit: — Reset 3h ago/);
  assert.match(dialog.card("antigravity"), /Gemini Models ACTIVE 5-Hour Window \(reset \d+m ago\) — Weekly/);
  assert.match(card.words(), /Claude Code Week: 61% Codex — Antigravity Gemini Wk: 8%/);
});

test("a window that never started is over after its length", async (t) => {
  const { computer, herdr, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [0, null], week: [61, DAY] });
  const dialog = await openDialog();
  assert.match(dialog.card(".claude"), /5hr Window: 0% used Week/);
  herdr.exec = async () => Promise.reject(new Error("can't start"));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 6 * HOUR });
  assert.match(dialog.card(".claude"), /5hr Window: — Week Limit: 61% used/);
});

test("extra credit has its own time, because only /usage updates it", async (t) => {
  const { computer, openDialog, openCard } = await openHerdr(t);
  const extra = {
    is_enabled: true,
    used_credits: 1240,
    monthly_limit: 5000,
    utilization: 24.8,
    decimal_places: 2,
    currency: "USD",
  };
  computer.claude(".claude", { five: [97, 40.5 * MINUTE], week: [82, DAY], at: -2 * HOUR, extra });
  assert.match((await openDialog()).card(".claude"), / Extra Credit: \$12\.40 \/ \$50\.00 2h ago$/);
  assert.match((await openCard()).words(), /5h: 97%/);

  computer.claude(".claude", { five: [100, 40.5 * MINUTE], week: [82, DAY], at: -HOUR, extra });
  assert.match((await openCard()).words(), /Credit: \$12\.40 \(25%\)/);

  computer.claude(".claude", { five: [3, HOUR], extra: { ...extra, is_enabled: false } });
  assert.doesNotMatch((await openDialog()).words(), /Credit/);
});

test("the sidebar card has one row for each tool, with the account used last", async (t) => {
  const { computer, openCard } = await openHerdr(t);
  computer.claude(".claude", { five: [42, HOUR], usedAt: -DAY });
  computer.claude(".claude-work", { five: [76, HOUR], usedAt: -MINUTE });
  computer.codex(".codex", { week: [34, DAY], at: -HOUR });
  computer.codex(".codex-work", { week: [55, DAY], at: -DAY });
  computer.antigravity();
  const card = await openCard();
  assert.equal(
    card.words(),
    "Agent Quotas Details ↗ Claude Code · work 5h: 76% Codex Week: 34% Antigravity Gemini 5h: 12% (88% left)",
  );
});

test("the sidebar card shows a dash without numbers and leaves out tools that aren't there", async (t) => {
  const { computer, openCard } = await openHerdr(t);
  computer.claude(".claude");
  assert.equal((await openCard()).words(), "Agent Quotas Details ↗ Claude Code —");
});

test("in a narrow sidebar the card keeps the icons and the percentages, and the rest is in the tooltips", async (t) => {
  const { computer, herdr, openCard } = await openHerdr(t);
  computer.claude(".claude", { five: [42, HOUR] });
  computer.codex(".codex");
  computer.antigravity();
  const card = await openCard();
  const tooltip = (tool) => byId(card.draw(), `quota-row-${tool}`).tooltip;

  herdr.sidebar = 160;
  assert.match(card.words(), /^Agent Quotas Details ↗ Claude Code 5h: 42% Codex — Antigravity Gemini 5h: /);
  herdr.sidebar = 76;
  assert.match(card.words(), /^42% — \d+%$/);
  assert.equal(tooltip("claude"), "Claude Code 5h: 42%");
  assert.match(tooltip("antigravity"), /^Antigravity Gemini 5h: \d+% \(\d+% left\)$/);
});

test("the sidebar card shows the week when the 5 hours are over, and Antigravity's when they are used up", async (t) => {
  const { computer, openCard } = await openHerdr(t);
  computer.claude(".claude", { five: [76, -HOUR], week: [61, DAY], at: -4 * HOUR });
  computer.antigravity({ five: 100 });
  assert.match((await openCard()).words(), /Claude Code Week: 61% Antigravity Gemini Wk: 8% \(92% left\)$/);
});

test("a click on the sidebar card opens the window with the numbers it already has", async (t) => {
  const { computer, herdr, openCard } = await openHerdr(t);
  computer.claude(".claude", { five: [42, HOUR] });
  const card = await openCard();
  card.click("agent-quotas-widget");
  const [{ mod, width, height, props }] = herdr.overlays;
  assert.deepEqual([mod, width, height, props.role], ["agent-quotas", 780, 700, "dialog"]);
  assert.equal(props.initialData.claude[0].windows[0].used, 42);
});

test("Antigravity shows every group of models and marks the active one", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.antigravity();
  const dialog = await openDialog();
  assert.match(
    dialog.card("antigravity"),
    new RegExp(
      "^Antigravity Just now " +
        "Gemini Models ACTIVE 5-Hour Window \\(resets in 3h 5m\\) 12% \\(88% left\\) Weekly Window \\(resets in 5d 2h\\) 8% \\(92% left\\) " +
        "Claude and GPT Models 5-Hour Window \\(resets in 59m\\) 0% \\(100% left\\) Weekly Window \\(resets in 23h 59m\\) 3% \\(97% left\\) " +
        "Today's Steps — Active Sessions —$",
    ),
  );
});

test("other plans, currencies and groups of models", async (t) => {
  const { herdr, openDialog, openCard } = await openHerdr(t);
  const account = { name: "", folder: "/h/.x", folders: ["/h/.x"], at: Date.now(), usedAt: 1 };
  const limit = (minutes, used) => {
    const resetsAt = Date.now() + 90.5 * MINUTE;
    return { minutes, used, resetsAt, endsAt: resetsAt };
  };
  const limits = {
    claude: [
      { ...account, windows: [], extra: { spent: 7.5, limit: null, currency: "EUR", used: null, at: Date.now() } },
    ],
    codex: [
      {
        ...account,
        windows: [limit(180, 5), limit(43200, 6)],
        plan: "free_workspace",
        tokensToday: 1_234_567,
        turnsToday: 0,
      },
    ],
    antigravity: { at: 1, groups: [{ name: "Argon", label: "Argon", active: true, windows: [limit(10080, 40)] }] },
  };
  herdr.exec = async () => ({ code: 0, stdout: JSON.stringify(limits), stderr: "" });
  const all = (await openDialog()).words();
  assert.match(all, /Extra Credit: 7\.50 EUR Just now/);
  assert.match(
    all,
    /Free workspace Just now 3h Limit: 5% used Resets in 1h 30m 30d Limit: 6% used .* Volume 1\.2M Today's Active Turns 0/,
  );
  assert.match(
    (await openCard()).words(),
    /Claude Code Credit: 7\.50 EUR Codex 3h: 5% Antigravity Argon: 40% \(60% left\)$/,
  );
});

test("a computer without any of the tools", async (t) => {
  const { openDialog, openCard } = await openHerdr(t);
  const nothing = "No coding agents found Quotas show up after you use Claude Code, Codex or Antigravity.";
  assert.ok((await openDialog()).words().includes(nothing));
  assert.ok((await openCard()).words().includes("No coding agents found"));
});

test("a reader that fails is not shown as a computer without agents", async (t) => {
  const { herdr, openDialog } = await openHerdr(t);
  herdr.exec = async () => ({ code: 1, stdout: "", stderr: "python3: broken" });
  const dialog = await openDialog();
  assert.match(dialog.words(), /Couldn't read the quotas python3: broken/);
  assert.doesNotMatch(dialog.words(), /No coding agents/);
});

test("a reader that fails once leaves the numbers it had", async (t) => {
  const { computer, herdr, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [42, HOUR] });
  const dialog = await openDialog();
  herdr.exec = async () => Promise.reject(new Error("can't start"));
  dialog.tick();
  await dialog.done();
  assert.match(dialog.card(".claude"), /42% used/);
});

test("opening the window shows what is on disk first, then asks each Codex account once", async (t) => {
  const { computer, herdr, open } = await openHerdr(t);
  computer.codex(".codex", { week: [30, 4 * DAY], at: -HOUR });
  computer.codex(".codex-work", { week: [50, 4 * DAY], at: -HOUR });
  computer.codexAnswers({ ".codex": 34, ".codex-work": 55 }, { resets: 1, waits: true });
  const dialog = open({ overlay: "o" });
  await until(() => dialog.view.data, dialog.words);
  assert.match(dialog.words(), /Refreshing… .*30% used/);

  computer.letAnswer();
  await dialog.done();
  assert.match(dialog.card(".codex"), /Just now Week Limit: 34% used .* ✨ Free Resets: 1 available/);
  assert.match(dialog.card(".codex-work"), /Just now Week Limit: 55% used/);
  assert.match(dialog.words(), /↻ Refresh/);
  assert.deepEqual(computer.started().sort(), ["codex .codex", "codex .codex-work"]);
  assert.deepEqual(asked(herdr), ["--ask codex --now"]);
});

test("Refresh asks Codex and Antigravity right away", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.codex(".codex");
  computer.codexAnswers({ ".codex": 34 });
  computer.antigravity({ five: 12 });
  const dialog = await openDialog();
  assert.deepEqual(computer.started().sort(), ["agy", "codex .codex"]);

  computer.codexAnswers({ ".codex": 36 });
  computer.antigravity({ five: 20 });
  dialog.click("quota-refresh");
  await dialog.done();
  assert.match(dialog.card(".codex"), /36% used/);
  assert.match(dialog.card("antigravity"), /20% \(80% left\)/);
  assert.equal(computer.started().length, 4);
});

test("Codex numbers don't wait for a slow Antigravity", async (t) => {
  const { computer, open } = await openHerdr(t);
  computer.codex(".codex", { week: [30, 4 * DAY], at: -HOUR });
  computer.codexAnswers({ ".codex": 34 });
  computer.antigravity({ waits: true });
  const dialog = open({ overlay: "o" });
  await until(() => /34% used/.test(dialog.words()), dialog.words);
  assert.match(dialog.card("antigravity"), /No numbers yet/);
  computer.letAnswer();
  await dialog.done();
  assert.match(dialog.card("antigravity"), /Just now/);
  assert.match(dialog.card(".codex"), /34% used/);
});

test("Refresh while Antigravity is already being asked doesn't ask it twice", async (t) => {
  const { computer, openDialog, open } = await openHerdr(t);
  await openDialog();
  computer.codex(".codex");
  computer.codexAnswers({ ".codex": 34 });
  computer.antigravity({ waits: true });
  const dialog = open({});
  await until(() => computer.started().includes("agy"), dialog.words);
  dialog.click("quota-refresh");
  computer.letAnswer();
  await dialog.done();
  assert.deepEqual(computer.started(), ["agy", "codex .codex"]);
});

test("closing the window right after opening it asks nothing", async (t) => {
  const { computer, herdr, open } = await openHerdr(t);
  computer.codex(".codex");
  computer.codexAnswers({ ".codex": 34 });
  computer.antigravity();
  const dialog = open({ overlay: "o" });
  await until(() => herdr.ran.length, dialog.words);
  dialog.click("quota-close");
  await dialog.done();
  assert.deepEqual(computer.started(), []);
});

test("closing the window cancels a Refresh that hasn't started", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.codex(".codex");
  computer.codexAnswers({ ".codex": 34 });
  const dialog = await openDialog();
  dialog.tick();
  dialog.click("quota-refresh");
  dialog.click("quota-close");
  await dialog.done();
  assert.deepEqual(computer.started(), ["codex .codex"]);
});

test("Refresh while it is still refreshing starts nothing more", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.codex(".codex");
  computer.codexAnswers({ ".codex": 34 });
  const dialog = await openDialog();
  dialog.click("quota-refresh");
  dialog.click("quota-refresh");
  await dialog.done();
  assert.equal(computer.started().length, 2);
});

test("Refresh during a quiet update still asks, after that update", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.codex(".codex");
  computer.codexAnswers({ ".codex": 34 });
  const dialog = await openDialog();
  computer.codexAnswers({ ".codex": 40 });
  dialog.tick();
  assert.match(dialog.words(), /↻ Refresh/);
  dialog.click("quota-refresh");
  await dialog.done();
  assert.match(dialog.card(".codex"), /40% used/);
});

test("left alone, it never starts Codex and asks Antigravity once in 5 minutes", async (t) => {
  const { computer, openCard, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [1, HOUR] });
  computer.codex(".codex", { week: [30, DAY] });
  computer.codexAnswers({ ".codex": 34 });
  computer.antigravity();
  const card = await openCard();
  for (let ticks = 0; ticks < 5; ticks++) {
    card.tick();
    await card.done();
  }
  assert.deepEqual(computer.started(), ["agy"]);

  const dialog = await openDialog();
  for (let ticks = 0; ticks < 5; ticks++) {
    dialog.tick();
    await dialog.done();
  }
  assert.deepEqual(computer.started(), ["agy", "codex .codex"]);
});

test("numbers change by themselves while the window is open", async (t) => {
  const { computer, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [10, HOUR], at: -MINUTE });
  const dialog = await openDialog();
  computer.statusline({ five: [15, HOUR], week: [20, DAY] });
  dialog.tick();
  await dialog.done();
  assert.match(dialog.card(".claude"), /15% used/);
});

test("quotas are not read while the window is hidden", async (t) => {
  const { herdr, openDialog } = await openHerdr(t);
  const dialog = await openDialog();
  const before = herdr.ran.length;
  herdr.windowState = { visible: false };
  dialog.tick();
  await dialog.done();
  assert.equal(herdr.ran.length, before);
  herdr.windowState = { visible: true };
  dialog.tick();
  await dialog.done();
  assert.equal(herdr.ran.length, before + 1);
});

test("the mod only runs its own copy of agent_limits.py and reads no files itself", async (t) => {
  const { computer, herdr, openDialog } = await openHerdr(t);
  computer.claude(".claude", { five: [1, HOUR] });
  computer.codex(".codex");
  const dialog = await openDialog();
  dialog.click("quota-refresh");
  await dialog.done();
  assert.ok(herdr.ran.length >= 3);
  assert.deepEqual(herdr.readFiles, []);
  for (const [command, script] of herdr.ran) {
    assert.deepEqual([command, script], ["python3", `${APP_HOME}/mods/agent-quotas/agent_limits.py`]);
  }
});
