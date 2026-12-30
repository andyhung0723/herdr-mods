import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { DAY, HOUR, MINUTE, pretendComputer } from "../../tests/pretend-computer.mjs";

const MOCK_SONG_ACTIVE = {
  active: true,
  title: "夜に駆ける",
  artist: "YOASOBI",
  playing: true,
  app: "YouTube Music",
  source: "Edge PWA",
};

const MOCK_SONG_INACTIVE = {
  active: false,
  title: "",
  artist: "",
  playing: false,
  app: "YouTube Music",
  source: null,
};

const MOCK_CLAUDE_STATUSLINE = {
  session_id: "test-session",
  effort: { level: "medium" },
  model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
  cost: { total_cost_usd: 12.34 },
  context_window: { used_percentage: 42, total_input_tokens: 420000 },
  rate_limits: {
    five_hour: { used_percentage: 55, resets_at: Math.floor(Date.now() / 1000) + 7200 },
    seven_day: { used_percentage: 18, resets_at: Math.floor(Date.now() / 1000) + 86400 },
  },
};

const quota = (used, resetsIn, minutes) => {
  const resetsAt = Date.now() + resetsIn;
  return { minutes, used, resetsAt, endsAt: resetsAt };
};

const MOCK_LIMITS = {
  claude: [],
  codex: [
    {
      name: "",
      folder: "/Users/dev/.codex",
      folders: ["/Users/dev/.codex"],
      usedAt: 1,
      windows: [quota(36, 10 * HOUR, 10080)],
      model: "gpt-6.1-sol",
      effort: "medium",
      tokensToday: 142000,
    },
  ],
  antigravity: {
    groups: [{ name: "Gemini Models", label: "Gemini", active: true, windows: [quota(15, HOUR, 300), quota(20, DAY, 10080)] }],
    model: "Gemini 3.8 Flash",
    effort: "Medium",
    due: false,
  },
  codexTerminal: null,
};

const STATUSLINE = "/Users/dev/.cache/herdr/claude-statusline.json";
const QUOTA_WINDOW = "mods/agent-quotas/mod.json";

async function harness({
  mockSong = MOCK_SONG_ACTIVE,
  focused = null,
  panes = [],
  terminals = [],
  files = {},
  claudeSubagents = null,
  windowState = { platform: "macos", visible: true },
  limits = MOCK_LIMITS,
  hasQuotaWindow = true,
  computer = null, // reads the numbers for real, instead of `limits`
} = {}) {
  const events = [];
  const renderedElements = [];

  const defaultFiles = {
    [STATUSLINE]: JSON.stringify(MOCK_CLAUDE_STATUSLINE),
    ...(hasQuotaWindow && { [`/Users/dev/.config/herdr-app/${QUOTA_WINDOW}`]: "{}" }),
    ...files,
  };

  const api = {
    home: () => computer?.home ?? "/Users/dev",
    appHome: () => "/Users/dev/.config/herdr-app",
    spaces: () => [{ active: true, machine: "This computer", branch: "main" }],
    agents: () => [{ address: "t1", status: "working" }, { address: "t2", status: "idle" }],
    terminals: () => terminals,
    focused: () => focused,
    panes: () => panes,
    theme: () => ({
      chrome: "#181825",
      border: "#313244",
      muted: "#a6adc8",
      dim: "#6c7086",
      foreground: "#cdd6f4",
      selected: "#313244",
      hover: "#45475a",
      ansi2: "#a6e3a1",
      ansi3: "#f9e2af",
      blocked: "#fab387",
      accent: "#cba6f7",
      surface: "#1e1e2e",
    }),
    run: (act, args) => events.push(["run", act, args]),
    window: () => windowState,
    keys: () => [{ section: "global", action: "app.palette", keys: "cmd-shift-p" }],
    readTextFile: async (path) => {
      if (path in defaultFiles) {
        return defaultFiles[path];
      }
      return computer?.read(path) ?? null;
    },
    exec: async (cmd, args = []) => {
      events.push(["exec", cmd, args]);
      if (cmd === "python3") {
        if (args.includes("--action") && args[args.indexOf("--action") + 1] === "status") {
          return { code: 0, stdout: JSON.stringify(mockSong), stderr: "" };
        }
        if (args.includes("--action") && args[args.indexOf("--action") + 1] === "activate") {
          return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        if (args.includes("--action") && args[args.indexOf("--action") + 1] === "toggle") {
          return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
        }
        if (args[0] === "/Users/dev/.config/herdr-app/mods/enhanced-status/agent_limits.py") {
          return computer ? computer.exec(cmd, args) : { code: 0, stdout: JSON.stringify(limits), stderr: "" };
        }
        if (args[0] && args[0].endsWith("claude_subagents.py") && claudeSubagents) {
          return {
            code: 0,
            stdout: JSON.stringify(claudeSubagents),
            stderr: "",
          };
        }
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  const context = vm.createContext({ Date: { now: () => Date.now() } });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [name, value] of Object.entries(values)) this.setExport(name, value);
      },
      { context }
    );

  const makeElement = (type) => {
    const el = {
      _type: type,
      _id: null,
      _children: [],
      _text: [],
      _tooltip: null,
      _onClick: null,
      _onSizeChange: null,
      _onHover: null,
      _onScrollWheel: null,
      _ml: null,
    };
    const proxy = new Proxy(el, {
      get: (target, prop) => {
        if (prop === "_id") return target._id;
        if (prop === "_children") return target._children;
        if (prop === "_text") return target._text;
        if (prop === "_tooltip") return target._tooltip;
        if (prop === "_onClick") return target._onClick;
        if (prop === "_onSizeChange") return target._onSizeChange;
        if (prop === "_onHover") return target._onHover;
        if (prop === "_onScrollWheel") return target._onScrollWheel;
        if (prop === "_ml") return target._ml;
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "child") return (c) => {
          if (typeof c === "string" || typeof c === "number") target._text.push(String(c));
          else target._children.push(c);
          return proxy;
        };
        if (prop === "children") return (all) => { target._children.push(...all); return proxy; };
        if (prop === "tooltip") return (tip) => { target._tooltip = tip; return proxy; };
        if (prop === "on_click") return (fn) => { target._onClick = fn; return proxy; };
        if (prop === "on_size_change") return (fn) => { target._onSizeChange = fn; return proxy; };
        if (prop === "on_hover") return (fn) => { target._onHover = fn; return proxy; };
        if (prop === "on_scroll_wheel") return (fn) => { target._onScrollWheel = fn; return proxy; };
        if (prop === "ml") return (v) => { target._ml = v; return proxy; };
        if (prop === "when") return (cond, fn) => {
          if (cond && typeof fn === "function") fn(proxy);
          return proxy;
        };
        return () => proxy;
      },
    });
    return proxy;
  };

  const kit = synthetic({
    View: class {},
    div: () => makeElement("div"),
    svg: () => makeElement("svg"),
  });
  const base = synthetic({
    h_flex: () => makeElement("h_flex"),
  });
  const herdr = synthetic(api);

  const collectorCode = await readFile(
    new URL("../mods/enhanced-status/agent-collector.js", import.meta.url),
    "utf8"
  );
  const collector = new vm.SourceTextModule(collectorCode, { context });
  await collector.link((name) => ({ herdr }[name]));
  await collector.evaluate();

  const mainCode = await readFile(
    new URL("../mods/enhanced-status/main.js", import.meta.url),
    "utf8"
  );
  const main = new vm.SourceTextModule(mainCode, { context });
  await main.link((name) => ({
    "gpui-kit": kit,
    "gpui-base": base,
    herdr,
    "./agent-collector.js": collector,
  }[name]));
  await main.evaluate();

  const cx = {
    timer: { every: (ms, fn) => events.push(["timer.every", ms, fn]) },
    notify: () => events.push(["notify"]),
  };

  return {
    View: main.namespace.default,
    collector: collector.namespace,
    cx,
    events,
    setFile: (path, content) => (defaultFiles[path] = content),
  };
}

function findElementById(root, id) {
  if (!root || typeof root !== "object") return null;
  if (root._id === id) return root;
  if (Array.isArray(root._children)) {
    for (const child of root._children) {
      const found = findElementById(child, id);
      if (found) return found;
    }
  }
  return null;
}

function collectAllText(el) {
  if (!el || typeof el !== "object") return [];
  let texts = Array.isArray(el._text) ? [...el._text] : [];
  if (Array.isArray(el._children)) {
    for (const child of el._children) {
      texts.push(...collectAllText(child));
    }
  }
  return texts;
}

test("agent collector detects active Claude pane and renders expanded Claude pill", async () => {
  const { View, cx } = await harness({
    focused: { pane: "p1", terminal: "t1", agent: null, cwd: "/Users/dev/Workspace/project-x" },
    panes: [
      { pane: "p1", app: "claude-code", title: "Claude Code", focused: true, program: { name: "claude" }, branch: "feature-auth" },
    ],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  assert.ok(rendered);

  // Verify Branch on left, and Agent full CWD path on right
  const allTexts = collectAllText(rendered);
  assert.ok(allTexts.some((t) => t.includes("feature-auth")), "Should display git branch feature-auth");

  const agentCwdEl = findElementById(rendered, "agent-cwd");
  assert.ok(agentCwdEl, "Should render agent-cwd badge");
  const cwdTexts = collectAllText(agentCwdEl);
  assert.ok(cwdTexts.some((t) => t.includes("~/Workspace/project-x")), "Should display agent cwd path");
  assert.ok(agentCwdEl._tooltip.includes("/Users/dev/Workspace/project-x"), "Tooltip should contain full path");

  const expandedClaude = findElementById(rendered, "agent-status-claude-expanded");
  assert.ok(expandedClaude, "Should render expanded Claude status pill");
  const claudeTexts = collectAllText(expandedClaude);
  assert.ok(claudeTexts.some((t) => t.includes("Opus 5.5")), "Should display model Opus 5.5");
  assert.ok(claudeTexts.some((t) => t.includes("medium")), "Should display full effort medium");
  assert.ok(claudeTexts.some((t) => t.includes("5h 55%")), "Should display 5h quota");
  assert.ok(claudeTexts.some((t) => t.includes("7d 18%")), "Should display 7d quota for Claude");
  assert.equal(claudeTexts.some((t) => t.includes("$")), false, "Claude should NOT display cost/dollar amount in pill");

  const codexBadge = findElementById(rendered, "agent-badge-codex");
  assert.ok(codexBadge, "Should render compact Codex badge flanking");

  const agyBadge = findElementById(rendered, "agent-badge-antigravity");
  assert.ok(agyBadge, "Should render compact Antigravity badge flanking");
});

test("agent collector detects active Codex pane and renders expanded Codex pill without tok", async () => {
  const { View, cx } = await harness({
    focused: { pane: "p2", terminal: "t2", agent: null },
    panes: [
      { pane: "p2", app: "codex", title: "Codex Session", focused: true, program: { name: "codex" } },
    ],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  assert.ok(rendered);

  const expandedCodex = findElementById(rendered, "agent-status-codex-expanded");
  assert.ok(expandedCodex, "Should render expanded Codex status pill");
  const codexTexts = collectAllText(expandedCodex);
  assert.ok(codexTexts.some((t) => t.includes("gpt-6.1-sol")), "Should display model gpt-6.1-sol");
  assert.ok(codexTexts.some((t) => t.includes("medium")), "Should display full effort medium");
  assert.ok(codexTexts.some((t) => t.includes("7d 36%")), "Should display 7d quota for Codex");
  assert.equal(codexTexts.some((t) => t.includes("tok")), false, "Codex should NOT display tok");

  const claudeBadge = findElementById(rendered, "agent-badge-claude");
  assert.ok(claudeBadge, "Should render compact Claude badge flanking");
});

test("agent collector detects active Antigravity pane and renders expanded Antigravity pill with 7d and without rem/steps", async () => {
  const { View, cx } = await harness({
    focused: { pane: "p3", terminal: "t3", agent: null },
    panes: [
      { pane: "p3", app: "antigravity", title: "agy session", focused: true, program: { name: "agy" } },
    ],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  assert.ok(rendered);

  const expandedAgy = findElementById(rendered, "agent-status-antigravity-expanded");
  assert.ok(expandedAgy, "Should render expanded Antigravity status pill");
  const agyTexts = collectAllText(expandedAgy);
  assert.ok(agyTexts.some((t) => t.includes("Gemini 3.8 Flash")), "Should display Gemini model");
  assert.ok(agyTexts.some((t) => t.includes("medium")), "Should display full effort medium");
  assert.equal(agyTexts.some((t) => t.includes("(Medium)")), false, "AGY should NOT include (Medium) in model name");
  assert.ok(agyTexts.some((t) => t.includes("5h 15%")), "Should display 5h used quota");
  assert.ok(agyTexts.some((t) => t.includes("7d 20%")), "Should display 7d used quota (not wk)");
  assert.equal(agyTexts.some((t) => t.includes("rem")), false, "AGY should NOT display rem text");
  assert.equal(agyTexts.some((t) => t.includes("steps")), false, "AGY should NOT display steps text");

  const codexBadge = findElementById(rendered, "agent-badge-codex");
  assert.ok(codexBadge, "Should render compact Codex badge flanking");
});

test("neutral mode without active agent renders 3 compact badges and does not expand anything", async () => {
  const { View, cx } = await harness({
    focused: { pane: "p0", terminal: "t0", agent: null },
    panes: [
      {
        pane: "p0",
        app: "zsh",
        title: "/Users/dev/Workspace/claude/test-repo", // path mentions claude, but it's a shell!
        focused: true,
        program: { key: "shell", name: "zsh", shell: true },
      },
    ],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  assert.ok(rendered);

  // Assert NO agent is expanded
  assert.equal(findElementById(rendered, "agent-status-claude-expanded"), null);
  assert.equal(findElementById(rendered, "agent-status-codex-expanded"), null);
  assert.equal(findElementById(rendered, "agent-status-antigravity-expanded"), null);
  assert.equal(findElementById(rendered, "agent-cwd"), null, "agent-cwd should not render when no agent is active");

  // Assert all 3 compact badges are rendered
  const claudeBadge = findElementById(rendered, "agent-badge-claude");
  const codexBadge = findElementById(rendered, "agent-badge-codex");
  const agyBadge = findElementById(rendered, "agent-badge-antigravity");

  assert.ok(claudeBadge, "Claude badge should render in neutral mode");
  assert.ok(codexBadge, "Codex badge should render in neutral mode");
  assert.ok(agyBadge, "Antigravity badge should render in neutral mode");
});

test("clicking agent status badge calls mod.open for agent-quotas dashboard", async () => {
  const { View, cx, events } = await harness({
    focused: { pane: "p1", terminal: "t1" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const expandedClaude = findElementById(rendered, "agent-status-claude-expanded");
  assert.ok(expandedClaude);

  expandedClaude._onClick();
  assert.ok(
    events.some((e) => e[0] === "run" && e[1] === "mod.open" && e[2]?.name === "agent-quotas"),
    "Should trigger mod.open for agent-quotas"
  );
});

test("clicking agent-cwd copies full path to clipboard", async () => {
  const copied = [];
  const { View, cx } = await harness({
    focused: { pane: "p1", terminal: "t1", cwd: "/Users/dev/Workspace/project-x" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
  });
  cx.write_to_clipboard = (text) => copied.push(text);

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const agentCwdEl = findElementById(rendered, "agent-cwd");
  assert.ok(agentCwdEl, "Should render agent-cwd");

  agentCwdEl._onClick(null, cx);
  assert.deepEqual(copied, ["/Users/dev/Workspace/project-x"]);
});

test("shrinkPath preserves last 2 segments and contracts leading segments to first letters", async () => {
  const { View, collector, cx } = await harness({
    focused: { pane: "p1", terminal: "t1", cwd: "/Users/dev/Workspace/side-project/herdr-mods" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
  });

  // Direct collector helper assertions
  assert.equal(
    collector.shrinkPath("/Users/dev/Workspace/side-project/herdr-mods", "/Users/dev"),
    "~/W/side-project/herdr-mods"
  );
  assert.equal(
    collector.shrinkPath("/Users/dev/Workspace/acme/code/web-app/pitch/prd", "/Users/dev"),
    "~/W/a/c/w/pitch/prd"
  );
  assert.equal(
    collector.shrinkPath("/Users/dev/Workspace/project-x", "/Users/dev"),
    "~/Workspace/project-x"
  );

  // Render assertion
  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const agentCwdEl = findElementById(rendered, "agent-cwd");
  assert.ok(agentCwdEl);

  const texts = collectAllText(agentCwdEl);
  assert.ok(
    texts.some((t) => t.includes("~/W/side-project/herdr-mods")),
    "Should display shortened path with last 2 segments full"
  );
  assert.ok(
    agentCwdEl._tooltip.includes("/Users/dev/Workspace/side-project/herdr-mods"),
    "Tooltip should always keep unabbreviated path"
  );
});

test("git-branch badge renders on the right with matching style and copies to clipboard on click", async () => {
  const copied = [];
  const { View, cx } = await harness({
    focused: { pane: "p1", terminal: "t1", cwd: "/Users/dev/Workspace/project-x", branch: "feature/unified-status" },
    panes: [{ pane: "p1", app: "claude-code", focused: true, branch: "feature/unified-status" }],
  });
  cx.write_to_clipboard = (text) => copied.push(text);

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const gitBranchEl = findElementById(rendered, "git-branch");
  assert.ok(gitBranchEl, "Should render git-branch badge");

  const branchTexts = collectAllText(gitBranchEl);
  assert.ok(branchTexts.some((t) => t.includes("feature/unified-status")), "Should display git branch");
  assert.ok(gitBranchEl._tooltip.includes("feature/unified-status"), "Tooltip should contain branch name");

  gitBranchEl._onClick(null, cx);
  assert.deepEqual(copied, ["feature/unified-status"]);
});

test("statusbar-agents displays breakdown of running and idle agents with rich model tooltip and triggers agents mod on click", async () => {
  const { View, cx, events } = await harness({
    focused: { pane: "p1", terminal: "t1" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const agentsWidget = findElementById(rendered, "statusbar-agents");
  assert.ok(agentsWidget, "Should render statusbar-agents widget");

  const texts = collectAllText(agentsWidget);
  assert.ok(texts.some((t) => t.includes("1 agent")), "Should display current session agent count");
  assert.ok(texts.some((t) => t.includes("1")), "Should display running agents count");

  assert.ok(agentsWidget._tooltip.includes("目前 Session"), "Tooltip should have current session header");
  assert.ok(agentsWidget._tooltip.includes("running"), "Tooltip should list running status");
  assert.equal(agentsWidget._onClick, null, "Agents widget should not have onClick action");
});

test("statusbar-agents detects Herdr terminal subagents and displays subagents (running / idle) count and tree", async () => {
  const { View, cx } = await harness({
    focused: { pane: "p1", terminal: "t1" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
    terminals: [
      { address: "sub1", parent: "t1", state: "live", status: "working", title: "Codebase Researcher" },
      { address: "sub2", parent: "t1", state: "live", status: "working", title: "Unit Test Runner" },
      { address: "sub3", parent: "t1", state: "live", status: "running", title: "Doc Parser" },
      { address: "sub4", parent: "t1", state: "live", status: "done", title: "Linter" },
      { address: "sub5", parent: "t1", state: "live", status: "idle", title: "Dependency Checker" },
    ],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const agentsWidget = findElementById(rendered, "statusbar-agents");
  assert.ok(agentsWidget, "Should render statusbar-agents widget");

  const texts = collectAllText(agentsWidget);
  assert.ok(texts.some((t) => t.includes("5 subagents")), "Should display 5 subagents");
  assert.ok(texts.some((t) => t.includes("3")), "Should display running count 3");
  assert.ok(texts.some((t) => t.includes("2")), "Should display idle count 2");

  assert.ok(agentsWidget._tooltip.includes("5 subagents"), "Tooltip should include subagents count");
  assert.ok(agentsWidget._tooltip.includes("Codebase Researcher"), "Tooltip should list subagent names");
  assert.ok(agentsWidget._tooltip.includes("Linter"), "Tooltip should list completed subagent");
});

test("parseTranscriptTasks parses Claude Code transcript tasks and displays on statusbar-agents without duplicating in Claude pill", async () => {
  const mockTranscript = [
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "task_1", name: "Task", input: { description: "Subagent Alpha" } },
          { type: "tool_use", id: "task_2", name: "Task", input: { description: "Subagent Beta" } },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "task_1", content: "Done" }],
      },
    }),
  ].join("\n");

  const customClaudeStatusline = {
    ...MOCK_CLAUDE_STATUSLINE,
    transcript_path: "/tmp/mock-transcript.jsonl",
  };

  const { View, cx } = await harness({
    focused: { pane: "p1", terminal: "t1", cwd: "/Users/dev/Workspace/project-x" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
    files: {
      [STATUSLINE]: JSON.stringify(customClaudeStatusline),
      "/tmp/mock-transcript.jsonl": mockTranscript,
    },
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  const rendered = view.render(cx);
  const expandedClaude = findElementById(rendered, "agent-status-claude-expanded");
  assert.ok(expandedClaude, "Should render expanded Claude pill");

  const claudeTexts = collectAllText(expandedClaude);
  assert.equal(
    claudeTexts.some((t) => t.includes("sub (")),
    false,
    "Should NOT duplicate subagent count inside expanded Claude pill"
  );

  const agentsWidget = findElementById(rendered, "statusbar-agents");
  assert.ok(agentsWidget, "Should render statusbar-agents widget");
  const widgetTexts = collectAllText(agentsWidget);
  assert.ok(
    widgetTexts.some((t) => t.includes("1 agent · 2 subagents")),
    "Should display 2 subagents in statusbar-agents"
  );
});

test("status bar removes palette and music, orders items left-to-right: path > git > ime > usage > agent", async () => {
  const { View, cx } = await harness({
    mockSong: MOCK_SONG_ACTIVE,
    focused: { pane: "p1", terminal: "t1", cwd: "/Users/dev/Workspace/project-x" },
    panes: [{ pane: "p1", app: "claude-code", focused: true, branch: "feature-glass" }],
    files: {
      "/tmp/herdr-ime.json": JSON.stringify({ badge: "注音", name: "前進注音", isChinese: true }),
    },
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);
  await view.pollIme(cx);

  const rendered = view.render(cx);
  assert.equal(findElementById(rendered, "palette"), null, "Should not render #palette command hint");
  assert.equal(findElementById(rendered, "ytm-now-playing"), null, "Should not render #ytm-now-playing in bottom bar");

  const imeBadge = findElementById(rendered, "ime-badge");
  assert.ok(imeBadge, "Should render #ime-badge");
  assert.ok(collectAllText(imeBadge).includes("注音"), "Should display current IME badge");

  const viewport = findElementById(rendered, "status-viewport");
  assert.ok(viewport, "Should render #status-viewport container");
  const content = findElementById(rendered, "status-content");
  assert.ok(content, "Should render #status-content inner row");

  const childSummary = content._children.map((c) => c._id ?? "spacer");
  assert.deepEqual(childSummary, [
    "agent-cwd",
    "git-branch",
    "ime-badge",
    "unified-agent-statusbar",
    "statusbar-agents",
  ]);
});

test("parseTranscriptTasks supports Claude Code Agent tool, ignores api-request-blob, and tracks async subagent lifecycle", async () => {
  const { collector } = await harness();

  const mockTranscript = [
    JSON.stringify({
      type: "api-request-blob",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "agent_blob_dup",
            name: "Agent",
            input: { description: "Should be ignored blob" },
          },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "agent_1",
            name: "Agent",
            input: { description: "Research codebase", subagent_type: "task-researcher" },
          },
          {
            type: "tool_use",
            id: "agent_2",
            name: "Agent",
            input: { description: "Implement feature", subagent_type: "task-worker" },
          },
          {
            type: "tool_use",
            id: "agent_3",
            name: "Agent",
            input: { subagent_type: "reviewer" },
          },
        ],
      },
    }),
    // Async launches should stay running even though tool_result arrived
    JSON.stringify({
      type: "user",
      toolUseResult: { isAsync: true, status: "async_launched", agentId: "a111" },
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "agent_1",
            content: [{ type: "text", text: "Async agent launched successfully." }],
          },
        ],
      },
    }),
    JSON.stringify({
      type: "user",
      toolUseResult: { isAsync: true, status: "async_launched", agentId: "a222" },
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "agent_2",
            content: [{ type: "text", text: "Async agent launched successfully." }],
          },
        ],
      },
    }),
    // Synchronous launch completes on tool_result
    JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "agent_3",
            content: "Review complete",
          },
        ],
      },
    }),
    // Async agent_1 finishes via queue-operation task-notification
    JSON.stringify({
      type: "queue-operation",
      operation: "enqueue",
      content: "<task-notification>\n<task-id>a111</task-id>\n<tool-use-id>agent_1</tool-use-id>\n</task-notification>",
    }),
    // Async agent_2 stays running (no completion event yet)
  ].join("\n");

  const parsed = Array.from(collector.parseTranscriptTasks(mockTranscript), (t) => ({ ...t }));
  assert.deepEqual(parsed, [
    { id: "agent_1", name: "Research codebase", status: "done" },
    { id: "agent_2", name: "Implement feature", status: "running" },
    { id: "agent_3", name: "reviewer", status: "done" },
  ]);
});

test("getLiveClaudeStatus falls back to claude_subagents.py when transcript exceeds readTextFile 1 MiB limit", async () => {
  const customClaudeStatusline = {
    ...MOCK_CLAUDE_STATUSLINE,
    transcript_path: "/tmp/large-transcript.jsonl",
  };

  const { View, cx, events } = await harness({
    focused: { pane: "p1", terminal: "t1" },
    panes: [{ pane: "p1", app: "claude-code", focused: true }],
    files: {
      [STATUSLINE]: JSON.stringify(customClaudeStatusline),
      // Intentionally omit /tmp/large-transcript.jsonl so readTextFile returns null (simulating >1 MiB)
    },
    claudeSubagents: {
      total: 3,
      running: 2,
      done: 1,
      items: [
        { id: "t_1", name: "Security audit", status: "done" },
        { id: "t_2", name: "API client", status: "running" },
        { id: "t_3", name: "Deploy script", status: "running" },
      ],
    },
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  assert.ok(
    events.some(
      (e) =>
        e[0] === "exec" &&
        e[1] === "python3" &&
        e[2][0].endsWith("claude_subagents.py") &&
        e[2].includes("/tmp/large-transcript.jsonl")
    ),
    "Should invoke claude_subagents.py with --transcript argument"
  );

  const rendered = view.render(cx);
  const agentsWidget = findElementById(rendered, "statusbar-agents");
  assert.ok(agentsWidget, "Should render statusbar-agents widget");

  const widgetTexts = collectAllText(agentsWidget);
  assert.ok(
    widgetTexts.some((t) => t.includes("1 agent · 3 subagents")),
    `Expected "1 agent · 3 subagents" in statusbar-agents, got: ${JSON.stringify(widgetTexts)}`
  );
  assert.ok(agentsWidget._tooltip.includes("3 subagents: 2 執行中 · 1 已完成"));
  assert.ok(agentsWidget._tooltip.includes("API client"));

  const expandedClaude = findElementById(rendered, "agent-status-claude-expanded");
  assert.ok(expandedClaude, "Should render expanded Claude pill");
  const claudeTexts = collectAllText(expandedClaude);
  assert.equal(
    claudeTexts.some((t) => t.includes("sub (")),
    false,
    "Should NOT duplicate subagent count inside expanded Claude pill"
  );
});

test("status bar auto-scrolls ping-pong when overflowing, pauses on hover, supports scroll wheel, and resets when fitting", async () => {
  const { View, cx } = await harness({
    focused: { pane: "p1", terminal: "t1", cwd: "/Users/dev/Workspace/project-x" },
    panes: [{ pane: "p1", app: "claude-code", focused: true, branch: "feature-overflow" }],
  });

  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);

  let rendered = view.render(cx);
  const viewport = findElementById(rendered, "status-viewport");
  const content = findElementById(rendered, "status-content");
  assert.ok(viewport && content);
  assert.equal(content._ml, 0, "Should start with ml=0");

  // Simulate viewport width 528px (usable = 500px after 28px padding) and content width 600px (100px overflow)
  viewport._onSizeChange({ width: 528, height: 28 }, cx);
  content._onSizeChange({ width: 600, height: 22 }, cx);
  assert.equal(view.getMaxScrollOffset(), 100);

  // Immediately after overflow starts, it should still be in initial pause
  const t0 = Date.now();
  view.tickMarquee(cx, t0 + 100);
  assert.equal(view.scrollOffset, 0, "Should pause at left edge before scrolling");

  // Advance past initial 1.8s pause and tick smoothly
  view.tickMarquee(cx, t0 + 2000);
  view.tickMarquee(cx, t0 + 2100);
  assert.ok(view.scrollOffset > 0 && view.scrollOffset < 100, "Should pan right slowly");

  rendered = view.render(cx);
  assert.ok(findElementById(rendered, "status-content")._ml < 0, "Should apply negative ml offset");

  // Hover pauses scrolling
  viewport._onHover(true, cx);
  const pausedOffset = view.scrollOffset;
  view.tickMarquee(cx, t0 + 2200);
  assert.equal(view.scrollOffset, pausedOffset, "Hovering should pause auto-scroll");

  // Unhover resumes scrolling until reaching right end (100px) and reversing direction
  viewport._onHover(false, cx);
  let simNow = t0 + 2200;
  for (let i = 0; i < 60 && view.scrollDir === 1; i++) {
    simNow += 100;
    view.tickMarquee(cx, simNow);
  }
  assert.equal(view.scrollOffset, 100, "Should clamp at maxOffset");
  assert.equal(view.scrollDir, -1, "Should reverse direction at right edge");

  // Scroll wheel fine-tunes offset
  viewport._onScrollWheel({ delta: { x: 20, y: 0 } }, cx);
  assert.equal(view.scrollOffset, 80, "Scroll wheel should adjust offset");

  // When viewport expands to fit content, scrollOffset resets to 0
  viewport._onSizeChange({ width: 700, height: 28 }, cx);
  assert.equal(view.getMaxScrollOffset(), 0);
  assert.equal(view.scrollOffset, 0, "Should reset scrollOffset when content fits");
});

const CORE_TERMINALS = ".local/state/herdr-core/default/terminals.json";
const terminalsWith = (pids) => ({
  terminals: Object.fromEntries(
    Object.entries(pids).map(([address, pid]) => [address, { address, state: "live", foreground: { pid } }]),
  ),
});

function claudeIn(view) {
  const { claude } = view.agentStatus;
  return { ...claude, fiveHourPercent: claude.limits.find(({ label }) => label === "5h")?.percent ?? null };
}

async function sessionsHarness(t) {
  const focus = { pane: "p1", terminal: "t1", agent: null, cwd: "/Users/dev" };
  const computer = pretendComputer(t);
  computer.write(CORE_TERMINALS, terminalsWith({ t1: 11, t2: 22, t3: 33 }));
  const session = (folder, pid, sessionId) =>
    computer.write(`${folder}/sessions/${pid}.json`, { pid, sessionId, cwd: `/Users/dev/${sessionId}` });
  for (const folder of [".claude", ".claude-work"]) computer.claude(folder);
  session(".claude-work", 11, "work-a");
  session(".claude", 22, "home-b");
  session(".claude-work", 33, "work-c");
  const panes = [{ pane: "p1", app: "claude-code", title: "Claude Code", focused: true, program: { name: "claude" } }];
  const { View, cx } = await harness({ focused: focus, panes, computer });
  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);
  let apiTime = 0;
  const write = async (folder, name, { model, ctx, fiveHour, resetsAt = 2 * HOUR }) => {
    computer.statusline({
      apiTime: (apiTime += 1000),
      folder,
      session: name,
      five: [fiveHour, resetsAt],
      cwd: `/Users/dev/${name}`,
      model: { display_name: model },
      context_window: { used_percentage: ctx, total_input_tokens: 1000 },
    });
    await view.pollAgentStatus(cx);
  };
  const look = async (terminal) => {
    focus.terminal = terminal;
    await view.followFocus(cx);
    return claudeIn(view);
  };
  return { view, cx, panes, write, look, computer, session };
}

test("Claude pill stays on the focused session when another session writes the shared statusline", async (t) => {
  const { write, look } = await sessionsHarness(t);
  await write(".claude-work", "work-a", { model: "Opus", ctx: 40, fiveHour: 30 });
  await write(".claude", "home-b", { model: "Sonnet", ctx: 70, fiveHour: 4 });

  const work = await look("t1");
  assert.deepEqual(
    [work.model, work.contextPercent, work.fiveHourPercent, work.cwd],
    ["Opus", 40, 30, "/Users/dev/work-a"],
  );
  const personal = await look("t2");
  assert.deepEqual(
    [personal.model, personal.contextPercent, personal.fiveHourPercent, personal.cwd],
    ["Sonnet", 70, 4, "/Users/dev/home-b"],
  );
});

test("Claude session that has not reported yet shows its own path and account quota only", async (t) => {
  const { write, look } = await sessionsHarness(t);
  await write(".claude-work", "work-a", { model: "Opus", ctx: 40, fiveHour: 30 });
  await write(".claude", "home-b", { model: "Sonnet", ctx: 70, fiveHour: 4 });

  const quiet = await look("t3");
  assert.deepEqual(
    [quiet.model, quiet.contextPercent, quiet.fiveHourPercent, quiet.cwd],
    [undefined, null, 30, "/Users/dev/work-c"],
  );
});

test("Claude quota is shared by the account", async (t) => {
  const { write, look } = await sessionsHarness(t);
  await write(".claude-work", "work-a", { model: "Opus", ctx: 40, fiveHour: 30 });
  await write(".claude-work", "work-c", { model: "Opus", ctx: 10, fiveHour: 35 });
  assert.equal((await look("t1")).fiveHourPercent, 35);
  assert.equal((await look("t1")).contextPercent, 40);
});

test("Claude quota is hidden once its window has reset", async (t) => {
  const { write, look } = await sessionsHarness(t);
  await write(".claude-work", "work-a", { model: "Opus", ctx: 40, fiveHour: 90, resetsAt: -HOUR });
  const claude = await look("t1");
  assert.deepEqual([claude.fiveHourPercent, claude.contextPercent], [null, 40]);
});

test("Claude badge keeps the last viewed session while a shell is focused", async (t) => {
  const { view, cx, panes, write, look } = await sessionsHarness(t);
  await write(".claude-work", "work-a", { model: "Opus", ctx: 40, fiveHour: 30 });
  await look("t1");
  panes[0] = { pane: "p1", focused: true, program: { name: "zsh", shell: true } };
  await look("t9");
  await write(".claude", "home-b", { model: "Sonnet", ctx: 70, fiveHour: 4 });
  assert.equal(claudeIn(view).fiveHourPercent, 30);
});

test("an idle Claude session rewriting old numbers does not lower the account quota", async (t) => {
  const { write, look } = await sessionsHarness(t);
  const resetsAt = 2 * HOUR;
  await write(".claude-work", "work-a", { model: "Opus", ctx: 40, fiveHour: 7, resetsAt });
  await write(".claude-work", "work-c", { model: "Opus", ctx: 16, fiveHour: 2, resetsAt });
  assert.equal((await look("t3")).fiveHourPercent, 7);
  assert.equal((await look("t3")).contextPercent, 16);

  await write(".claude-work", "work-a", { model: "Opus", ctx: 41, fiveHour: 1, resetsAt: 6 * HOUR });
  assert.equal((await look("t3")).fiveHourPercent, 1);
});

test("cached Claude quota comes from the account's most recently fetched config", async (t) => {
  const { look, computer } = await sessionsHarness(t);
  computer.claude(".claude", { five: [88, HOUR], at: -2 * MINUTE });
  computer.write(".claude.json", computer.read(`${computer.home}/.claude/.claude.json`));
  computer.claude(".claude", { five: [6, HOUR], at: -MINUTE });
  computer.claude(".claude-work", { five: [50, HOUR] });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 31_000 });
  assert.equal((await look("t2")).fiveHourPercent, 6);
});

test("a Claude account in any ~/.claude folder is recognized", async (t) => {
  const { look, computer, session, view, cx } = await sessionsHarness(t);
  computer.write(CORE_TERMINALS, terminalsWith({ t1: 11, t4: 44 }));
  computer.claude(".claude-client", { five: [12, HOUR] });
  session(".claude-client", 44, "client-d");
  await look("t1");
  computer.statusline({ folder: ".claude", five: [1, HOUR] });
  const claude = await look("t4");
  assert.deepEqual([claude.fiveHourPercent, claude.cwd], [12, "/Users/dev/client-d"]);
  assert.match(findElementById(view.render(cx), "agent-status-claude-expanded")._tooltip, /^Claude Code · client\n/);
});

const codexPane = [{ pane: "p1", app: "codex", focused: true, program: { name: "codex" } }];

/** Two Codex terminals. The programs in them have to exist, so this test and what started it pose as them. */
async function codexHarness(t, { accounts = [".codex", ".codex-work"], ...options } = {}) {
  const computer = pretendComputer(t);
  const settings = {
    ".codex": { week: [34, 4 * DAY], model: "gpt-6.1-sol", effort: "medium" },
    ".codex-work": { week: [55, DAY], model: "gpt-6.1-sol-pro", effort: "high", at: -HOUR },
  };
  for (const folder of accounts) computer.codex(folder, settings[folder]);
  computer.write(CORE_TERMINALS, terminalsWith({ mine: process.pid, work: process.ppid }));
  const opened = (files) => {
    computer.write("lsof.txt", files.map(([pid, file]) => `p${pid}\nf12\nn${computer.home}/${file}\n`).join(""));
    computer.program("lsof", `cat "${computer.home}/lsof.txt"`);
  };
  opened([[process.pid, ".codex/state_5.sqlite"], [process.ppid, ".codex-work/state_5.sqlite"]]);

  const focus = { pane: "p1", terminal: "mine", agent: null };
  const panes = [...codexPane];
  const { View, cx, events } = await harness({ focused: focus, panes, computer, ...options });
  const view = new View();
  view.init({}, cx);
  await view.pollAgentStatus(cx);
  const pill = (id = "agent-status-codex-expanded") => {
    const element = findElementById(view.render(cx), id);
    return element && { text: collectAllText(element).join(" "), tip: element._tooltip, click: element._onClick };
  };
  const look = async (terminal) => {
    focus.terminal = terminal;
    await view.followFocus(cx);
    return pill();
  };
  return { view, cx, events, computer, opened, panes, look, pill };
}

test("the Codex pill shows the account of the focused terminal", async (t) => {
  const { look } = await codexHarness(t);
  const mine = await look("mine");
  assert.equal(mine.text, "gpt-6.1-sol medium · 7d 34%");
  const work = await look("work");
  assert.equal(work.text, "gpt-6.1-sol-pro high · 7d 55%");
  assert.match(work.tip, /^Codex · work · gpt-6\.1-sol-pro \(high\)\n7-Day Limit: 55% used/);
  assert.match(mine.tip, /^Codex · gpt-6\.1-sol \(medium\)\n/);
});

test("the account of a Codex terminal is looked up once", async (t) => {
  const { look, view, cx, computer } = await codexHarness(t);
  for (const terminal of ["mine", "work", "mine", "work"]) await look(terminal);
  await view.pollAgentStatus(cx);
  assert.deepEqual(computer.started(), ["lsof", "lsof"]);
});

test("a Codex terminal whose account can't be told shows no quota", async (t) => {
  const { look, opened, pill, panes, view, cx } = await codexHarness(t);
  opened([]);
  const unknown = await look("work");
  assert.equal(unknown.text, "Codex");
  assert.doesNotMatch(unknown.tip, /%|gpt/);

  panes[0] = { pane: "p1", focused: true, program: { name: "zsh", shell: true } };
  await view.followFocus(cx);
  assert.equal(pill("agent-badge-codex").text, "34%");
});

test("with one Codex account there is nothing to look up", async (t) => {
  const { pill, computer } = await codexHarness(t, { accounts: [".codex-work"] });
  assert.equal(pill().text, "gpt-6.1-sol-pro high · 7d 55%");
  assert.doesNotMatch(pill().tip, /work/);
  assert.deepEqual(computer.started(), []);
});

test("the Codex badge stays on the last viewed terminal", async (t) => {
  const { look, panes, pill, view, cx } = await codexHarness(t);
  await look("work");
  panes[0] = { pane: "p1", focused: true, program: { name: "zsh", shell: true } };
  await look("shell");
  await view.pollAgentStatus(cx);
  assert.equal(pill("agent-badge-codex").text, "55%");
});

test("a Codex plan with a 5-hour window shows both limits", async (t) => {
  const { computer, view, cx, pill } = await codexHarness(t, { accounts: [".codex"] });
  computer.codex(".codex", { five: [21, HOUR], week: [35, DAY], at: MINUTE });
  computer.statusline({ five: [1, HOUR] });
  await view.pollAgentStatus(cx);
  assert.equal(pill().text, "gpt-6.1-sol medium · 5h 21% · 7d 35%");
});

test("nothing is guessed when the numbers and models aren't known", async (t) => {
  const { computer, view, cx } = await codexHarness(t, { accounts: [] });
  computer.codex(".codex");
  computer.write(".gemini/antigravity-cli/settings.json", {});
  computer.claude(".claude");
  computer.statusline({ session: "b", folder: ".claude" });
  await view.pollAgentStatus(cx);
  const bar = findElementById(view.render(cx), "unified-agent-statusbar");
  assert.deepEqual(collectAllText(bar), ["Claude", "Codex", "AGY"]);
});

test("a tool that isn't on this computer has no badge", async (t) => {
  const { view, cx } = await codexHarness(t);
  const bar = findElementById(view.render(cx), "unified-agent-statusbar");
  assert.deepEqual(bar._children.map((pill) => pill._id), ["agent-status-codex-expanded"]);
});

test("the status bar never starts Codex, and asks Antigravity in the background once in 5 minutes", async (t) => {
  const { computer, view, cx, pill } = await codexHarness(t, { accounts: [".codex"] });
  computer.codexAnswers({ ".codex": 99 });
  computer.antigravity({ five: 12, waits: true });
  computer.statusline({ five: [1, HOUR] });
  await view.pollAgentStatus(cx);
  assert.equal(pill("agent-badge-antigravity").text, "AGY", "the other pills don't wait for it");

  computer.letAnswer();
  for (let polls = 0; polls < 200 && pill("agent-badge-antigravity").text === "AGY"; polls++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    computer.statusline({ five: [1, HOUR], apiTime: 2000 + polls });
    await view.pollAgentStatus(cx);
  }
  assert.equal(pill("agent-badge-antigravity").text, "12%");
  assert.deepEqual(computer.started(), ["agy"]);
});

test("the numbers are only read again after an answer or 30 seconds", async (t) => {
  const { computer, view, cx, events } = await codexHarness(t, { accounts: [".codex"] });
  const reads = () => events.filter((e) => e[0] === "exec" && e[2][0].endsWith("agent_limits.py")).length;
  computer.claude(".claude");
  computer.statusline({ five: [1, HOUR] });
  await view.pollAgentStatus(cx);
  const before = reads();
  for (let polls = 0; polls < 3; polls++) await view.pollAgentStatus(cx);
  assert.equal(reads(), before);
  computer.statusline({ five: [2, HOUR], apiTime: 2000 });
  await view.pollAgentStatus(cx);
  assert.equal(reads(), before + 1);
  assert.equal(claudeIn(view).fiveHourPercent, 2);

  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 31_000 });
  await view.pollAgentStatus(cx);
  assert.equal(reads(), before + 2);
});

test("without herdr-quotas the numbers are there but can't be clicked", async () => {
  for (const hasQuotaWindow of [true, false]) {
    for (const app of ["claude-code", "codex", "antigravity"]) {
      const { View, cx } = await harness({
        focused: { pane: "p1", terminal: "t1" },
        panes: [{ pane: "p1", app, focused: true }],
        hasQuotaWindow,
      });
      const view = new View();
      view.init({}, cx);
      await view.pollAgentStatus(cx);
      const pills = findElementById(view.render(cx), "unified-agent-statusbar")._children;
      assert.equal(pills.length, 3);
      for (const pill of pills) {
        assert.match(collectAllText(pill).join(" "), /\d%/);
        assert.equal(Boolean(pill._onClick), hasQuotaWindow, pill._id);
        assert.equal(/click/i.test(pill._tooltip), hasQuotaWindow, pill._id);
      }
    }
  }
});

test("status bar timers do nothing while the window is hidden", async () => {
  const windowState = { platform: "macos", visible: true };
  const { View, cx, events } = await harness({ windowState });
  const view = new View();
  view.init({}, cx);
  await view._agentPollPromise;
  const timers = events.filter((e) => e[0] === "timer.every");
  const called = [];
  for (const name of ["pollAgentStatus", "followFocus", "pollIme", "tickMarquee"]) view[name] = () => called.push(name);

  timers.forEach(([, , fn]) => fn(cx));
  assert.equal(called.length, 4);
  windowState.visible = false;
  timers.forEach(([, , fn]) => fn(cx));
  assert.equal(called.length, 4);
});
