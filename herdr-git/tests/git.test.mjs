import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function harness(overrides = {}) {
  const events = [];

  const fakeStatusOutput = [
    "## main...origin/main [ahead 1, behind 0]",
    "M  staged-file.js",
    " M unstaged-file.js",
    "?? new-file.txt",
    "",
  ].join("\0");

  const fakeNumstat = ["10\t5\tstaged-file.js", "2\t1\tunstaged-file.js", ""].join("\0");

  const fakeLogGraph = [
    "* 283ef88\t2a5a99e\t (HEAD -> main, origin/main)\tfeat(ui): replace logo\t10 minutes ago\tDev",
    "* 2a5a99e\t6feceb0\t\tfeat(codex): add week limit\t1 hour ago\tDev",
    "| \\\t\t\t\t\t",
    "|  * 6feceb0\t\t (feature/test)\tfeat(quotas): refine display\t2 hours ago\tDev",
    "* | 67a6bb9\t\t\tfeat(keys): update\t3 hours ago\tDev",
  ].join("\n");

  const api = {
    spaces: () => [{ id: "s1", active: true, folder: "/repo" }],
    panes: () => [{ pane: "p1", space: "s1", cwd: "/repo" }],
    agents: () => [],
    terminals: () => [],
    focused: () => ({ pane: "p1", cwd: "/repo" }),
    hc: async (args) => {
      events.push(["hc", args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    exec: async (cmd, args) => {
      events.push(["exec", cmd, args]);
      if (cmd === "python3") {
        if (args.includes("bundle") || args.includes("status")) {
          return {
            code: 0,
            stdout: JSON.stringify({
              ok: true,
              hasRepo: true,
              repo: "acme-org/sample-app",
              prs_count: 2,
              issues_count: 1,
              prs: [{ number: 7, title: "Refactor video pipeline", author: { login: "octocat" }, headRefName: "feat/video" }],
              runs: [],
              ci: { conclusion: "success" },
            }),
          };
        }
        if (args.includes("prs")) {
          return { code: 0, stdout: JSON.stringify({ ok: true, prs: [{ number: 7, title: "Refactor video pipeline", author: { login: "octocat" }, headRefName: "feat/video" }] }) };
        }
        if (args.includes("pr-diff")) {
          return { code: 0, stdout: JSON.stringify({ ok: true, diff: "+ export function processVideo() {}" }) };
        }
        if (args.includes("pr-comments")) {
          return {
            code: 0,
            stdout: JSON.stringify({
              ok: true,
              pr: "7",
              threads: [
                {
                  isResolved: false,
                  path: "src/video.js",
                  line: 42,
                  comments: [{ author: "reviewer", body: "Handle empty stream safely" }],
                },
              ],
            }),
          };
        }
      }
      if (args.includes("rev-parse") && args.includes("--show-toplevel")) {
        return { code: 0, stdout: "/repo\n" };
      }
      if (args.includes("rev-parse") && args.includes("--verify")) {
        return { code: 0, stdout: "283ef88\n" };
      }
      if (args.includes("status")) {
        return { code: 0, stdout: fakeStatusOutput };
      }
      if (args.includes("--numstat")) {
        return { code: 0, stdout: fakeNumstat };
      }
      if (args.includes("log") && args.includes("--graph")) {
        return { code: 0, stdout: fakeLogGraph };
      }
      return { code: 0, stdout: "" };
    },
    readTextFile: async () => null,
    appHome: () => "/Users/dev/.config/herdr-app",
    notify: (n) => events.push(["toast", n]),
    closeOverlay: () => {},
    openOverlay: () => "overlay-1",
    theme: () => ({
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
      selected: "#45475a",
      ansi1: "#f38ba8",
      ansi2: "#a6e3a1",
      solid: "#cdd6f4",
      solid_foreground: "#1e1e2e",
    }),
    settings: () => ({ font_family: "JetBrains Mono" }),
    setShared: () => {},
    shared: () => null,
    run: () => {},
    watchFolder: async () => {},
    ...overrides,
  };

  const context = vm.createContext({});
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [name, value] of Object.entries(values)) this.setExport(name, value);
      },
      { context }
    );

  const herdr = synthetic(api);
  const gitCode = await readFile(new URL("../mods/enhanced-git/git.js", import.meta.url), "utf8");
  const gitMod = new vm.SourceTextModule(gitCode, { context });
  await gitMod.link((name) => ({ "herdr": herdr }[name]));
  await gitMod.evaluate();

  const dispatchCode = await readFile(new URL("../mods/enhanced-git/agent_dispatch.js", import.meta.url), "utf8");
  const dispatchMod = new vm.SourceTextModule(dispatchCode, { context });
  await dispatchMod.link((name) => ({ "herdr": herdr }[name]));
  await dispatchMod.evaluate();

  const element = new Proxy({}, { get: () => () => element });
  const kit = synthetic({
    View: class {},
    div: () => element,
    image: () => element,
    svg: () => element,
  });
  const base = synthetic({
    v_flex: () => element,
    h_flex: () => element,
    v_virtual_list: () => element,
    InputState: { new: () => ({ on: () => {}, value: () => "", set_value: () => {} }) },
    Input: { new: () => element },
  });

  const mainCode = await readFile(new URL("../mods/enhanced-git/main.js", import.meta.url), "utf8");
  const mainMod = new vm.SourceTextModule(mainCode, { context });
  await mainMod.link((name) => ({
    "herdr": herdr,
    "gpui-kit": kit,
    "gpui-base": base,
    "./git.js": gitMod,
    "./agent_dispatch.js": dispatchMod,
  }[name]));
  await mainMod.evaluate();

  const cx = {
    focus_handle: () => ({ focus: () => {} }),
    notify: () => {},
    spawn: (fn) => fn(cx),
    timer: { every: () => {} },
  };

  return { git: gitMod.namespace, dispatch: dispatchMod.namespace, View: mainMod.namespace.default, cx, events };
}

test("parseBranchHeader parses branch and ahead/behind info", async () => {
  const { git } = await harness();
  const res1 = git.parseBranchHeader("## main...origin/main [ahead 2, behind 1]");
  assert.equal(res1.branch, "main");
  assert.equal(res1.upstream, "origin/main");
  assert.equal(res1.ahead, 2);
  assert.equal(res1.behind, 1);

  const res2 = git.parseBranchHeader("## feature-xyz");
  assert.equal(res2.branch, "feature-xyz");
  assert.equal(res2.ahead, 0);
  assert.equal(res2.behind, 0);
});

test("getGitStatus separates staged and unstaged files with diff counts", async () => {
  const { git } = await harness();
  const status = await git.getGitStatus("/repo", null);

  assert.equal(status.isRepo, true);
  assert.equal(status.branch, "main");
  assert.equal(status.ahead, 1);
  assert.equal(status.behind, 0);

  assert.equal(status.stagedFiles.length, 1);
  assert.equal(status.stagedFiles[0].path, "staged-file.js");
  assert.ok(status.stagedFiles[0].add > 0);

  assert.equal(status.unstagedFiles.length, 2);
  assert.equal(status.unstagedFiles[0].path, "unstaged-file.js");
  assert.equal(status.unstagedFiles[1].path, "new-file.txt");
  assert.equal(status.unstagedFiles[1].fresh, true);
});

test("parseGraphRow parses commit node and branch routing lines", async () => {
  const { git } = await harness();

  const row1 = git.parseGraphRow("* 283ef88\t2a5a99e\t (HEAD -> main, v1.0)\tfeat: init\t5m ago\tDev");
  assert.equal(row1.isCommit, true);
  assert.equal(row1.hash, "283ef88");
  assert.deepEqual([...row1.refs], ["HEAD -> main", "v1.0"]);
  assert.equal(row1.subject, "feat: init");
  assert.equal(row1.author, "Dev");

  const row2 = git.parseGraphRow("| \\");
  assert.equal(row2.isCommit, false);
  assert.equal(row2.graph, "| \\");
});

test("EnhancedGit view initializes in panel and dialog modes and switches tabs", async () => {
  const { View, cx } = await harness();

  const panel = new View();
  panel.init({ role: "panel" }, cx);
  assert.equal(panel.role, "panel");
  assert.equal(panel.tab, "changes");

  const dialog = new View();
  dialog.init({ role: "dialog", tab: "graph" }, cx);
  assert.equal(dialog.role, "dialog");
  assert.equal(dialog.tab, "graph");
});

test("EnhancedGit caches git status per session and enforces 8-session LRU limit", async () => {
  const { View, cx } = await harness();

  const view = new View();
  view.init({ role: "panel" }, cx);

  // Simulate multiple sessions
  for (let i = 1; i <= 10; i++) {
    view.lastKey = `:session-${i}`;
    view.status = { isRepo: true, stagedFiles: [], unstagedFiles: [] };
    view.updateCache();
  }

  // Should have max 8 items in cache
  assert.equal(view.gitCache.size, 8);
  // Oldest sessions (1 and 2) should be evicted
  assert.equal(view.gitCache.has(":session-1"), false);
  assert.equal(view.gitCache.has(":session-2"), false);
  assert.equal(view.gitCache.has(":session-10"), true);
});

test("getGitGraph falls back to HEAD and branches if --all fails", async () => {
  let callCount = 0;
  const { git } = await harness({
    exec: async (_cmd, args) => {
      callCount++;
      if (args.includes("rev-parse")) {
        return { code: 0, stdout: "/repo", stderr: "" };
      }
      if (args.includes("--all")) {
        // Simulate failure on --all (e.g. huge DAG timeout or bad ref)
        return { code: 1, stdout: "", stderr: "fatal: bad ref" };
      }
      return {
        code: 0,
        stdout: "* abc1234\t\t (HEAD -> main)\tfallback commit\t1m ago\tDev",
        stderr: "",
      };
    },
  });

  const res = await git.getGitGraph("/repo", null, 40);
  assert.equal(res.error, null);
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].hash, "abc1234");
  assert.equal(res.rows[0].subject, "fallback commit");
  assert.ok(callCount >= 2);
});

test("parseRefBadge parses branch, remote, head, and tag pill badges", async () => {
  const { git } = await harness();

  const head = git.parseRefBadge("HEAD -> main");
  assert.equal(head.type, "head");
  assert.equal(head.label, "main");
  assert.equal(head.isHead, true);

  const remote = git.parseRefBadge("origin/feat-music");
  assert.equal(remote.type, "remote");
  assert.equal(remote.label, "origin/feat-music");

  const tag = git.parseRefBadge("tag: v2.1.0");
  assert.equal(tag.type, "tag");
  assert.equal(tag.label, "v2.1.0");

  const branch = git.parseRefBadge("develop");
  assert.equal(branch.type, "branch");
  assert.equal(branch.label, "develop");
});

test("getGitRefs safely parses branches, remotes, tags, and stashes", async () => {
  const { git } = await harness({
    exec: async (_cmd, args) => {
      if (args.includes("refs/heads")) {
        return {
          code: 0,
          stdout: "main\t[ahead 2, behind 1]\t*\nfeature/fork\t\t \n",
        };
      }
      if (args.includes("refs/remotes")) {
        return {
          code: 0,
          stdout: "origin/HEAD\norigin/main\norigin/feature/fork\n",
        };
      }
      if (args.includes("tag")) {
        return {
          code: 0,
          stdout: "v2.0.0 Tag release 2\nv1.0.0 Tag release 1\n",
        };
      }
      if (args.includes("stash")) {
        return {
          code: 0,
          stdout: `${"b".repeat(40)}\tWIP on main: 283ef88 fix\n`,
        };
      }
      return { code: 0, stdout: "" };
    },
  });

  const refs = await git.getGitRefs("/repo", null);
  assert.equal(refs.branches.length, 2);
  assert.equal(refs.branches[0].name, "main");
  assert.equal(refs.branches[0].isCurrent, true);
  assert.equal(refs.branches[0].ahead, 2);
  assert.equal(refs.branches[0].behind, 1);
  assert.equal(refs.branches[1].name, "feature/fork");
  assert.equal(refs.branches[1].isCurrent, false);

  assert.equal(refs.remotes.length, 2);
  assert.equal(refs.remotes[0].remote, "origin");
  assert.equal(refs.remotes[0].branch, "main");

  assert.equal(refs.tags.length, 2);
  assert.equal(refs.tags[0].name, "v2.0.0");

  assert.equal(refs.stashes.length, 1);
  assert.deepEqual({ ...refs.stashes[0] }, { id: "stash@{0}", hash: "b".repeat(40), message: "WIP on main: 283ef88 fix" });
});

test("EnhancedGit view supports Fork navigation tabs (changes, graph, branches, stashes)", async () => {
  const { View, cx } = await harness();

  const view = new View();
  view.init({ role: "panel" }, cx);

  view.tab = "branches";
  assert.equal(view.tab, "branches");

  view.tab = "stashes";
  assert.equal(view.tab, "stashes");

  view.tab = "graph";
  assert.equal(view.tab, "graph");
});

test("resolveLocation prioritizes active second tab cwd when pane is not directly focused", async () => {
  const { git } = await harness({
    focused: () => ({ pane: null, tab: null, space: "s1" }),
    spaces: () => [
      {
        id: "s1",
        active: true,
        folder: "/repo-root",
        tabs: [
          { id: "tab1", active: false },
          { id: "tab2", active: true },
        ],
      },
    ],
    panes: () => [
      { pane: "p1", tab: "tab1", space: "s1", cwd: "/repo-root/tab1-dir" },
      { pane: "p2", tab: "tab2", space: "s1", cwd: "/repo-root/tab2-dir" },
    ],
  });

  const loc = git.resolveLocation();
  assert.equal(loc.cwd, "/repo-root/tab2-dir");
});

test("EnhancedGit clears selectedFile and diffLines when working tree becomes clean", async () => {
  let statusOutput = [
    "## main",
    "M  staged-file.js",
    "",
  ].join("\0");

  const { View, cx } = await harness({
    exec: async (cmd, args) => {
      if (args.includes("rev-parse") && args.includes("--show-toplevel")) return { code: 0, stdout: "/repo\n" };
      if (args.includes("rev-parse") && args.includes("--verify")) return { code: 0, stdout: "283ef88\n" };
      if (args.includes("status")) return { code: 0, stdout: statusOutput };
      if (args.includes("diff") && args.includes("staged-file.js")) return { code: 0, stdout: "diff --git a/staged-file.js b/staged-file.js\n+line" };
      return { code: 0, stdout: "" };
    },
  });

  const view = new View();
  view.init({ role: "panel" }, cx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(view.selectedFile, "staged-file.js");
  assert.equal(view.selectedIsStaged, true);

  // Now working tree becomes clean after commit
  statusOutput = "## main\0";
  await view.refresh(cx, true);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(view.selectedFile, null);
  assert.equal(view.selectedIsStaged, false);
  assert.equal(view.diffLines.length, 0);

  // Attempting to commit with empty tree should be ignored safely
  view.message = "test commit";
  view.doCommit(cx);
  assert.equal(view.selectedFile, null);
});

test("EnhancedGit supports GitHub tab with PR review agent action", async () => {
  const clipboard = [];
  const { View, cx } = await harness();
  cx.write_to_clipboard = (text) => clipboard.push(text);

  const view = new View();
  view.init({ role: "panel", mode: "github" }, cx);
  await view.fetchGithubStatus(cx);
  await view.fetchGithubActiveTab(cx);

  assert.equal(view.gitMode, "github");
  assert.ok(view.githubStatus);
  assert.equal(view.githubStatus.repo, "acme-org/sample-app");
  assert.equal(view.githubPrs.length, 1);
  assert.equal(view.githubPrs[0].number, 7);

  await view.reviewPrWithAgent(view.githubPrs[0], cx);
  assert.equal(clipboard.length, 1);
  assert.match(clipboard[0], /Please review Pull Request #7/);
  assert.match(clipboard[0], /processVideo/);

  const rendered = view.render(cx);
  assert.ok(rendered);
});

test("resolveRepoRoot penetrates nested basename folder and previews untracked files via readTextFile", async () => {
  const { git } = await harness({
    exec: async (_cmd, args, opts) => {
      if (args.includes("rev-parse") && args.includes("--show-toplevel")) {
        if (opts?.cwd === "/workspace/web-app") {
          return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
        }
        if (opts?.cwd === "/workspace/web-app/web-app") {
          return { code: 0, stdout: "/workspace/web-app/web-app\n" };
        }
      }
      return { code: 0, stdout: "" };
    },
    readTextFile: async (path) => {
      if (path === "/workspace/web-app/web-app/docs/flow.html") {
        return "<h1>Hello</h1>\n<p>Flow</p>\n";
      }
      return null;
    },
  });

  const root = await git.resolveRepoRoot("/workspace/web-app", null);
  assert.equal(root, "/workspace/web-app/web-app");

  const diff = await git.getFileDiff("/workspace/web-app", null, "docs/flow.html", false, true);
  assert.equal(diff[0], "@@ -0,0 +1,2 @@");
  assert.equal(diff[1], "+<h1>Hello</h1>");
  assert.equal(diff[2], "+<p>Flow</p>");
});

test("render does not synchronously call cx.notify when switching spaces", async () => {
  let currentFolder = "/repo-a";
  const { View, cx } = await harness({
    spaces: () => [{ id: "s1", active: true, folder: currentFolder }],
    panes: () => [{ pane: "p1", space: "s1", cwd: currentFolder }],
    focused: () => ({ pane: "p1", cwd: currentFolder }),
  });

  const view = new View();
  view.init({ role: "panel" }, cx);

  currentFolder = "/repo-b";
  let notifyCalledDuringRender = false;
  const renderCx = {
    notify: () => {
      notifyCalledDuringRender = true;
      throw new Error("Calling notify() during render throws in GPUI");
    },
  };

  assert.doesNotThrow(() => {
    view.render(renderCx);
  });
  assert.equal(notifyCalledDuringRender, false);
});

test("resolveLocation reads terminal cwd for Claude TUI pane instead of falling back to another tab", async () => {
  const { git } = await harness({
    focused: () => ({ pane: "p-claude", tab: "tab-herdr", space: "s-playground", cwd: null }),
    spaces: () => [
      {
        id: "s-playground",
        active: true,
        folder: "/Users/dev",
        tabs: [
          { id: "tab-home", active: false },
          { id: "tab-herdr", active: true },
        ],
      },
    ],
    panes: () => [
      { pane: "p-home", tab: "tab-home", space: "s-playground", terminal: "t28", cwd: "/Users/dev" },
      { pane: "p-claude", tab: "tab-herdr", space: "s-playground", terminal: "t25", cwd: null },
    ],
    terminals: () => [
      { address: "t28", cwd: "/Users/dev" },
      { address: "t25", cwd: "/Users/dev/workspace/sample-repo" },
    ],
  });

  const loc = git.resolveLocation();
  assert.equal(loc.cwd, "/Users/dev/workspace/sample-repo");
});

test("inline diff annotations queue notes and dispatch directly via hc send", async () => {
  const { View, cx, events } = await harness({
    agents: () => [
      { address: "t1", app: "claude", program: { name: "Claude", key: "claude" }, space: "s1", focused: true },
      { address: "t2", app: "codex", program: { name: "Codex", key: "codex" }, space: "s1", focused: false },
    ],
    focused: () => ({ pane: "p1", space: "s1", agent: "t1", cwd: "/repo" }),
  });

  const view = new View();
  view.init({ role: "panel" }, cx);
  view.selectedFile = "src/app.js";
  view.selectedIsStaged = false;
  view.setDiffLines([
    "@@ -10,3 +10,4 @@",
    " const x = 1;",
    "-const y = 2;",
    "+const y = 3;",
    "+const z = 4;",
  ]);

  const targetRow = view.diffRows.find((r) => r.kind === "+" && r.number === 11);
  assert.ok(targetRow);
  view.startAnnotation(targetRow, cx);
  assert.ok(view.annotatingRow);
  view.annotationDraft = "Avoid magic number 3, extract a named constant";
  view.saveAnnotation(cx);

  assert.equal(view.reviewComments.size, 1);
  assert.equal(view.annotatingRow, null);

  // Cycle target agent from Claude -> Codex
  view.cycleTargetAgent(cx);
  assert.equal(view.targetAgentAddress, "t2");

  const res = await view.sendReviewCommentsToAgent(cx);
  assert.equal(res.ok, true);
  assert.equal(res.delivered, "agent");
  assert.equal(view.reviewComments.size, 0);

  const hcCall = events.find((e) => e[0] === "hc");
  assert.ok(hcCall);
  assert.equal(hcCall[1][0], "send");
  assert.equal(hcCall[1][1], "t2");
  assert.match(hcCall[1][2], /src\/app\.js:11/);
  assert.match(hcCall[1][2], /Avoid magic number 3/);
});

test("fixPrCommentsWithAgent fetches unresolved review threads and dispatches to active agent", async () => {
  const { View, cx, events } = await harness({
    agents: () => [
      { address: "t9", app: "claude", program: { name: "Claude", key: "claude" }, space: "s1", focused: true },
    ],
    focused: () => ({ pane: "p1", space: "s1", agent: "t9", cwd: "/repo" }),
  });

  const view = new View();
  view.init({ role: "panel", mode: "github" }, cx);
  await view.fixPrCommentsWithAgent(
    { number: 7, title: "Refactor video pipeline", headRefName: "feat/video" },
    cx
  );

  const hcCall = events.find((e) => e[0] === "hc");
  assert.ok(hcCall);
  assert.equal(hcCall[1][0], "send");
  assert.equal(hcCall[1][1], "t9");
  assert.match(hcCall[1][2], /src\/video\.js:42/);
  assert.match(hcCall[1][2], /Handle empty stream safely/);
  assert.match(view.githubAgentPrompt, /Sent PR #7/);
});







test("GitHub text is never sent to a focused plain shell", async () => {
  const { dispatch, events } = await harness({
    focused: () => ({ space: "s1", tab: "tab1", pane: "p1", terminal: "t9", agent: null }),
    panes: () => [{ pane: "p1", terminal: "t9", tab: "tab1", program: { key: "shell", name: "zsh", shell: true, agent: false } }],
  });
  const clipboard = [];
  const cx = { write_to_clipboard: (text) => clipboard.push(text) };

  assert.equal(dispatch.resolveAvailableAgents().selected, null);
  const byFocus = await dispatch.sendPromptToAgent("`whoami`", { cx });
  const byStaleTarget = await dispatch.sendPromptToAgent("`whoami`", { targetAddress: "t9", cx });

  assert.equal(byFocus.delivered, "clipboard");
  assert.equal(byStaleTarget.delivered, "clipboard");
  assert.equal(events.filter((e) => e[0] === "hc").length, 0);
});

test("a failed probe reports its error instead of dispatching an empty prompt", async () => {
  const { View, cx, events } = await harness({
    exec: async (cmd) =>
      cmd === "python3" ? { code: 0, stdout: JSON.stringify({ ok: false, error: "HTTP 404" }) } : { code: 0, stdout: "" },
  });
  const view = new View();
  view.init({}, cx);

  await view.reviewPrWithAgent({ number: 7, title: "x", headRefName: "y", author: { login: "z" } }, cx);

  assert.match(view.githubAgentPrompt, /HTTP 404/);
  assert.equal(events.filter((e) => e[0] === "hc").length, 0);
});

test("enhanced-git and github-hub ship the same agent_dispatch.js", async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  assert.equal(
    await read("../mods/enhanced-git/agent_dispatch.js"),
    await read("../../herdr-github/mods/github-hub/agent_dispatch.js")
  );
});

const GIT_ENV = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const realExec = (cmd, args, { cwd } = {}) =>
  new Promise((resolve) =>
    execFile(cmd, args, { cwd, env: GIT_ENV }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }))
  );

async function cloneWithRemoteBranch(branch) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "enhanced-git-")));
  const run = async (cwd, ...args) => {
    const res = await realExec("git", args, { cwd });
    assert.equal(res.code, 0, res.stderr);
    return res.stdout.trim();
  };
  await run(dir, "init", "-q", "-b", "main", "origin");
  await writeFile(join(dir, "origin", branch), "a file named like the branch\n");
  await run(join(dir, "origin"), "add", ".");
  await run(join(dir, "origin"), "commit", "-qm", "init");
  await run(join(dir, "origin"), "branch", branch);
  await run(dir, "clone", "-q", "origin", "clone");
  return { clone: join(dir, "clone"), run };
}

test("checking out a remote branch lands on a local tracking branch, not a detached HEAD", async () => {
  const { clone, run } = await cloneWithRemoteBranch("feat");
  const { git } = await harness({ exec: realExec });
  const [remote] = (await git.getGitRefs(clone, null)).remotes.filter((r) => r.branch === "feat");

  const first = await git.gitCheckoutRemote(clone, null, remote);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(await run(clone, "symbolic-ref", "--short", "HEAD"), "feat");
  assert.equal(await run(clone, "rev-parse", "--abbrev-ref", "feat@{upstream}"), "origin/feat");

  await run(clone, "checkout", "-q", "main");
  const again = await git.gitCheckoutRemote(clone, null, remote);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(await run(clone, "symbolic-ref", "--short", "HEAD"), "feat");
});

/** A repository, and an exec whose `trash` only moves things to a folder of this test. */
async function repoSandbox(committed, { withTrash = true } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "enhanced-git-discard-")));
  const [repo, bin, trash] = ["repo", "bin", "trash"].map((name) => join(base, name));
  for (const dir of [repo, bin, trash]) await mkdir(dir);
  const { stdout: gitPath } = await realExec("sh", ["-c", "command -v git"]);
  await writeFile(join(bin, "git"), `#!/bin/sh\nexec ${gitPath.trim()} "$@"\n`, { mode: 0o755 });
  await writeFile(join(bin, "rm"), '#!/bin/sh\nexec /bin/rm "$@"\n', { mode: 0o755 });
  if (withTrash) await writeFile(join(bin, "trash"), `#!/bin/sh\nexec /bin/mv "$1" "${trash}/"\n`, { mode: 0o755 });
  const exec = (cmd, args, { cwd } = {}) =>
    new Promise((resolve) =>
      execFile(cmd === "sh" ? "/bin/sh" : join(bin, cmd), args, { cwd, env: { ...GIT_ENV, PATH: bin } }, (err, stdout, stderr) =>
        resolve({ code: err ? err.code : 0, stdout, stderr })
      )
    );
  const run = async (...args) => {
    const res = await exec("git", args, { cwd: repo });
    assert.equal(res.code, 0, res.stderr);
    return res.stdout.trim();
  };
  await run("init", "-q", "-b", "main");
  for (const [path, text] of Object.entries(committed)) await writeFile(join(repo, path), text);
  await run("add", ".");
  await run("commit", "-qm", "init");
  const { git } = await harness({ exec });
  return { repo, trash, run, git, write: (path, text) => writeFile(join(repo, path), text), read: (path) => readFile(join(repo, path), "utf8") };
}

test("discarding restores the file and leaves the discarded version in the Trash", async () => {
  const { repo, trash, git, write, read } = await repoSandbox({ "a.txt": "committed" });
  await write("a.txt", "an hour of work");
  await write("new.txt", "untracked work");

  assert.equal((await git.gitDiscardFile(repo, null, "a.txt")).code, 0);
  assert.equal((await git.gitDiscardFile(repo, null, "new.txt", { untracked: true })).code, 0);

  assert.equal(await read("a.txt"), "committed");
  assert.deepEqual(await readdir(trash), ["a.txt", "new.txt"]);
  assert.equal(await readFile(join(trash, "a.txt"), "utf8"), "an hour of work");
});

test("discarding a deletion brings the file back", async () => {
  const { repo, git, read } = await repoSandbox({ "a.txt": "committed" });
  await rm(join(repo, "a.txt"));
  assert.equal((await git.gitDiscardFile(repo, null, "a.txt")).code, 0);
  assert.equal(await read("a.txt"), "committed");
});

test("discarding [id].tsx leaves the files its name would match as a pattern alone", async () => {
  const { repo, git, write, read } = await repoSandbox({ "[id].tsx": "route", "d.tsx": "other" });
  await write("[id].tsx", "changed");
  await write("d.tsx", "changed too");
  assert.equal((await git.gitDiscardFile(repo, null, "[id].tsx")).code, 0);
  assert.equal(await read("[id].tsx"), "route");
  assert.equal(await read("d.tsx"), "changed too");
});

test("without a Trash nothing is discarded until it is asked for as permanent", async () => {
  const { repo, git, write, read } = await repoSandbox({ "a.txt": "committed" }, { withTrash: false });
  await write("a.txt", "work");
  await write("new.txt", "work");

  assert.equal((await git.gitDiscardFile(repo, null, "a.txt")).noTrash, true);
  assert.equal((await git.gitDiscardFile(repo, null, "new.txt", { untracked: true })).noTrash, true);
  assert.deepEqual([await read("a.txt"), await read("new.txt")], ["work", "work"]);

  await git.gitDiscardFile(repo, null, "a.txt", { permanent: true });
  await git.gitDiscardFile(repo, null, "new.txt", { untracked: true, permanent: true });
  assert.equal(await read("a.txt"), "committed");
  await assert.rejects(read("new.txt"), { code: "ENOENT" });
});

test("discarding never moves a whole folder away", async () => {
  const { repo, trash, git, write, read } = await repoSandbox({ "a.txt": "x" });
  await mkdir(join(repo, "nested"));
  await write("nested/work.txt", "work");
  assert.notEqual((await git.gitDiscardFile(repo, null, "nested/", { untracked: true })).code, 0);
  assert.equal(await read("nested/work.txt"), "work");
  assert.deepEqual(await readdir(trash), []);
});

test("a dropped stash can be brought back with the command that is shown", async () => {
  const { repo, run, git, write, read } = await repoSandbox({ "a.txt": "committed" });
  await write("a.txt", "stashed work");
  await run("stash", "push", "-qm", "wip");

  const [stash] = (await git.getGitRefs(repo, null)).stashes;
  const res = await git.gitStashDrop(repo, null, stash);
  assert.equal(await run("stash", "list"), "");
  assert.match(res.undoCommand, /^git stash store [0-9a-f]{40}$/);

  await run(...res.undoCommand.split(" ").slice(1));
  await run("stash", "pop");
  assert.equal(await read("a.txt"), "stashed work");
});

async function threeStashes() {
  const box = await repoSandbox({ "a.txt": "a", "b.txt": "b", "c.txt": "c" });
  for (const name of ["a", "b", "c"]) {
    await box.write(`${name}.txt`, `${name} work`);
    await box.run("stash", "push", "-qm", name);
  }
  const { stashes } = await box.git.getGitRefs(box.repo, null);
  return { ...box, stashNamed: (name) => stashes.find((s) => s.message.endsWith(`: ${name}`)) };
}

test("popping a stash takes the one that was picked, not the newest", async () => {
  const { repo, run, git, read, stashNamed } = await threeStashes();
  assert.equal((await git.gitStashPop(repo, null, stashNamed("a"))).code, 0);
  assert.deepEqual([await read("a.txt"), await read("c.txt")], ["a work", "c"]);
  assert.deepEqual((await run("stash", "list", "--format=%gs")).split("\n"), ["On main: c", "On main: b"]);
});

test("a stash that moved since it was listed is left alone", async () => {
  const { repo, run, git, read, stashNamed } = await threeStashes();
  await run("stash", "drop", "-q", "stash@{0}");
  for (const action of [git.gitStashPop, git.gitStashApply, git.gitStashDrop]) {
    const res = await action(repo, null, stashNamed("b"));
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /list changed/);
  }
  assert.deepEqual([await read("a.txt"), await read("b.txt")], ["a", "b"]);
  assert.deepEqual((await run("stash", "list", "--format=%gs")).split("\n"), ["On main: b", "On main: a"]);
});

test("the buttons act on their own row, and Drop asks for a second click", async () => {
  const stashes = ["a", "b"].map((c, i) => ({ id: `stash@{${i}}`, hash: c.repeat(40), message: c }));
  const events = [];
  const { View, cx } = await harness({
    notify: (n) => events.push(["toast", n]),
    exec: async (cmd, args) => {
      events.push(["exec", cmd, args]);
      const listed = stashes.find((s) => args.includes("rev-parse") && args.includes(s.id));
      return { code: 0, stdout: listed ? `${listed.hash}\n` : "", stderr: "" };
    },
  });
  const view = new View();
  view.init({}, cx);
  view.status = { isRepo: true };
  const ran = (command) =>
    events.filter((e) => e[0] === "exec" && e[2][0] === "stash" && e[2][1] === command).map((e) => e[2][2]);
  const click = async (method, stash) => {
    view[method](stash, cx);
    await new Promise((r) => setTimeout(r, 10));
    view.status = { isRepo: true };
  };

  await click("doStashPop", stashes[1]);
  assert.deepEqual(ran("pop"), ["stash@{1}"]);
  await click("doStashApply", stashes[1]);
  assert.deepEqual(ran("apply"), ["stash@{1}"]);

  await click("doStashDrop", stashes[0]);
  await click("doStashDrop", stashes[1]);
  assert.deepEqual(ran("drop"), []);
  await click("doStashDrop", stashes[1]);
  assert.deepEqual(ran("drop"), ["stash@{1}"]);
  assert.match(events.find((e) => e[0] === "toast")[1].body, new RegExp(`git stash store ${stashes[1].hash}`));
  await click("doStashDrop", stashes[1]);
  assert.equal(ran("drop").length, 1);
});

test("on a machine without a Trash, Discard asks again before losing the file", async () => {
  const discards = [];
  const { View, cx } = await harness({
    exec: async (cmd, args) => {
      if (cmd !== "sh") return { code: 0, stdout: "", stderr: "" };
      discards.push(args.includes("permanent"));
      return { code: args.includes("permanent") ? 0 : 18, stdout: "", stderr: "" };
    },
  });
  const view = new View();
  view.init({}, cx);
  const click = async (path) => {
    view.status = { isRepo: true };
    view.doDiscard(path, false, cx);
    await new Promise((r) => setTimeout(r, 10));
  };

  await click("a.txt");
  assert.match(view.note, /No Trash/);
  await click("b.txt");
  assert.deepEqual(discards, [false, false]);
  await click("b.txt");
  assert.deepEqual(discards, [false, false, true]);
});
