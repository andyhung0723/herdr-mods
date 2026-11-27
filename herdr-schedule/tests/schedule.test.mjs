import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";

const SCHEDULER_PATH = path.resolve(import.meta.dirname, "../mods/agent-schedule/scheduler.py");
const STORE_PATH = path.resolve(import.meta.dirname, "../mods/agent-schedule/store.js");
const MAIN_PATH = path.resolve(import.meta.dirname, "../mods/agent-schedule/main.js");

async function loadModules({ roleProps = {} } = {}) {
  const files = new Map();
  const makeEl = (tag) => {
    const el = { _tag: tag, _id: null, _children: [] };
    const proxy = new Proxy(el, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "child") return (c) => { if (c != null) target._children.push(c); return proxy; };
        if (prop === "children") return (arr) => { for (const c of arr || []) if (c != null) target._children.push(c); return proxy; };
        if (prop === "when") return (cond, fn) => { if (cond && typeof fn === "function") fn(proxy); return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  const makeInput = (opts = {}) => {
    let val = opts.value ?? "";
    return { value: () => val, set_value: (v) => { val = String(v ?? ""); }, focus: () => {}, on: () => {} };
  };

  const context = vm.createContext({ Date, Math, RegExp, JSON, Map, Set, Array, Object, String, Number, Boolean, Promise });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [k, v] of Object.entries(values)) this.setExport(k, v);
      },
      { context }
    );

  const kit = synthetic({ View: class {}, div: () => makeEl("div"), svg: () => makeEl("svg") });
  const base = synthetic({
    v_flex: () => makeEl("v_flex"),
    h_flex: () => makeEl("h_flex"),
    InputState: { new: makeInput },
    Input: { new: () => makeEl("Input") },
    EditorState: { new: makeInput },
    Editor: { new: () => makeEl("Editor") },
    TextView: { markdown: () => makeEl("TextView") },
  });
  const herdr = synthetic({
    readTextFile: async (p) => files.get(p) ?? null,
    writeTextFile: async (p, content) => { files.set(p, content); },
    exec: async () => ({ code: 0, stdout: '{"ok":true,"daemonLoaded":true,"agents":{}}', stderr: "" }),
    hc: async () => ({ code: 0, stdout: "", stderr: "" }),
    home: () => "/home/user",
    appHome: () => "/home/user/.config/herdr-app",
    focused: () => ({ cwd: "/home/user/proj", terminal: "term-1", tab: "t1", space: "s1" }),
    spaces: () => [{ id: "s1", active: true, name: "Main", tabs: [{ id: "t1", name: "Claude", named: true }] }],
    panes: () => [{ pane: "p1", terminal: "term-1", title: "Claude" }],
    agents: () => [{ address: "term-1", space: "s1", space_name: "Main", tab: "t1", pane: "p1", status: "idle", focused: true }],
    theme: () => ({ foreground: "#fff", muted: "#aaa", dim: "#777", border: "#333", selected: "#222", hover: "#444", input: "#111", popover: "#181825", background: "#11111b", accent: "#89b4fa", ansi1: "#f38ba8", ansi2: "#a6e3a1", ansi3: "#f9e2af" }),
    props: () => roleProps,
    closeOverlay: () => {},
    openOverlay: () => "ov-1",
    setShared: () => {},
    shared: () => null,
    notify: () => {},
  });

  const storeMod = new vm.SourceTextModule(fs.readFileSync(STORE_PATH, "utf-8"), { context });
  await storeMod.link((name) => ({ herdr }[name]));
  await storeMod.evaluate();

  const mainMod = new vm.SourceTextModule(fs.readFileSync(MAIN_PATH, "utf-8"), { context });
  await mainMod.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr, "./store.js": storeMod }[name]));
  await mainMod.evaluate();

  return { store: storeMod.namespace, AgentScheduleView: mainMod.namespace.default, files };
}

test("scheduler.py - cadence evaluation, safe CLI argv, secret redaction, and dry-run", () => {
  const out = execFileSync("python3", [
    "-c",
    `
import datetime, importlib.util, json, sys
spec = importlib.util.spec_from_file_location("sched", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

mon_900 = datetime.datetime(2026, 11, 16, 9, 0, tzinfo=datetime.timezone.utc) # Monday
sat_900 = datetime.datetime(2026, 11, 21, 9, 0, tzinfo=datetime.timezone.utc) # Saturday

assert m.is_task_due({"enabled": True, "cadence": "weekdays", "time": "09:00"}, mon_900) is True
assert m.is_task_due({"enabled": True, "cadence": "weekdays", "time": "09:00"}, sat_900) is False
assert m.is_task_due({"enabled": False, "cadence": "daily", "time": "09:00"}, mon_900) is False
assert m.is_task_due({"enabled": True, "cadence": "manual", "time": "09:00"}, mon_900) is False
assert m.is_task_due({"enabled": True, "cadence": "interval", "intervalMinutes": 30}, mon_900) is True

# Safe argv for all 3 CLIs
claude_argv = m.build_agent_argv("claude", "hi", "safe", "/bin/claude")
assert "--disallowedTools" in claude_argv and "--permission-mode" in claude_argv
assert "--sandbox" in m.build_agent_argv("codex", "hi", "safe", "/bin/codex")
agy_argv = m.build_agent_argv("agy", "hi", "safe", "/bin/agy")
assert "--sandbox" in agy_argv and "--mode" not in agy_argv

# Secret redaction
red = m.redact_secrets("Authorization: Bearer secret_token_1234567890 and sk-ant-abcdefghijklmnop1234")
assert "secret_token_1234567890" not in red
assert "sk-ant-abcdefghijklmnop1234" not in red
print("OK")
`,
    SCHEDULER_PATH,
  ], { encoding: "utf-8" });
  assert.equal(out.trim(), "OK");

  // End-to-end --run-task --dry-run with temp app home
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sched-"));
  try {
    fs.writeFileSync(
      path.join(tmpHome, "agent-schedule.json"),
      JSON.stringify({
        version: 1,
        tasks: [{ id: "t1", name: "Test", agent: "claude", mode: "safe", cadence: "daily", time: "09:00", cwd: tmpHome, prompt: "Hello", enabled: true }],
      })
    );
    const res = JSON.parse(
      execFileSync("python3", [SCHEDULER_PATH, "--home", tmpHome, "--run-task", "t1", "--dry-run"], { encoding: "utf-8" }).trim()
    );
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.ok(res.argv.includes("--permission-mode"));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("store.js & main.js - persists tasks/inbox and renders panel & dialog modes", async () => {
  const { store } = await loadModules();
  const t = store.createEmptyTask(store.TASK_PRESETS[0]);
  assert.equal(t.mode, "safe");
  assert.equal(store.formatCadence(t), "Weekdays 09:00");

  await store.saveTasksStore([t]);
  const loaded = await store.loadTasksStore();
  assert.equal(loaded.tasks.length, 1);
  assert.equal(loaded.tasks[0].name, "Daily Git & PR Digest");

  const cx = { focus_handle: () => ({ focus: () => {} }), timer: { every: () => ({ cancel: () => {} }) }, notify: () => {} };

  const panelMod = await loadModules({ roleProps: {} });
  const panelView = new panelMod.AgentScheduleView();
  panelView.init({}, cx);
  assert.equal(panelView.render()._id, "agent-schedule-panel");

  const dialogMod = await loadModules({ roleProps: { overlay: "agent-schedule" } });
  const dialogView = new dialogMod.AgentScheduleView();
  dialogView.init({}, cx);
  assert.equal(dialogView.render()._id, "agent-schedule-dialog");
});
