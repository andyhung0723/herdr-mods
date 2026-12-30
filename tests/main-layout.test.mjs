// Draws the sidebar mods in the main layout that Herdr 0.1.21 has, and in an older one.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const AGENTS = "../herdr-agents/mods/enhanced-agents/main.js";
const SPACES = "../herdr-spaces/mods/enhanced-spaces/main.js";
const CLOCK = "../herdr-chrome/mods/enhanced-workspace-chrome/main.js";

const block = (id, mod, props) => ({ id, type: "block", content: { mod, ...(props && { props }) } });

function sidebarOf(width, top) {
  const lists = {
    id: "sidebar-lists",
    type: "column",
    children: [
      block("spaces", "enhanced-spaces"),
      block("agents", "enhanced-agents"),
      { ...block("sessions", "agent-sessions"), hidden: true },
    ],
  };
  // Not the row at the top, although the same mod draws it
  const footer = block("sidebar-footer", "sheet-side", { part: "foot" });
  return {
    id: "root",
    type: "row",
    children: [
      { id: "sidebar", type: "column", size: { px: width }, children: [...top, lists, footer] },
      { id: "work", type: "column", children: [] },
    ],
  };
}

const today = (width = 268) =>
  sidebarOf(width, [block("sidebar-top", "sheet-side", { part: "top" }), block("brand", "enhanced-workspace-chrome")]);
const older = (width = 276) => sidebarOf(width, [block("brand", "enhanced-workspace-chrome")]);

const MAC = { platform: "macos", titlebar: "none", fullscreen: false, visible: true };
const RAIL = 76;

async function draw(mod, { tree = today(), window = MAC, props = {}, saved = {}, keys = [] } = {}) {
  const ran = [];
  const shared = new Map(Object.entries({ layout: "main-popup", ...saved }));

  function element() {
    const node = { style: {}, childNodes: [] };
    const proxy = new Proxy(node, {
      get(target, key) {
        if (key in target) return target[key];
        return (...args) => {
          if (key === "when") {
            if (args[0]) args[1](proxy);
          } else if (key === "child") node.childNodes.push(args[0]);
          else if (key === "children") node.childNodes.push(...args[0]);
          else node.style[key] = args[0] ?? true;
          return proxy;
        };
      },
    });
    return proxy;
  }

  const herdr = {
    run: (command, args) => ran.push([command, { ...args }]),
    layout: () => tree,
    window: () => window,
    props: () => props,
    keys: () => keys,
    shared: (key) => shared.get(key) ?? null,
    setShared: (key, value) => shared.set(key, value),
    theme: () => ({ hover: "hover", selected: "selected", dim: "dim", foreground: "foreground", border: "border" }),
    spaces: () => [{ id: "s", name: "shop", active: true, tabs: [] }],
    settings: () => ({ zoom: 1 }),
    updates: () => ({ app: { ready: false } }),
    appHome: () => "/app",
    exec: async () => ({ code: 1 }),
    hc: async () => ({ code: 1 }),
    focused: () => null,
  };
  for (const name of ["agents", "terminals", "panes", "machines"]) herdr[name] = () => [];
  for (const name of [
    "setAgentOrder",
    "setBadge",
    "openOverlay",
    "closeOverlay",
    "notify",
    "playSound",
    "watchFolder",
  ]) {
    herdr[name] = () => null;
  }
  const libraries = {
    herdr,
    "gpui-kit": { View: class {}, div: element, svg: element, image: element },
    "gpui-base": { HoverCard: { new: element }, v_flex: element, h_flex: element },
  };

  const context = vm.createContext({ localStorage: { getItem() {}, setItem() {}, removeItem() {} } });
  async function load(url) {
    const source = new vm.SourceTextModule(await readFile(url, "utf8"), { context });
    await source.link(async (name) => {
      if (name.startsWith(".")) return load(new URL(name, url));
      return new vm.SyntheticModule(
        Object.keys(libraries[name]),
        function () {
          for (const [key, value] of Object.entries(libraries[name])) this.setExport(key, value);
        },
        { context },
      );
    });
    return source;
  }
  const source = await load(new URL(mod, import.meta.url));
  await source.evaluate();

  const cx = { notify() {}, stop_propagation() {}, spawn() {}, timer: { every() {}, after() {} } };
  const view = new source.namespace.default();
  view.init({}, cx);
  const root = view.render(cx);
  const all = [];
  (function visit(node) {
    if (!node?.childNodes) return;
    all.push(node);
    node.childNodes.forEach(visit);
  })(root);
  const find = (id) => all.find((node) => node.style.id === id);
  return { root, ran, find, all, click: (id) => find(id).style.on_click({}, cx) };
}

const text = (node) => (node?.childNodes ? node.childNodes.map(text).join("") : String(node ?? ""));
const expandButtons = (drawn) => drawn.all.filter((node) => node.style.tooltip === "Expand sidebar");
const WIDTH_BEFORE = JSON.stringify(["sidebar.width", "main-popup"]);
const WIDTH_ELSEWHERE = JSON.stringify(["sidebar.width", "second"]);

test("a collapsed sidebar can be opened again with only the agent list installed", async () => {
  const tree = sidebarOf(RAIL, [block("sidebar-top", "sheet-side", { part: "top" })]);
  const drawn = await draw(AGENTS, { tree, saved: { [WIDTH_BEFORE]: 320, "sidebar.width": 290 } });
  assert.equal(expandButtons(drawn).length, 1);
  assert.equal(text(drawn.find("agents-expand")), "»");
  drawn.click("agents-expand");
  assert.deepEqual(drawn.ran, [["layout.resize", { id: "sidebar", px: 320 }]]);
});

test("the sidebar opens at Herdr's usual width when none was remembered for this layout", async () => {
  for (const saved of [{}, { [WIDTH_ELSEWHERE]: 320 }, { [WIDTH_BEFORE]: 60 }, { [WIDTH_BEFORE]: "320" }]) {
    for (const [mod, button] of [
      [AGENTS, "agents-expand"],
      [CLOCK, "sidebar-expand-btn"],
    ]) {
      const drawn = await draw(mod, { tree: today(RAIL), saved });
      drawn.click(button);
      assert.deepEqual(drawn.ran, [["layout.resize", { id: "sidebar", px: 268 }]]);
    }
  }
});

test("the agent list has no expand button when the sidebar is open or the layout is an older one", async () => {
  for (const tree of [today(), older(), older(48)]) {
    assert.equal(expandButtons(await draw(AGENTS, { tree })).length, 0);
  }
});

test("the collapsed Workspace view has one expand button, whichever list it shows", async () => {
  for (const shown of ["spaces", "agents", "sessions"]) {
    const tree = today(RAIL);
    const lists = tree.children[0].children.find((node) => node.id === "sidebar-lists");
    for (const list of lists.children) list.hidden = list.id !== shown && list.id !== "agents";
    const drawn = await draw(AGENTS, { tree, props: { workspaceNav: true } });
    assert.equal(expandButtons(drawn).length, 1, shown);
    assert.ok(drawn.find("workspace-cycle"));
    // The block is 42px high while another list is shown
    assert.equal(drawn.find("workspace-cycle").style.h + drawn.find("agents-expand").style.h, 42);
  }
});

test("the collapsed Workspace view of an older layout looks the same as before", async () => {
  const drawn = await draw(AGENTS, { tree: older(48), props: { workspaceNav: true } });
  assert.equal(expandButtons(drawn).length, 0);
  assert.equal(drawn.find("workspace-cycle").style.h, 42);
});

test("the space list keeps Herdr's search field", async () => {
  const keys = [
    { section: "terminal", keys: "cmd-k", action: "app.palette" },
    { section: "global", keys: "cmd-shift-p", action: "app.palette" },
  ];
  for (const props of [{}, { workspaceTree: true }]) {
    const drawn = await draw(SPACES, { keys, props });
    assert.equal(text(drawn.find("spaces-search")), "Search or run⇧⌘P");
    drawn.click("spaces-search");
    assert.deepEqual(drawn.ran, [["app.palette", {}]]);
  }
});

test("the search field shows its shortcut only when there is one and it fits", async () => {
  const shows = async (keys, width) => text((await draw(SPACES, { tree: today(width), keys })).find("spaces-search"));
  const bound = (...strokes) => strokes.map((stroke) => ({ section: "global", keys: stroke, action: "app.palette" }));
  assert.equal(await shows([], 268), "Search or run");
  assert.equal(await shows(bound(" "), 268), "Search or run");
  assert.equal(await shows(bound("cmd-k"), 200), "Search or run");
  assert.equal(await shows(bound("cmd-k"), 210), "Search or run⌘K");
  assert.equal(await shows(bound("ctrl-b space"), 268), "Search or run⌃B, Space");
  assert.equal(await shows(bound("alt-shift--"), 268), "Search or run⌥⇧-");
});

test("the space list leaves the search field out where Herdr draws it itself", async () => {
  const cases = {
    "full screen": { window: { ...MAC, fullscreen: true } },
    collapsed: { tree: today(RAIL) },
    linux: { window: { ...MAC, platform: "linux" } },
    "older layout": { tree: older() },
    "no window": { window: null },
  };
  for (const [name, options] of Object.entries(cases)) {
    assert.equal((await draw(SPACES, options)).find("spaces-search"), undefined, name);
  }
});

// The clock's block is 86px high
function heightOf({ style, childNodes }) {
  if (style.h) return style.h;
  const { pt = 0, pb = 0, gap = 0, border = 0, border_b = 0 } = style;
  const rows = childNodes.map(heightOf).reduce((sum, height) => sum + height, 0);
  return pt + rows + gap * (childNodes.length - 1) + pb + border * 2 + border_b;
}

test("the clock fits under Herdr's own row, which already has a fold button", async () => {
  for (const window of [MAC, { ...MAC, fullscreen: true }, { ...MAC, platform: "linux" }]) {
    const { root, find } = await draw(CLOCK, { window });
    assert.equal(find("sidebar-collapse-btn"), undefined);
    assert.ok(find("clock-row"));
    assert.equal(heightOf(root), 86);
  }
});

test("the collapsed clock fits in the same height and opens the sidebar", async () => {
  const drawn = await draw(CLOCK, { tree: today(RAIL), saved: { [WIDTH_BEFORE]: 320 } });
  assert.equal(heightOf(drawn.root), 86);
  drawn.click("sidebar-expand-btn");
  assert.deepEqual(drawn.ran, [["layout.resize", { id: "sidebar", px: 320 }]]);
});

test("the collapsed clock leaves the expand button out where Herdr draws it itself", async () => {
  const button = async (window, tree = today(RAIL)) =>
    (await draw(CLOCK, { tree, window })).find("sidebar-expand-btn") !== undefined;

  assert.equal(await button(MAC), true);
  assert.equal(await button({ ...MAC, fullscreen: true }), false);
  assert.equal(await button({ ...MAC, titlebar: "native" }), false);
  assert.equal(await button({ ...MAC, platform: "linux" }), false);
  assert.equal(await button({ ...MAC, fullscreen: true }, older(48)), true);
});

test("the agent list draws its own line only where the layout has none", async () => {
  const line = async (tree, props) => (await draw(AGENTS, { tree, props })).root.style.border_t;
  const activity = (tree) => {
    const lists = tree.children[0].children.find((node) => node.id === "sidebar-lists");
    for (const list of lists.children) list.hidden = list.id !== "agents";
    return tree;
  };

  assert.equal(await line(today()), undefined);
  assert.equal(await line(older()), 1);
  assert.equal(await line(activity(today()), { workspaceNav: true }), undefined);
  assert.equal(await line(activity(older()), { workspaceNav: true }), 1);
});

test("the clock of an older layout keeps its room for the window buttons and its fold button", async () => {
  const open = await draw(CLOCK, { tree: older() });
  assert.equal(open.root.style.pt, 28);
  open.click("sidebar-collapse-btn");
  const collapsed = await draw(CLOCK, { tree: older(48), saved: { "sidebar.width": 300 } });
  assert.equal(collapsed.root.style.pt, 26);
  collapsed.click("sidebar-expand-btn");
  assert.deepEqual(
    [open.ran, collapsed.ran],
    [
      [
        ["layout.resize", { id: "sidebar", px: 48 }],
        ["layout.resize", { id: "brand", px: 112 }],
      ],
      [
        ["layout.resize", { id: "sidebar", px: 300 }],
        ["layout.resize", { id: "brand", px: 122 }],
      ],
    ],
  );
});
