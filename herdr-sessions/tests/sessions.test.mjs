import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOD_DIR = path.resolve(__dirname, "../mods/agent-sessions");
const COLLECTOR_PY = path.join(MOD_DIR, "collector.py");
const COLLECTOR_JS = path.join(MOD_DIR, "collector.js");
const MAIN_JS = path.join(MOD_DIR, "main.js");
const INSTALL_PY = path.resolve(__dirname, "../install.py");

function makeNode(tag, value) {
  const node = {
    tag,
    value,
    idValue: null,
    tooltipValue: null,
    childNodes: [],
    handlers: {},
  };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop === "id") return (v) => { target.idValue = v; return proxy; };
      if (prop === "tooltip") return (v) => { target.tooltipValue = v; return proxy; };
      if (prop === "child") return (c) => { if (c !== undefined && c !== null) target.childNodes.push(c); return proxy; };
      if (prop === "children") return (arr) => { for (const c of arr ?? []) if (c !== undefined && c !== null) target.childNodes.push(c); return proxy; };
      if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (prop === "hover") return () => proxy;
      if (prop === "on_click") return (fn) => { target.handlers.click = fn; return proxy; };
      if (prop === "on_mouse_down") return (btn, fn) => { target.handlers[`mouse_${btn}`] = fn; return proxy; };
      if (prop in target) return target[prop];
      return () => proxy;
    },
  });
  return proxy;
}

function findById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.idValue === id) return node;
  for (const child of node.childNodes ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

async function loadModWithMocks(overrides = {}) {
  const runCalls = [];
  const toasts = [];
  const fileStore = new Map(Object.entries(overrides.files ?? {}));
  const sharedStore = new Map(Object.entries(overrides.shared ?? {}));
  const sessionsResponse = overrides.sessionsResponse ?? {
    cwd: "/work/repo",
    scope: "folder",
    provider: "all",
    sessions: [],
  };

  const context = vm.createContext({
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    queueMicrotask,
    setInterval: () => 1,
    clearInterval: () => {},
  });

  const gpuiKit = new vm.SyntheticModule(["View", "div", "image", "svg"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeNode("div"));
    this.setExport("image", (src) => makeNode("image", src));
    this.setExport("svg", (src) => makeNode("svg", src));
  }, { context });

  const gpuiBase = new vm.SyntheticModule(["v_flex", "h_flex", "InputState", "Input"], function () {
    this.setExport("v_flex", () => makeNode("v_flex"));
    this.setExport("h_flex", () => makeNode("h_flex"));
    this.setExport("InputState", {
      new({ value = "" } = {}) {
        let cur = value;
        const listeners = {};
        return {
          value: () => cur,
          setValue: (v) => { cur = v; },
          set_selected_range: () => {},
          focus: () => {},
          on: (evt, fn) => { listeners[evt] = fn; },
          emit: (evt, payload, cx) => listeners[evt]?.(payload, cx),
        };
      },
    });
    this.setExport("Input", { new: (state) => makeNode("Input", state) });
  }, { context });

  const herdrMod = new vm.SyntheticModule(
    ["appHome", "exec", "run", "readTextFile", "writeTextFile", "spaces", "panes", "terminals", "focused", "theme", "layout", "home", "notify", "shared", "setShared", "window"],
    function () {
      this.setExport("appHome", () => "/mock/herdr");
      this.setExport("exec", async (_cmd, args) => {
        if (overrides.onExec) return overrides.onExec(args);
        return { code: 0, stdout: JSON.stringify(sessionsResponse), stderr: "" };
      });
      this.setExport("run", (cmd, args) => { runCalls.push({ cmd, args }); });
      this.setExport("readTextFile", async (p) => (fileStore.has(p) ? fileStore.get(p) : null));
      this.setExport("writeTextFile", async (p, text) => { fileStore.set(p, text); return null; });
      this.setExport("spaces", () => overrides.spaces ?? [{ id: "sp-1", name: "repo", folder: "/work/repo", active: true }]);
      this.setExport("panes", () => overrides.panes ?? []);
      this.setExport("terminals", () => overrides.terminals ?? []);
      this.setExport("focused", () => overrides.focused ?? null);
      this.setExport("theme", () => ({
        foreground: "#fff",
        muted: "#aaa",
        dim: "#777",
        hover: "#222",
        selected: "#333",
        raised: "#1c1c1c",
        border: "#444",
        accent: "#5af",
      }));
      this.setExport("layout", () => overrides.layout ?? {
        id: "root",
        children: [{ id: "sidebar", size: { px: overrides.sidebarPx ?? 276 } }],
      });
      this.setExport("home", () => "/Users/dev");
      this.setExport("window", () => overrides.windowState ?? null);
      this.setExport("notify", (n) => { toasts.push(n); });
      this.setExport("shared", (k) => sharedStore.get(k));
      this.setExport("setShared", (k, v) => sharedStore.set(k, v));
    },
    { context }
  );

  const collectorMod = new vm.SourceTextModule(fs.readFileSync(COLLECTOR_JS, "utf8"), {
    context,
    identifier: "collector.js",
  });
  const mainMod = new vm.SourceTextModule(fs.readFileSync(MAIN_JS, "utf8"), {
    context,
    identifier: "main.js",
  });

  const linker = async (specifier) => {
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    if (specifier === "./collector.js") return collectorMod;
    throw new Error(`Unexpected import: ${specifier}`);
  };

  await gpuiKit.link(linker);
  await gpuiKit.evaluate();
  await gpuiBase.link(linker);
  await gpuiBase.evaluate();
  await herdrMod.link(linker);
  await herdrMod.evaluate();
  await collectorMod.link(linker);
  await collectorMod.evaluate();
  await mainMod.link(linker);
  await mainMod.evaluate();

  return {
    collector: collectorMod.namespace,
    main: mainMod.namespace,
    runCalls,
    toasts,
    sharedStore,
    fileStore,
  };
}

test("collector.py collects Claude, Codex, and Antigravity sessions with folder vs all scope", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sessions-test-"));
  try {
    const repoA = path.join(tmp, "repo-a");
    const repoB = path.join(tmp, "repo-b");
    const repoASub = path.join(repoA, "packages", "web");
    fs.mkdirSync(repoASub, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });

    // 1. Claude fixture
    const claudeDir = path.join(tmp, "claude-projects");
    const encodedA = fs.realpathSync(repoA).replace(/[^A-Za-z0-9-]/g, "-");
    const encodedB = fs.realpathSync(repoB).replace(/[^A-Za-z0-9-]/g, "-");
    fs.mkdirSync(path.join(claudeDir, encodedA), { recursive: true });
    fs.mkdirSync(path.join(claudeDir, encodedB), { recursive: true });

    fs.writeFileSync(
      path.join(claudeDir, encodedA, "claude-a.jsonl"),
      [
        JSON.stringify({ type: "user", cwd: fs.realpathSync(repoA), gitBranch: "main", sessionId: "claude-a", message: { content: "Fix login redirect" } }),
        JSON.stringify({ type: "custom-title", customTitle: "Login Redirect Fix", sessionId: "claude-a" }),
      ].join("\n") + "\n"
    );
    fs.writeFileSync(
      path.join(claudeDir, encodedA, "agent-side.jsonl"),
      JSON.stringify({ type: "user", cwd: fs.realpathSync(repoA), isSidechain: true, sessionId: "agent-side", message: { content: "Subagent work" } }) + "\n"
    );
    fs.writeFileSync(
      path.join(claudeDir, encodedA, "claude-derived.jsonl"),
      [
        JSON.stringify({ type: "derived-from", v: 1, sessionId: "claude-derived", sessions: [{ type: "claude_code_session", id: "claude-a", via: "launch" }] }),
        JSON.stringify({ type: "user", cwd: fs.realpathSync(repoA), sessionId: "claude-derived", message: { content: "Derived child task" } }),
      ].join("\n") + "\n"
    );
    fs.writeFileSync(
      path.join(claudeDir, encodedB, "claude-b.jsonl"),
      JSON.stringify({ type: "user", cwd: fs.realpathSync(repoB), gitBranch: "feat/ui", sessionId: "claude-b", message: { content: "Design dashboard" } }) + "\n"
    );

    // 2. Codex fixture (one top-level + one subagent + one empty session that must be skipped)
    const codexDir = path.join(tmp, "codex-sessions");
    const codexLeaf = path.join(codexDir, "2026", "12", "09");
    fs.mkdirSync(codexLeaf, { recursive: true });
    fs.writeFileSync(
      path.join(codexLeaf, "rollout-2026-12-09T10-00-00-codex-a.jsonl"),
      [
        JSON.stringify({ type: "session_meta", payload: { id: "codex-a", cwd: fs.realpathSync(repoASub), git: { branch: "feat/sub" } } }),
        JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Refactor sidebar layout" } }),
      ].join("\n") + "\n"
    );
    fs.writeFileSync(
      path.join(codexLeaf, "rollout-2026-12-09T10-01-00-sub.jsonl"),
      JSON.stringify({ type: "session_meta", payload: { id: "codex-sub", parent_thread_id: "codex-a", cwd: fs.realpathSync(repoA), source: { subagent: {} } } }) + "\n"
    );
    fs.writeFileSync(
      path.join(codexLeaf, "rollout-2026-12-09T10-02-00-empty.jsonl"),
      JSON.stringify({ type: "session_meta", payload: { id: "codex-empty", cwd: fs.realpathSync(repoA), source: "vscode", thread_source: "user" } }) + "\n"
    );

    // 3. Antigravity SQLite fixture
    const agyDb = path.join(tmp, "conversation_summaries.db");
    execFileSync("python3", [
      "-c",
      `
import sqlite3, json, sys
con = sqlite3.connect(sys.argv[1])
con.execute("""
CREATE TABLE conversation_summaries (
  conversation_id text PRIMARY KEY,
  title text NOT NULL DEFAULT "",
  preview text NOT NULL DEFAULT "",
  last_modified_time datetime NOT NULL,
  workspace_uris text NOT NULL,
  parent_conversation_id text NOT NULL DEFAULT "",
  nesting_depth integer NOT NULL DEFAULT 0,
  killed numeric NOT NULL DEFAULT 0
)
""")
con.execute(
  "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ("agy-a", "Build Sessions Mod", "", "2026-12-09 14:30:00+00:00", json.dumps(["file://" + sys.argv[2]]), "", 0, 0)
)
con.execute(
  "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ("agy-sub", "Subagent Task", "", "2026-12-09 14:31:00+00:00", json.dumps(["file://" + sys.argv[2]]), "agy-a", 1, 0)
)
con.execute(
  "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ("agy-sched", "[Non-interactive Read-Only Scheduled Task: daily]", "", "2026-12-09 14:32:00+00:00", json.dumps(["file://" + sys.argv[2]]), "", 0, 0)
)
con.execute(
  "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ("agy-b", "Repo B Work", "", "2026-12-09 14:00:00+00:00", json.dumps(["file://" + sys.argv[3]]), "", 0, 0)
)
con.commit()
con.close()
`,
      agyDb,
      fs.realpathSync(repoA),
      fs.realpathSync(repoB),
    ]);

    // Folder scope on repoA should include claude-a, codex-a (subdir), agy-a, and exclude repoB / subagents / scheduled noise
    const folderOut = JSON.parse(
      execFileSync("python3", [
        COLLECTOR_PY,
        "--cwd", repoA,
        "--scope", "folder",
        "--claude-dir", claudeDir,
        "--codex-dir", codexDir,
        "--agy-db", agyDb,
      ], { encoding: "utf8" })
    );
    const folderIds = folderOut.sessions.map((s) => s.id).sort();
    assert.deepEqual(folderIds, ["agy-a", "claude-a", "codex-a"]);
    const claudeItem = folderOut.sessions.find((s) => s.id === "claude-a");
    assert.equal(claudeItem.title, "Login Redirect Fix");

    // All scope should include repoB sessions too
    const allOut = JSON.parse(
      execFileSync("python3", [
        COLLECTOR_PY,
        "--cwd", repoA,
        "--scope", "all",
        "--claude-dir", claudeDir,
        "--codex-dir", codexDir,
        "--agy-db", agyDb,
      ], { encoding: "utf8" })
    );
    const allIds = allOut.sessions.map((s) => s.id).sort();
    assert.deepEqual(allIds, ["agy-a", "agy-b", "claude-a", "claude-b", "codex-a"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildResumeArgv and resumeSessionInTab generate correct CLI commands and tab.new calls", async () => {
  const { collector, runCalls } = await loadModWithMocks();

  assert.deepEqual(Array.from(collector.buildResumeArgv({ provider: "claude", id: "c-1" })), ["claude", "--resume", "c-1"]);
  assert.deepEqual(
    Array.from(collector.buildResumeArgv({ provider: "claude", id: "c-w", profile: "work", configDir: "/Users/dev/.claude-work" })),
    ["env", "CLAUDE_CONFIG_DIR=/Users/dev/.claude-work", "CLAUDE_CODE_NO_FLICKER=1", "claude", "--resume", "c-w"]
  );
  assert.deepEqual(Array.from(collector.buildResumeArgv({ provider: "codex", id: "x-2" })), ["codex", "resume", "x-2"]);
  assert.deepEqual(
    Array.from(collector.buildResumeArgv({ provider: "codex", id: "x-w", profile: "work", configDir: "/Users/dev/.codex-work" })),
    ["env", "CODEX_HOME=/Users/dev/.codex-work", "codex", "resume", "x-w"]
  );
  assert.deepEqual(Array.from(collector.buildResumeArgv({ provider: "antigravity", id: "a-3" })), ["agy", "--resume", "a-3"]);
  assert.equal(collector.formatResumeCommand({ provider: "antigravity", id: "a-3" }), "agy --resume a-3");

  const res = collector.resumeSessionInTab(
    { provider: "claude", id: "c-1", title: "Fix auth", cwd: "/work/repo" },
    { spaceId: "sp-1", fallbackFolder: "/work/fallback" }
  );
  assert.equal(res.ok, true);
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].cmd, "tab.new");
  assert.deepEqual(JSON.parse(JSON.stringify(runCalls[0].args)), {
    name: "Fix auth",
    argv: ["claude", "--resume", "c-1"],
    focus: true,
    space: "sp-1",
    folder: "/work/repo",
  });
});

test("AgentSessions renders list, toggles folder/all scope, resumes on click, and supports 48px rail", async () => {
  const sampleSessions = [
    { id: "c-1", provider: "claude", title: "Sidebar refactor", cwd: "/work/repo", branch: "main", updatedMs: Date.now() - 120000 },
    { id: "a-2", provider: "antigravity", title: "Build sessions mod", cwd: "/work/other", branch: "", updatedMs: Date.now() - 3600000 },
  ];

  let execCount = 0;
  const { main, runCalls } = await loadModWithMocks({
    onExec: async () => {
      execCount += 1;
      return {
        code: 0,
        stdout: JSON.stringify({ cwd: "/work/repo", scope: "folder", provider: "all", sessions: sampleSessions }),
        stderr: "",
      };
    },
  });

  const ViewClass = main.default;
  const view = new ViewClass();
  const cx = { notify() {}, write_to_clipboard() {} };
  view.init({}, cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(execCount, 1);

  const tree = view.render(cx);
  assert.ok(findById(tree, "sessions-header"));
  assert.ok(findById(tree, "sessions-scope-toggle"));
  assert.ok(findById(tree, "sessions-filter-claude"));

  // Switching provider filters in memory with zero additional exec calls
  findById(tree, "sessions-filter-claude").handlers.click(null, cx);
  assert.equal(view.provider, "claude");
  assert.equal(execCount, 1);
  assert.equal(view.getVisibleSessions().length, 1);
  assert.equal(view.getVisibleSessions()[0].id, "c-1");

  const row = findById(tree, "sess-claude-c-1");
  assert.ok(row);
  row.handlers.click();
  assert.equal(runCalls.length, 1);
  assert.deepEqual(Array.from(runCalls[0].args.argv), ["claude", "--resume", "c-1"]);

  // Toggle scope to "all"
  const toggleBtn = findById(tree, "sessions-scope-toggle");
  toggleBtn.handlers.click(null, cx);
  assert.equal(view.scope, "all");

  // Collapsed 48px rail mode hides header and renders icon tiles
  const railEnv = await loadModWithMocks({
    sidebarPx: 48,
    sessionsResponse: { cwd: "/work/repo", scope: "folder", provider: "all", sessions: sampleSessions },
  });
  const railView = new railEnv.main.default();
  railView.init({}, cx);
  await new Promise((r) => setTimeout(r, 10));
  const railTree = railView.render(cx);
  assert.equal(findById(railTree, "sessions-header"), null);
  assert.ok(findById(railTree, "sess-claude-c-1"));
});

test("right-click menu supports inline rename, persists alias, uses alias on Resume, and resets name", async () => {
  const sampleSessions = [
    { id: "c-1", provider: "claude", title: "Original Claude Title", cwd: "/work/repo", branch: "main", updatedMs: Date.now() - 60000 },
  ];
  const { main, runCalls, fileStore } = await loadModWithMocks({
    sessionsResponse: { cwd: "/work/repo", scope: "folder", provider: "all", sessions: sampleSessions },
  });

  const view = new main.default();
  const cx = { notify() {}, write_to_clipboard() {}, stop_propagation() {}, timer: { after: (_ms, fn) => fn() } };
  view.init({}, cx);
  await new Promise((r) => setTimeout(r, 10));

  // Right-click opens action bar
  let tree = view.render(cx);
  findById(tree, "sess-claude-c-1").handlers.mouse_right(null, cx);
  tree = view.render(cx);
  assert.ok(findById(tree, "sess-menu-claude-c-1"));
  assert.ok(findById(tree, "sess-act-rename"));
  assert.equal(findById(tree, "sess-act-reset"), null);

  // Click Rename -> enters inline input -> submit new name
  findById(tree, "sess-act-rename").handlers.click(null, cx);
  assert.ok(view.renameInput);
  view.renameInput.setValue("Custom Auth Fix");
  await view.submitRename(cx);

  const saved = JSON.parse(fileStore.get("/mock/herdr/session-names.json"));
  assert.equal(saved["claude:c-1"], "Custom Auth Fix");

  // Resume uses custom name as tab name
  tree = view.render(cx);
  findById(tree, "sess-claude-c-1").handlers.click();
  assert.equal(runCalls[0].args.name, "Custom Auth Fix");

  // Re-open menu now shows Reset button and restores original title
  findById(tree, "sess-claude-c-1").handlers.mouse_right(null, cx);
  tree = view.render(cx);
  assert.ok(findById(tree, "sess-act-reset"));
  await view.resetRename(sampleSessions[0], cx);
  const afterReset = JSON.parse(fileStore.get("/mock/herdr/session-names.json"));
  assert.equal(afterReset["claude:c-1"], undefined);
});

test("resolveActiveWorkspace prefers focused cwd and pane cwd over space initial folder", async () => {
  const env1 = await loadModWithMocks({
    spaces: [{ id: "sp-1", name: "playground", folder: "/work/sample-app", active: true }],
    focused: { space: "sp-1", tab: "tb-1", pane: "p-1", cwd: "/work/herdr-mods" },
    panes: [{ pane: "p-1", tab: "tb-1", focused: true, cwd: "/work/herdr-mods" }],
  });
  assert.equal(env1.main.resolveActiveWorkspace().folder, "/work/herdr-mods");

  const env2 = await loadModWithMocks({
    spaces: [{ id: "sp-1", name: "playground", folder: "/work/sample-app", active: true }],
    focused: { space: "sp-1", tab: "tb-1", pane: "p-1", cwd: null },
    panes: [{ pane: "p-1", tab: "tb-1", focused: true, cwd: "/work/from-pane" }],
  });
  assert.equal(env2.main.resolveActiveWorkspace().folder, "/work/from-pane");

  const env3 = await loadModWithMocks({
    spaces: [{ id: "sp-1", name: "playground", folder: "/work/sample-app", active: true }],
    focused: { space: "sp-1", tab: "tb-1", pane: "p-1", terminal: "t63", cwd: null },
    panes: [{ pane: "p-1", tab: "tb-1", terminal: "t63", focused: true, cwd: null }],
    terminals: [
      { address: "t5z", cwd: "/work/wrong" },
      { address: "t63", cwd: "/work/Aor-Console" },
    ],
  });
  assert.equal(env3.main.resolveActiveWorkspace().folder, "/work/Aor-Console");
});

test("install.py injects and removes sessions block cleanly in dry-run and real temp herdr home", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sessions-install-"));
  try {
    const layoutsDir = path.join(tmp, "layouts");
    fs.mkdirSync(layoutsDir, { recursive: true });
    fs.writeFileSync(path.join(tmp, "view.json"), JSON.stringify({ layout: "main-popup" }));
    fs.writeFileSync(
      path.join(layoutsDir, "main-popup.json"),
      JSON.stringify({
        id: "root",
        children: [
          {
            id: "sidebar",
            children: [
              { id: "sidebar-lists", type: "column", children: [{ id: "spaces" }, { id: "agents" }] },
            ],
          },
        ],
      })
    );

    execFileSync("python3", [INSTALL_PY, "--herdr-home", tmp, "--dry-run"], { encoding: "utf8" });
    const afterDry = JSON.parse(fs.readFileSync(path.join(layoutsDir, "main-popup.json"), "utf8"));
    assert.equal(afterDry.children[0].children[0].children.length, 2);

    execFileSync("python3", [INSTALL_PY, "--herdr-home", tmp], { encoding: "utf8" });
    const afterInstall = JSON.parse(fs.readFileSync(path.join(layoutsDir, "main-popup.json"), "utf8"));
    const listChildren = afterInstall.children[0].children[0].children;
    assert.equal(listChildren.length, 3);
    assert.equal(listChildren[2].id, "sessions");
    assert.equal(listChildren[2].content.mod, "agent-sessions");
    assert.ok(fs.existsSync(path.join(tmp, "mods", "agent-sessions", "main.js")));

    execFileSync("python3", [INSTALL_PY, "--herdr-home", tmp, "--uninstall"], { encoding: "utf8" });
    const afterUninstall = JSON.parse(fs.readFileSync(path.join(layoutsDir, "main-popup.json"), "utf8"));
    assert.equal(afterUninstall.children[0].children[0].children.length, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("copy and failed resume show a toast Herdr can display", async () => {
  const session = { id: "c-1", provider: "claude", title: "T", cwd: "/work/repo", branch: "main", updatedMs: Date.now() };
  const { main, toasts } = await loadModWithMocks({
    sessionsResponse: { cwd: "/work/repo", scope: "folder", provider: "all", sessions: [session] },
  });
  const view = new main.default();
  const cx = { notify() {}, write_to_clipboard() {} };
  view.init({}, cx);

  view.handleCopyCommand(session, cx);
  view.handleResume({ ...session, id: "" });

  assert.equal(toasts[0].body, "claude --resume c-1");
  assert.equal(toasts[1].level, "error");
  assert.ok(toasts.every((n) => typeof n.title === "string" && n.title));
});

test("sessions are not rescanned while the window is hidden", async () => {
  let scans = 0;
  const windowState = { visible: false };
  const { main } = await loadModWithMocks({
    windowState,
    onExec: async () => {
      scans++;
      return { code: 0, stdout: JSON.stringify({ sessions: [] }), stderr: "" };
    },
  });
  let tick;
  const cx = { notify() {}, timer: { every: (_ms, fn) => (tick = fn) } };
  new main.default().init({}, cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(scans, 1);

  tick(cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(scans, 1);
  windowState.visible = true;
  tick(cx);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(scans, 2);
});
