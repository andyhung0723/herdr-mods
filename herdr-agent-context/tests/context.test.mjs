import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import vm from "node:vm";

const rootDir = path.resolve(import.meta.dirname, "..");
const modDir = path.resolve(rootDir, "mods/enhanced-agent-context");
const collectorPy = path.resolve(modDir, "collector.py");

function homeWithContext() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-context-home-"));
  const files = {
    ".claude/CLAUDE.md": "# Rules\nBe terse.\n",
    ".claude/skills/demo/SKILL.md": "---\nname: demo\ndescription: A demo skill\n---\n",
    ".claude.json": JSON.stringify({ mcpServers: { docs: { command: "npx", args: ["-y", "docs-mcp"] } } }),
    ".codex/AGENTS.md": "# Codex rules\n",
    ".codex/config.toml": '[mcp_servers.search]\ncommand = "npx"\nargs = ["-y", "search-mcp"]\n',
  };
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    fs.writeFileSync(path.join(home, name), text);
  }
  return home;
}

const collect = (...args) =>
  execFileSync("python3", [collectorPy, "--cwd", rootDir, ...args], {
    encoding: "utf-8",
    env: { ...process.env, HOME: homeWithContext() },
  });

test("enhanced-agent-context - file structure exists", () => {
  assert.equal(fs.existsSync(path.resolve(modDir, "main.js")), true, "main.js exists");
  assert.equal(fs.existsSync(path.resolve(modDir, "collector.js")), true, "collector.js exists");
  assert.equal(fs.existsSync(collectorPy), true, "collector.py exists");
  assert.equal(fs.existsSync(path.resolve(modDir, "mod.json")), true, "mod.json exists");

  const modJson = JSON.parse(fs.readFileSync(path.resolve(modDir, "mod.json"), "utf-8"));
  assert.equal(modJson.place, "panel");
  assert.equal(modJson.title, "Agent Context");
});

test("enhanced-agent-context - collector.py outputs valid JSON schema", () => {
  const stdout = collect();
  assert.ok(stdout.length > 0, "collector output is not empty");

  const data = JSON.parse(stdout);
  assert.ok(data.cwd, "data contains cwd");
  assert.ok(Array.isArray(data.rules), "rules is an array");
  assert.ok(Array.isArray(data.skills), "skills is an array");
  assert.ok(Array.isArray(data.connectors), "connectors is an array");
  assert.ok(Array.isArray(data.plugins), "plugins is an array");
  assert.ok(data.summary, "data contains summary");
  assert.ok(data.models, "data contains models mapping");

  // Rules should detect global or project CLAUDE.md
  assert.ok(data.rules.length > 0, "rules array should have at least 1 rule");
  const claudeRule = data.rules.find((r) => r.name === "CLAUDE.md");
  assert.ok(claudeRule, "CLAUDE.md found in rules");
  assert.ok(claudeRule.lines > 0, "CLAUDE.md has line count");

  // Skills should detect existing skills
  assert.ok(data.skills.length > 0, "skills array should have items");
  const sampleSkill = data.skills[0];
  assert.ok(sampleSkill.name, "skill has name");
  assert.ok(sampleSkill.agent, "skill has agent");

  // Connectors should detect configured MCP servers
  assert.ok(data.connectors.length > 0, "connectors array should have items");
  const sampleConn = data.connectors[0];
  assert.ok(sampleConn.name, "connector has name");
  assert.ok(sampleConn.command, "connector has command");
});

test("enhanced-agent-context - collector.py filters context per active agent", () => {
  for (const agent of ["claude", "codex", "antigravity"]) {
    const stdout = collect("--agent", agent);
    const data = JSON.parse(stdout);
    assert.equal(data.targetAgent, agent);
    for (const r of data.rules) {
      assert.equal(r.agent, agent, `Rule ${r.name} should belong to ${agent}`);
    }
    for (const s of data.skills) {
      assert.equal(s.agent, agent, `Skill ${s.name} should belong to ${agent}`);
    }
    for (const c of data.connectors) {
      assert.equal(c.agent, agent, `Connector ${c.name} should belong to ${agent}`);
    }
  }
});

test("enhanced-agent-context - main.js implements tab views and responsive narrow layout", () => {
  const content = fs.readFileSync(path.resolve(modDir, "main.js"), "utf-8");
  assert.match(content, /export default class EnhancedAgentContext extends View/);
  assert.match(content, /renderOverview/);
  assert.match(content, /renderRules/);
  assert.match(content, /renderSkills/);
  assert.match(content, /renderConnectors/);
  assert.match(content, /Agent Inspector/);

  // Responsive adaptive layout features
  assert.match(content, /getPanelWidth/);
  assert.match(content, /isNarrow/);
  assert.match(content, /isVeryNarrow/);
  assert.match(content, /\.min_w\(0\)/);
  assert.doesNotMatch(content, /overflow_x_scrollbar/);
});

test("context is collected only while the panel is on screen, and again when it comes back", async () => {
  const stack = { type: "stack", active: "context", children: [
    { id: "context", content: { mod: "enhanced-agent-context" } },
    { id: "todo", content: { mod: "todo-list" } },
  ] };
  const windowState = { visible: true };
  let cwd = "/work/one";
  const collected = [];
  const context = vm.createContext({});
  const synthetic = (values) =>
    new vm.SyntheticModule(Object.keys(values), function () {
      for (const [k, v] of Object.entries(values)) this.setExport(k, v);
    }, { context });
  const none = () => [];
  const modules = {
    "gpui-kit": synthetic({ View: class {}, div: none, svg: none }),
    "gpui-base": synthetic({ h_flex: none, v_flex: none, TextView: {} }),
    herdr: synthetic({
      theme: none, run: none, panes: none, agents: none, terminals: none, notify: none, closeOverlay: none,
      home: () => "/home", props: () => ({}), focused: () => ({}),
      spaces: () => [{ active: true, folder: cwd }],
      layout: () => ({ children: [stack] }),
      window: () => windowState,
    }),
    "./collector.js": synthetic({
      fetchAgentContext: async (dir) => (collected.push(dir), {}),
      readRuleContent: none,
    }),
  };
  const mod = new vm.SourceTextModule(fs.readFileSync(path.join(modDir, "main.js"), "utf8"), { context });
  await mod.link((name) => modules[name]);
  await mod.evaluate();

  const timers = [];
  const cx = { timer: { every: (_ms, fn) => timers.push(fn) }, notify() {}, spawn: (fn) => fn(cx), focus_handle: () => ({ focus() {} }) };
  new mod.namespace.default().init({}, cx);
  const collectedAfterTick = async () => {
    collected.length = 0;
    timers.forEach((fn) => fn(cx));
    await new Promise((r) => setTimeout(r, 5));
    return collected.length;
  };

  assert.ok((await collectedAfterTick()) > 0);
  stack.active = "todo";
  cwd = "/work/two";
  assert.equal(await collectedAfterTick(), 0);
  stack.active = "context";
  assert.ok((await collectedAfterTick()) > 0);
  windowState.visible = false;
  assert.equal(await collectedAfterTick(), 0);
});
