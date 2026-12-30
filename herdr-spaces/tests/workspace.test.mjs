import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

async function workspace(mod, read = async () => ({ code: 1 }), { secondSpace = false, sidebarWidth = null } = {}) {
  const elements = new Map(), state = new Map(), orders = [], events = [], timers = [];
  const focus = { space: "s", tab: "tab", pane: "p1" };
  const tabs = [{ id: "tab", index: 1, active: true, name: "Repo", named: true }, { id: "next", index: 2, name: "Next", named: true }];
  const blocks = [{ id: "spaces" }, { id: "sessions", hidden: true }, { id: "agents" }];
  const space = { id: "s", name: "Space", active: true, tabs };
  const spaces = [space];
  const panes = ["p1", "p2", "p3"].map((pane, i) => ({
    pane, tab: i === 2 ? "next" : "tab", terminal: "t" + i,
    program: { name: "Codex", agent: true }, name: i === 1 ? "Review" : null,
    status: ["idle", "blocked", "working"][i],
  }));
  if (secondSpace) {
    spaces.push({ id: "other", name: "Other Space", active: false, tabs: [
      { id: "other-tab", index: 1, name: "Other repository", named: true, active: true },
    ] });
    panes.push({ pane: "p4", tab: "other-tab", terminal: "t3", program: { name: "Claude", agent: true }, status: "idle" });
  }
  const pending = [], terminals = [], images = [], svgs = [];
  const cx = {
    notify() {}, stop_propagation() {}, spawn(task) { pending.push(task(cx)); },
    timer: { every() {}, after: (_, fn) => timers.push(fn) },
  };
  const api = {
    spaces: () => spaces, machines: () => [], panes: () => panes, focused: () => focus,
    agents: () => panes.map(p => ({ ...p, address: p.terminal, space: "s", space_name: "Space", pane_name: p.name })),
    setAgentOrder: order => orders.push(Array.from(order)), terminals: () => terminals,
    keys: () => [], theme: () => ({}), shared: key => state.get(key), setShared: (key, value) => state.set(key, value),
    layout: () => ({ children: sidebarWidth === null ? blocks : [{ id: "sidebar", size: { px: sidebarWidth }, children: blocks }] }), props: () => ({ workspaceTree: true, workspaceNav: true }),
    run(cmd, args) {
      events.push([cmd, { ...args }]);
      if (cmd === "layout.show" || cmd === "layout.hide") blocks.find(b => b.id === args.id).hidden = cmd === "layout.hide";
    },
    setBadge() {}, openOverlay() {}, closeOverlay() {}, window() {}, exec: read, hc: async () => ({ code: 1 }), watchFolder() {}, appHome: () => "/app", settings: () => ({ zoom: 1 }),
  };
  function element() {
    const node = new Proxy({ childNodes: [] }, { get: (target, key) => {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "when" && args[0]) args[1](node);
        if (key === "child") target.childNodes.push(args[0]);
        if (key === "children") target.childNodes.push(...args[0]);
        if (key === "id") elements.set(args[0], target);
        if (key === "on_click" || key === "on_hover" || key === "tooltip") target[key] = args[0];
        return node;
      };
    } });
    return node;
  }
  const context = vm.createContext({ localStorage: { getItem() {}, setItem() {}, removeItem() {} } });
  const imports = { herdr: api, "gpui-kit": { View: class {}, div: element, svg: path => { svgs.push(path); return element(); }, image: path => { images.push(path); return element(); } }, "gpui-base": { HoverCard: { new: element }, v_flex: element, h_flex: element } };
  const code = await readFile(new URL(mod, import.meta.url), "utf8");
  const source = new vm.SourceTextModule(code, { context });
  await source.link(name => new vm.SyntheticModule(Object.keys(imports[name]), function () {
    for (const [key, value] of Object.entries(imports[name])) this.setExport(key, value);
  }, { context }));
  await source.evaluate();
  const view = new source.namespace.default();
  view.init({}, cx);
  const draw = () => { elements.clear(); view.render(cx); };
  draw();
  return { images, svgs, terminals, focus, state, tabs, spaces, orders, events, elements, timers, draw, panes, cx, pending, view, paneRects: source.namespace.paneRects,
    click: id => elements.get(id).on_click({}, cx),
    hover: (id, on) => elements.get(id).on_hover(on, cx) };
}

const tree = "../mods/enhanced-spaces/main.js";
test("same-program siblings preview and focus by exact pane id, never by title", async () => {
  const h = await workspace(tree);
  assert.match(h.elements.get("workspace-pane-p2").tooltip, /Space \/ 1  Repo \/ Review/);
  h.hover("workspace-pane-p2", true);
  h.timers.pop()();
  assert.equal(h.state.get("workspace.previewPane"), "p2");
  assert.equal(h.events.length, 0);
  h.click("workspace-pane-p2");
  assert.deepEqual(h.events.at(-1), ["pane.focus", { pane: "p2" }]);
  assert.equal(h.state.get("workspace.previewPane"), null);
});
test("quick hover cancels preview, focus reopens folded ancestors and other tabs cannot preview", async () => {
  const h = await workspace(tree);
  h.hover("workspace-pane-p2", true);
  h.hover("workspace-pane-p2", false);
  h.timers.pop()();
  assert.ok(!h.state.get("workspace.previewPane"));
  h.hover("workspace-pane-p3", true);
  assert.equal(h.timers.length, 0);
  h.click("expand-space-s");
  h.draw();
  assert.ok(!h.elements.has("workspace-pane-p2"));
  h.focus.pane = "p2";
  h.draw();
  assert.ok(h.elements.has("workspace-pane-p2"));
});
function focusPane(h, paneId, spaceId = "s") {
  const pane = h.panes.find(p => p.pane === paneId);
  assert.ok(pane, `Fixture pane ${paneId} must exist`);
  Object.assign(h.focus, { space: spaceId, tab: pane.tab, pane: paneId });
  for (const space of h.spaces) {
    space.active = space.id === spaceId;
    if (space.active) for (const tab of space.tabs) tab.active = tab.id === pane.tab;
  }
  h.draw();
}

function addSibling(h, tab, pane) {
  h.panes.push({ pane, tab, terminal: `terminal-${pane}`, program: { name: "Codex", agent: true }, status: "idle" });
  h.draw();
}

function visibleText(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  return (node?.childNodes ?? []).map(visibleText).join(" ");
}

test("single-pane Tab has one combined row that focuses its exact Pane", async () => {
  const h = await workspace(tree);
  assert.ok(h.elements.has("workspace-pane-p3"));
  assert.ok(!h.elements.has("workspace-tab-next"), "The Tab does not duplicate its only Pane");
  assert.ok(!h.elements.has("expand-tab-next"), "A single-pane Tab needs no disclosure");
  h.click("workspace-pane-p3");
  assert.deepEqual(h.events.at(-1), ["pane.focus", { pane: "p3" }]);
  focusPane(h, "p3");
  assert.ok(h.elements.has("workspace-pane-p3"));
  assert.ok(!h.elements.has("workspace-tab-next"));
});

test("Tab navigation preserves expanded split tabs after leaving them", async () => {
  const h = await workspace(tree);
  addSibling(h, "next", "next-sibling");
  assert.ok(h.elements.has("workspace-pane-p1"));
  focusPane(h, "p3");
  assert.ok(h.elements.has("workspace-pane-p3"), "The destination Tab opens");
  assert.ok(h.elements.has("workspace-pane-next-sibling"));
  assert.ok(h.elements.has("workspace-pane-p1"), "The previously visible split Tab stays open");
  assert.ok(h.elements.has("workspace-pane-p2"));
  focusPane(h, "p1");
  assert.ok(h.elements.has("workspace-pane-p3"), "Returning does not fold the Tab just left");
  assert.ok(h.elements.has("workspace-pane-next-sibling"));
});

test("Space navigation preserves expanded source and destination split branches", async () => {
  const h = await workspace(tree, undefined, { secondSpace: true });
  addSibling(h, "other-tab", "other-sibling");
  focusPane(h, "p4", "other");
  assert.ok(h.elements.has("workspace-tab-other-tab"));
  assert.ok(h.elements.has("workspace-pane-p4"), "Focusing another Space opens its ancestors");
  assert.ok(h.elements.has("workspace-pane-other-sibling"));
  assert.ok(h.elements.has("workspace-pane-p1"), "The source Space and its Tab stay expanded");
  assert.ok(h.elements.has("workspace-pane-p2"));
  focusPane(h, "p1");
  assert.ok(h.elements.has("workspace-pane-p4"), "The other Space stays expanded after returning");
  assert.ok(h.elements.has("workspace-pane-other-sibling"));
  assert.ok(h.elements.has("workspace-pane-p1"));
});

test("resuming into a combined Session Tab preserves existing expanded split tabs", async () => {
  const h = await workspace(tree);
  addSibling(h, "next", "next-sibling");
  h.click("expand-tab-next");
  h.draw();
  assert.ok(!h.elements.has("workspace-pane-p3"));
  h.click("expand-tab-next");
  h.draw();
  assert.ok(h.elements.has("workspace-pane-p3"));
  h.tabs.push({ id: "resumed", index: 3, name: "Resumed Session", named: true });
  h.panes.push({ pane: "resumed-pane", tab: "resumed", terminal: "resumed-terminal", program: { name: "Codex", agent: true } });
  focusPane(h, "resumed-pane");
  assert.ok(h.elements.has("workspace-pane-resumed-pane"), "The new Session Tab has a combined row");
  assert.ok(!h.elements.has("workspace-tab-resumed"));
  assert.ok(h.elements.has("workspace-pane-p1"), "The formerly selected split Tab stays open");
  assert.ok(h.elements.has("workspace-pane-p2"));
  assert.ok(h.elements.has("workspace-pane-p3"), "An explicitly expanded sibling stays open");
  assert.ok(h.elements.has("workspace-pane-next-sibling"));
});

test("manually collapsed non-target split tabs and spaces stay collapsed across navigation", async () => {
  const h = await workspace(tree, undefined, { secondSpace: true });
  addSibling(h, "next", "next-sibling");
  addSibling(h, "other-tab", "other-sibling");
  assert.ok(h.elements.has("workspace-pane-p3"));
  h.click("expand-tab-next");
  h.draw();
  focusPane(h, "p4", "other");
  assert.ok(h.elements.has("workspace-tab-next"), "The old Space remains open");
  assert.ok(!h.elements.has("workspace-pane-p3"), "The explicitly folded non-target Tab stays folded");
  assert.ok(!h.elements.has("workspace-pane-next-sibling"));
  h.click("expand-space-other");
  h.draw();
  assert.ok(!h.elements.has("workspace-tab-other-tab"));
  focusPane(h, "p2");
  assert.ok(!h.elements.has("workspace-tab-other-tab"), "The explicitly folded non-target Space stays folded");
  assert.ok(!h.elements.has("workspace-pane-p3"));
  focusPane(h, "p4", "other");
  assert.ok(h.elements.has("workspace-pane-p4"), "Focusing a folded destination still opens its ancestors");
  assert.ok(h.elements.has("workspace-pane-other-sibling"));
});

test("an expanded inactive split Tab remains expanded after merging and splitting again", async () => {
  const h = await workspace(tree);
  focusPane(h, "p3");
  assert.ok(h.elements.has("workspace-pane-p1"));
  h.panes.splice(h.panes.findIndex(p => p.pane === "p2"), 1);
  h.draw();
  assert.ok(!h.elements.has("workspace-pane-p2"));
  assert.ok(h.elements.has("workspace-pane-p1"));
  assert.ok(!h.elements.has("workspace-tab-tab"));
  addSibling(h, "tab", "replacement");
  assert.ok(h.elements.has("workspace-tab-tab"));
  assert.ok(h.elements.has("workspace-pane-p1"), "The expanded state survives a merge and split");
  assert.ok(h.elements.has("workspace-pane-replacement"));
});

test("a collapsed inactive split Tab stays collapsed after merging and splitting again", async () => {
  const h = await workspace(tree);
  focusPane(h, "p3");
  h.click("expand-tab-tab");
  h.draw();
  assert.ok(!h.elements.has("workspace-pane-p1"));
  h.panes.splice(h.panes.findIndex(p => p.pane === "p2"), 1);
  h.draw();
  assert.ok(h.elements.has("workspace-pane-p1"), "The remaining single Pane has a combined row");
  addSibling(h, "tab", "replacement");
  assert.ok(h.elements.has("workspace-tab-tab"));
  assert.ok(!h.elements.has("workspace-pane-p1"), "The manually collapsed state survives a merge and split");
  assert.ok(!h.elements.has("workspace-pane-replacement"));
});

test("agent rows expose visible status text for all four states", async () => {
  const h = await workspace(tree);
  const labels = { working: "執行中", blocked: "待確認", done: "完成", idle: "閒置" };
  for (const paneId of ["p2", "p3"]) {
    const pane = h.panes.find(p => p.pane === paneId);
    for (const [status, label] of Object.entries(labels)) {
      pane.status = status;
      h.draw();
      const row = h.elements.get(`workspace-pane-${paneId}`);
      assert.ok(row, `${paneId} must be visible`);
      const text = visibleText(row);
      assert.ok(text.includes(label), `${paneId} ${status} must have visible ${label} text`);
      for (const other of Object.values(labels).filter(value => value !== label)) assert.ok(!text.includes(other));
    }
  }
});

test("pure shell rows do not show agent status text", async () => {
  const h = await workspace(tree);
  for (const paneId of ["p2", "p3"]) {
    Object.assign(h.panes.find(p => p.pane === paneId), {
      program: { name: "zsh", shell: true, agent: false }, status: null,
    });
    h.draw();
    const row = h.elements.get(`workspace-pane-${paneId}`);
    assert.ok(row, `${paneId} shell must be visible`);
    const text = visibleText(row);
    for (const label of ["執行中", "待確認", "完成", "閒置"]) assert.ok(!text.includes(label));
  }
});

test("Workspace, Activity and Sessions publish identical priority order for agent shortcuts", async () => {
  const h = await workspace("../../herdr-agents/mods/enhanced-agents/main.js");
  for (const id of ["agents", "sessions", "spaces"]) {
    h.click("workspace-view-" + id);
    h.draw();
    assert.equal(h.elements.has("ag-t1"), id === "agents");
  }
  assert.deepEqual(h.orders, Array(4).fill(["t1", "t2", "t0"]));
  assert.ok(h.events.every(([name]) => name.startsWith("layout.")));
});

const leaf = (id, weight = 1) => ({ type: "block", weight, id });
const horizontal = { type: "row", children: [leaf("p2"), leaf("p1")] };

test("nested map uses Core direction and weights, including a different order than panes()", async () => {
  const { panes, paneRects } = await workspace(tree);
  const root = { type: "row", children: [
    leaf("p3", 3),
    { type: "column", weight: 2, children: [leaf("p1"), leaf("p2", 2)] },
  ] };
  const result = paneRects(root, panes, 300, 180);
  assert.deepEqual(Array.from(result, r => [r.pane.pane, r.x, r.y, r.w, r.h]), [
    ["p3", 0, 0, 180, 180], ["p1", 180, 0, 120, 60], ["p2", 180, 60, 120, 120],
  ]);
});

test("unknown, duplicate, stale or tiny leaves never imply a position", async () => {
  const { panes, paneRects } = await workspace(tree);
  const pair = panes.slice(0, 2);
  assert.equal(paneRects(horizontal, panes, 336, 180), null);
  for (const child of [leaf("missing"), leaf("p1"), leaf("p2", 0), leaf("p2", 0.01), { type: "stack", weight: 1 }]) {
    assert.equal(paneRects({ type: "row", children: [leaf("p1"), child] }, pair, 336, 180), null);
  }
});

test("hover is debounced, then map click focuses the full ID only while live", async () => {
  const calls = [];
  const h = await workspace(tree, async (...args) => {
    calls.push(args);
    return { code: 0, stdout: JSON.stringify(horizontal) };
  });
  const id = "workspace-tab-tab";
  h.hover(id, true);
  h.hover(id, false);
  h.timers.pop()(h.cx);
  assert.equal(calls.length, 0);
  h.hover(id, true);
  h.timers.pop()(h.cx);
  await Promise.all(h.pending);
  h.draw();
  assert.equal(calls[0][0], "python3");
  assert.deepEqual(Array.from(calls[0][1]), ["/app/mods/enhanced-spaces/pane_map.py", "tab"]);
  h.hover("map-pane-p2", true);
  h.timers.pop()();
  assert.equal(h.state.get("workspace.previewPane"), "p2");
  assert.equal(h.events.length, 0);
  h.click("map-pane-p2");
  assert.equal(h.state.get("workspace.previewPane"), null);
  h.panes.splice(1, 1);
  h.click("map-pane-p2");
  assert.deepEqual(h.events, [["pane.focus", { pane: "p2" }]]);
  h.draw();
  assert.ok(!h.elements.has("map-pane-p2"));
});

test("late response cannot replace the map of another machine", async () => {
  const reads = [];
  const h = await workspace(tree, (_, args) => new Promise(resolve => reads.push({ args, resolve })));
  h.hover("workspace-tab-tab", true);
  h.timers.pop()(h.cx);
  h.view.requestMap("dev/tab", "dev", true, h.cx);
  h.timers.pop()(h.cx);
  assert.deepEqual(Array.from(reads[1].args).slice(1), ["dev/tab", "dev"]);
  reads[1].resolve({ code: 1 });
  reads[0].resolve({ code: 0, stdout: JSON.stringify(horizontal) });
  await Promise.all(h.pending);
  assert.equal(h.view.mapSnapshot.tab, "dev/tab");
  assert.equal(h.view.mapSnapshot.root, null);
});

test("Activity uses the same four status labels without exposing raw pane IDs in the row", async () => {
  const h = await workspace("../../herdr-agents/mods/enhanced-agents/main.js");
  h.click("workspace-view-agents");
  for (const [status, label] of Object.entries({ working: "執行中", blocked: "待確認", done: "完成", idle: "閒置" })) {
    h.panes[0].status = status;
    h.draw();
    const row = h.elements.get("ag-t0");
    assert.ok(visibleText(row).includes(label));
    assert.ok(!visibleText(row).includes("p1"));
    assert.ok(row.tooltip.includes("p1"));
  }
});

test("Workspace lists live children under single and split panes and peeks by address", async () => {
  const h = await workspace(tree);
  h.terminals.push(
    { address: "a", parent: "t0", state: "live", name: "neon-explore-58d9" },
    { address: "b", parent: "a", state: "live", status: "working" },
    { address: "c", parent: "t2", state: "live" },
    { address: "d", parent: "t0", state: "finished" },
    { address: "t1", parent: "t0", state: "live" },
  );
  h.draw();
  const children = () => [...h.elements.keys()].filter(id => id.startsWith("workspace-child-"));
  assert.deepEqual(children(), ["workspace-child-a", "workspace-child-b", "workspace-child-c"]);
  assert.equal(h.elements.get("workspace-child-a").tooltip, "neon-explore-58d9 / a");
  h.click("workspace-child-a");
  assert.deepEqual(h.events.at(-1), ["terminal.peek", { terminal: "a" }]);
  h.click("expand-tab-tab");
  h.draw();
  assert.deepEqual(children(), ["workspace-child-c"]);
  h.terminals[2].state = "finished";
  h.draw();
  assert.deepEqual(children(), []);
});

test("Activity and Workspace show Team identity and status, keeping the hc name in the tooltip", async () => {
  for (const [mod, id] of [[tree, "workspace-child-k"], ["../../herdr-agents/mods/enhanced-agents/main.js", "sub-k"]]) {
    const h = await workspace(mod);
    if (mod !== tree) h.click("workspace-view-agents");
    const child = { address: "k", parent: "t0", name: "neon-explore-1234", state: "live",
      labels: { owner: "control-plane", provider: "agy", model: "neon", role: "explore" },
      report: { msg: "read_file" }, status: "working" };
    h.terminals.push(child);
    h.draw();
    const row = h.elements.get(id);
    assert.ok(h.images.includes("custom-icons/antigravity.svg"));
    assert.match(visibleText(row), /Neon · Explore/);
    assert.doesNotMatch(visibleText(row), /1234/);
    assert.match(row.tooltip, /read_file.*neon-explore-1234/);
    assert.match(visibleText(row), /執行中/);
    child.status = "error";
    h.draw();
    assert.match(visibleText(h.elements.get(id)), /失敗/);
    child.labels.owner = "other";
    h.draw();
    assert.match(visibleText(h.elements.get(id)), /neon-explore-1234/);
  }
});

const agentsMod = "../../herdr-agents/mods/enhanced-agents/main.js";
const reportWorking = (address, msg, extra = {}) =>
  ({ address, state: "live", status: "working", report: { app: "claude-code", state: "working", msg }, ...extra });

test("an agent with only background shells left shows 背景中 instead of 執行中 in both views", async () => {
  for (const [mod, id] of [[tree, "workspace-pane-p3"], [agentsMod, "ag-t2"]]) {
    const h = await workspace(mod);
    if (mod === agentsMod) h.click("workspace-view-agents");
    for (const [msg, label] of [
      ["1 shell still running", "背景中"],
      ["12 shells still running", "背景中"],
      ["Reading files", "執行中"],
      ["1 shell, 1 agent still running", "執行中"],
      ["Check why 1 shell still running", "執行中"],
      [undefined, "執行中"],
    ]) {
      h.terminals.splice(0, h.terminals.length, reportWorking("t2", msg));
      h.draw();
      const text = visibleText(h.elements.get(id));
      assert.ok(text.includes(label), `${id} "${msg}" must show ${label}, got ${text}`);
      assert.ok(!text.includes(label === "背景中" ? "執行中" : "背景中"));
    }
  }
});

test("a leftover background shell message never hides a state that needs attention", async () => {
  for (const [mod, id] of [[tree, "workspace-pane-p3"], [agentsMod, "ag-t2"]]) {
    const h = await workspace(mod);
    if (mod === agentsMod) h.click("workspace-view-agents");
    h.panes[2].status = "blocked";
    h.terminals.push(reportWorking("t2", "1 shell still running"));
    h.draw();
    assert.match(visibleText(h.elements.get(id)), /待確認/);
  }
});

test("sub-agents with only background shells left show 背景中 in both views", async () => {
  for (const [mod, id] of [[tree, "workspace-child-k"], [agentsMod, "sub-k"]]) {
    const h = await workspace(mod);
    if (mod === agentsMod) h.click("workspace-view-agents");
    h.terminals.push(reportWorking("k", "2 shells still running", { parent: "t0",
      labels: { owner: "control-plane", provider: "claude", model: "opus", role: "implement" } }));
    h.draw();
    assert.match(visibleText(h.elements.get(id)), /背景中/);
  }
});

test("a collapsed split Tab shows 背景中 only when none of its agents is really working", async () => {
  const h = await workspace(tree);
  h.tabs[0].status = "working";
  h.panes[0].status = "working";
  h.panes[1].status = "idle";
  h.terminals.push(reportWorking("t0", "1 shell still running"));
  h.click("expand-tab-tab");
  h.draw();
  assert.match(visibleText(h.elements.get("workspace-tab-tab")), /背景中/);
  h.panes[1].status = "working";
  h.draw();
  assert.match(visibleText(h.elements.get("workspace-tab-tab")), /執行中/);
});

test("Activity ranks background agents after working ones and before idle ones", async () => {
  const h = await workspace(agentsMod);
  h.click("workspace-view-agents");
  h.state.set("agents.sort", "priority");
  h.panes[0].status = "working";
  h.panes[1].status = "idle";
  h.terminals.push(reportWorking("t0", "1 shell still running"));
  h.draw();
  assert.deepEqual(h.orders.at(-1), ["t2", "t0", "t1"]);
});

test("a collapsed split Tab stays 執行中 while a pane-less sub-agent is working", async () => {
  const h = await workspace(tree);
  h.tabs[0].status = "working";
  h.panes[0].status = "working";
  h.panes[1].status = "idle";
  h.terminals.push(reportWorking("t0", "1 shell still running"), reportWorking("k", "Reading files", { parent: "t0" }));
  h.click("expand-tab-tab");
  h.draw();
  assert.match(visibleText(h.elements.get("workspace-tab-tab")), /執行中/);
});

test("a collapsed split Tab shows 背景中 when only a pane-less sub-agent has background shells", async () => {
  const h = await workspace(tree);
  h.tabs[0].status = "working";
  h.panes[0].status = "idle";
  h.panes[1].status = "idle";
  h.terminals.push(reportWorking("k", "1 shell still running", { parent: "t0" }));
  h.click("expand-tab-tab");
  h.draw();
  assert.match(visibleText(h.elements.get("workspace-tab-tab")), /背景中/);
});

test("the narrow Activity rail marks background agents with the terminal icon, not the idle ring or spinner", async () => {
  const h = await workspace(agentsMod, undefined, { sidebarWidth: 48 });
  h.click("workspace-cycle");
  const icons = () => {
    h.svgs.length = 0;
    h.draw();
    return h.svgs.filter(path => /\/(terminal|spinner)\.svg$/.test(path));
  };
  assert.deepEqual(icons(), ["mods/workspace-chrome/spinner.svg"]);
  h.terminals.push(reportWorking("t2", "1 shell still running"));
  assert.deepEqual(icons(), ["mods/workspace-chrome/terminal.svg"]);
});

test("the top tab bar shows the terminal icon for background shells and spins only for real work", async () => {
  const h = await workspace("../../herdr-tabs/mods/enhanced-tabs/main.js");
  const statusIcons = () => {
    h.svgs.length = 0;
    h.draw();
    return h.svgs.filter(path => /\/(terminal|spinner)\.svg$/.test(path)).map(path => path.split("/").at(-1));
  };
  h.tabs[0].status = "working";
  h.panes[0].status = "working";
  h.panes[1].status = "idle";
  assert.deepEqual(statusIcons(), ["spinner.svg"]);
  h.terminals.push(reportWorking("t0", "1 shell still running"));
  assert.deepEqual(statusIcons(), ["terminal.svg"]);
  h.panes[1].status = "working";
  assert.deepEqual(statusIcons(), ["spinner.svg"]);
  h.panes[1].status = "idle";
  assert.deepEqual(statusIcons(), ["terminal.svg"]);
  h.terminals.push(reportWorking("k", "Reading files", { parent: "t0" }));
  assert.deepEqual(statusIcons(), ["spinner.svg"]);
  h.panes[0].status = "idle";
  h.terminals.splice(0, 2, reportWorking("k", "1 shell still running", { parent: "t0" }));
  assert.deepEqual(statusIcons(), ["terminal.svg"]);
  h.terminals[0].state = "finished";
  assert.deepEqual(statusIcons(), ["spinner.svg"]);
  h.tabs[0].status = "blocked";
  assert.deepEqual(statusIcons(), []);
});
