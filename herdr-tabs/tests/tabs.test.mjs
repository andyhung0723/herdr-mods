import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

test("enhanced-tabs - main.js keeps tab bar clean without panel buttons", () => {
  const mainPath = path.resolve(
    import.meta.dirname,
    "../mods/enhanced-tabs/main.js"
  );
  assert.equal(fs.existsSync(mainPath), true, "main.js must exist");
  const content = fs.readFileSync(mainPath, "utf-8");

  assert.doesNotMatch(content, /panelButton\(/);
  assert.match(content, /const tabNum = i \+ 1;/);
  assert.match(content, /displayName/);
});

test("enhanced-tabs and tool-dock - mod.json files exist and have valid place", () => {
  for (const modName of ["enhanced-tabs", "tool-dock"]) {
    const modJsonPath = path.resolve(
      import.meta.dirname,
      `../mods/${modName}/mod.json`
    );
    assert.equal(fs.existsSync(modJsonPath), true, `${modName}/mod.json must exist`);
    const data = JSON.parse(fs.readFileSync(modJsonPath, "utf-8"));
    assert.equal(data.place, "none");
  }
});

const PANEL_IDS = ["files", "changes", "context", "spectra", "services", "todo"];

test("tool-dock - renders fixed icon rail with tooltips and toggles panels without resizing layout", async () => {
  const events = [];
  const store = {};
  const sharedState = { "workspace.panels": ["files", "changes", "context", "spectra", "services", "todo"] };
  const layoutDoc = {
    id: "root",
    children: [
      { id: "panel", hidden: true, children: [{ id: "panel-body", active: "context", children: PANEL_IDS.map((id) => ({ id })) }] },
      { id: "tool-dock", size: { px: 48 } },
    ],
  };

  const makeEl = (type) => {
    const el = { _type: type, _id: null, _children: [], _text: [], _onHover: null, _onClick: null, _tooltip: null };
    const proxy = new Proxy(el, {
      get: (target, prop) => {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "child") return (c) => {
          if (typeof c === "string" || typeof c === "number") target._text.push(String(c));
          else if (c) target._children.push(c);
          return proxy;
        };
        if (prop === "children") return (arr) => {
          for (const c of arr || []) if (c) target._children.push(c);
          return proxy;
        };
        if (prop === "when") return (cond, fn) => {
          if (cond && typeof fn === "function") fn(proxy);
          return proxy;
        };
        if (prop === "tooltip") return (t) => { target._tooltip = t; return proxy; };
        if (prop === "on_hover") return (fn) => { target._onHover = fn; return proxy; };
        if (prop === "on_click") return (fn) => { target._onClick = fn; return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };

  const context = vm.createContext({
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
  });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [k, v] of Object.entries(values)) this.setExport(k, v);
      },
      { context }
    );

  const kit = synthetic({ View: class {}, div: () => makeEl("div"), svg: () => makeEl("svg") });
  const base = synthetic({ h_flex: () => makeEl("h_flex"), v_flex: () => makeEl("v_flex") });
  const herdr = synthetic({
    spaces: () => [{ id: "sp1", active: true }],
    run: (act, args) => events.push([act, args]),
    theme: () => ({ foreground: "#fff", muted: "#aaa", border: "#333", selected: "#222", hover: "#444", input: "#555" }),
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    layout: () => layoutDoc,
    updates: () => ({ app: { ready: true } }),
  });

  const code = fs.readFileSync(path.resolve(import.meta.dirname, "../mods/tool-dock/main.js"), "utf-8");
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr }[name]));
  await mod.evaluate();

  const ToolDock = mod.namespace.default;
  const cx = { timer: { every: () => {} }, notify: () => events.push(["notify"]) };
  const view = new ToolDock();
  view.init({}, cx);

  const collectText = (el) => {
    if (!el || typeof el !== "object") return [];
    const out = [...(el._text || [])];
    for (const c of el._children || []) out.push(...collectText(c));
    return out;
  };
  const findById = (el, id) => {
    if (!el || typeof el !== "object") return null;
    if (el._id === id) return el;
    for (const c of el._children || []) {
      const f = findById(c, id);
      if (f) return f;
    }
    return null;
  };

  // Fixed icon rail: icons only, tooltips for each tool, no layout.resize
  let rendered = view.render();
  assert.deepEqual(collectText(rendered), []);
  assert.equal(rendered._onHover, null, "Should not attach hover resize handler");
  for (const [id, label] of [
    ["files", "Files"],
    ["changes", "Git"],
    ["context", "Agent"],
    ["spectra", "Spectra"],
    ["services", "Services"],
    ["todo", "Todo"],
  ]) {
    assert.equal(findById(rendered, `panel-${id}`)?._tooltip, label);
  }
  for (const id of ["api", "db", "schedule"]) {
    assert.equal(findById(rendered, `panel-${id}`), null);
  }

  // A panel missing from the layout has nothing to open, so it gets no button
  const [panelBody] = layoutDoc.children[0].children;
  panelBody.children = panelBody.children.filter(({ id }) => id !== "context");
  rendered = view.render();
  assert.equal(findById(rendered, "panel-context"), null);
  assert.equal(findById(rendered, "panel-files")?._tooltip, "Files");
  store.panels = JSON.stringify({ sp1: "context" });
  layoutDoc.children[0].hidden = false;
  const reopened = new ToolDock();
  reopened.init({}, cx);
  reopened.space = "another";
  reopened.render();
  assert.equal(events.some(([a, args]) => a === "layout.select" && args?.child === "context"), false);
  layoutDoc.children[0].hidden = true;

  // Clicking Todo opens panel
  findById(rendered, "panel-todo")._onClick(null, cx);
  assert.ok(events.some(([a, args]) => a === "layout.select" && args?.stack === "panel-body" && args?.child === "todo"));
  assert.ok(events.some(([a, args]) => a === "layout.show" && args?.id === "panel"));
  assert.equal(events.some(([a]) => a === "layout.resize"), false, "Should never trigger layout.resize");

  // Bottom utility icons: Add machine and Settings
  const addMachineBtn = findById(rendered, "dock-add-machine");
  const settingsBtn = findById(rendered, "dock-settings");
  assert.equal(addMachineBtn?._tooltip, "Add machine");
  assert.equal(settingsBtn?._tooltip, "Settings");
  addMachineBtn._onClick(null, cx);
  settingsBtn._onClick(null, cx);
  assert.ok(events.some(([a, args]) => a === "mod.open" && args?.name === "machine-add"));
  assert.ok(events.some(([a]) => a === "app.settings"));
});

test("enhanced-tabs - auto-scrolls when overflowing, pauses on hover, reverses at edge, and resets when fitting", async () => {
  const events = [];
  const makeEl = (type) => {
    const el = {
      _type: type,
      _id: null,
      _children: [],
      _onHover: null,
      _onSizeChange: null,
      _onWheel: null,
      _ml: null,
    };
    const proxy = new Proxy(el, {
      get: (target, prop) => {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "ml") return (v) => { target._ml = v; return proxy; };
        if (prop === "child") return (c) => { if (c) target._children.push(c); return proxy; };
        if (prop === "children") return (arr) => { for (const c of arr || []) if (c) target._children.push(c); return proxy; };
        if (prop === "when") return (cond, fn) => { if (cond && typeof fn === "function") fn(proxy); return proxy; };
        if (prop === "on_hover") return (fn) => { target._onHover = fn; return proxy; };
        if (prop === "on_size_change") return (fn) => { target._onSizeChange = fn; return proxy; };
        if (prop === "on_scroll_wheel") return (fn) => { target._onWheel = fn; return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };

  const context = vm.createContext({ Date, Math, RegExp });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [k, v] of Object.entries(values)) this.setExport(k, v);
      },
      { context }
    );

  const kit = synthetic({ View: class {}, div: () => makeEl("div"), svg: () => makeEl("svg"), image: () => makeEl("image") });
  const base = synthetic({ h_flex: () => makeEl("h_flex") });
  const herdr = synthetic({
    spaces: () => [{ id: "sp1", active: true, tabs: [{ id: "t1", name: "Tab 1", active: true }, { id: "t2", name: "Tab 2", active: false }] }],
    terminals: () => [],
    panes: () => [],
    focused: () => null,
    run: (act, args) => events.push([act, args]),
    openOverlay: () => {},
    theme: () => ({ foreground: "#fff", muted: "#aaa", dim: "#888", border: "#333", selected: "#222", hover: "#444", input: "#555", working: "#0ff", blocked: "#f00", done: "#0f0" }),
    window: () => ({ platform: "macos", titlebar: "none", fullscreen: false, buttons: false }),
    layout: () => ({ id: "root", children: [{ id: "sidebar", hidden: false, size: { px: 260 } }], traffic_lights: [18, 20] }),
    settings: () => ({ zoom: 1 }),
  });

  const code = fs.readFileSync(path.resolve(import.meta.dirname, "../mods/enhanced-tabs/main.js"), "utf-8");
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr }[name]));
  await mod.evaluate();

  const findById = (el, id) => {
    if (!el || typeof el !== "object") return null;
    if (el._id === id) return el;
    for (const c of el._children || []) {
      const f = findById(c, id);
      if (f) return f;
    }
    return null;
  };

  const Tabs = mod.namespace.default;
  const cx = { timer: { every: () => ({ cancel: () => {} }) }, notify: () => events.push(["notify"]) };
  const view = new Tabs();
  view.init({}, cx);

  let rendered = view.render();
  const scrollViewport = findById(rendered, "tab-scroll");
  const scrollContent = findById(rendered, "tab-content");
  assert.ok(scrollViewport && scrollContent, "Should render tab-scroll viewport and tab-content track");

  // Trigger overflow: viewport 200px, content 320px -> maxOffset 120px
  scrollViewport._onSizeChange({ width: 200 }, cx);
  scrollContent._onSizeChange({ width: 320 }, cx);
  assert.equal(view.getMaxScrollOffset(), 120);

  // Advance past initial pause
  const baseNow = Date.now() + 2000;
  view.tickMarquee(cx, baseNow);
  view.tickMarquee(cx, baseNow + 100);
  const movedOffset = view.scrollOffset;
  assert.ok(movedOffset > 0, "Should scroll forward when overflowing");

  // Hover pauses marquee
  rendered._onHover(true, cx);
  view.tickMarquee(cx, baseNow + 200);
  assert.equal(view.scrollOffset, movedOffset, "Should pause while hovering");
  rendered._onHover(false, cx);

  // Wheel scrolls manually while overflowing instead of switching tabs
  rendered._onWheel({ delta: { x: -20, y: 0 } }, cx);
  assert.equal(view.scrollOffset, movedOffset + 20);
  assert.equal(events.some(([a]) => a === "tab.prev" || a === "tab.next"), false);

  // Hitting maxOffset reverses direction
  view.scrollPausedUntil = 0;
  view.lastScrollTickAt = baseNow + 300;
  view.scrollOffset = 119;
  view.tickMarquee(cx, baseNow + 400);
  assert.equal(view.scrollOffset, 120);
  assert.equal(view.scrollDir, -1);

  // Render reflects negative margin-left offset
  rendered = view.render();
  assert.equal(findById(rendered, "tab-content")._ml, -120);

  // Fitting back inside viewport resets offset to 0 and restores wheel tab switching
  scrollContent._onSizeChange({ width: 180 }, cx);
  assert.equal(view.scrollOffset, 0);
  rendered._onWheel({ delta: { x: 0, y: -2 } }, cx);
  assert.ok(events.some(([a]) => a === "tab.next"));
});

test("enhanced-tabs - computes traffic-light padding accurately and shows sidebar restore button when hidden", async () => {
  const events = [];
  let sidebarState = { id: "sidebar", hidden: true, size: { px: 276 } };
  const makeEl = (type) => {
    const el = { _type: type, _id: null, _pl: null, _onClick: null, _tooltip: null, _children: [] };
    const proxy = new Proxy(el, {
      get: (target, prop) => {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "pl") return (v) => { target._pl = v; return proxy; };
        if (prop === "tooltip") return (v) => { target._tooltip = v; return proxy; };
        if (prop === "on_click") return (fn) => { target._onClick = fn; return proxy; };
        if (prop === "child") return (c) => { if (c) target._children.push(c); return proxy; };
        if (prop === "children") return (arr) => { for (const c of arr || []) if (c) target._children.push(c); return proxy; };
        if (prop === "when") return (cond, fn) => { if (cond && typeof fn === "function") fn(proxy); return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  const findById = (el, id) => {
    if (!el || typeof el !== "object") return null;
    if (el._id === id) return el;
    for (const c of el._children || []) {
      const f = findById(c, id);
      if (f) return f;
    }
    return null;
  };

  const context = vm.createContext({ Date, Math, RegExp });
  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [k, v] of Object.entries(values)) this.setExport(k, v);
      },
      { context }
    );

  const kit = synthetic({ View: class {}, div: () => makeEl("div"), svg: () => makeEl("svg"), image: () => makeEl("image") });
  const base = synthetic({ h_flex: () => makeEl("h_flex") });
  const herdr = synthetic({
    spaces: () => [{ id: "sp1", active: true, tabs: [{ id: "t1", name: "Tab 1", active: true }] }],
    terminals: () => [],
    panes: () => [],
    focused: () => null,
    run: (act, args) => events.push([act, args]),
    openOverlay: () => {},
    theme: () => ({ foreground: "#fff", muted: "#aaa", dim: "#888", border: "#333", selected: "#222", hover: "#444", input: "#555" }),
    window: () => ({ platform: "macos", titlebar: "none", fullscreen: false, buttons: false }),
    layout: () => ({ id: "root", padding: 12, gap: 12, traffic_lights: [18, 20], children: [sidebarState] }),
    settings: () => ({ zoom: 1 }),
  });

  const code = fs.readFileSync(path.resolve(import.meta.dirname, "../mods/enhanced-tabs/main.js"), "utf-8");
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr }[name]));
  await mod.evaluate();

  const { default: Tabs, computeLightsPadding } = mod.namespace;
  const cx = { timer: { every: () => {} }, notify: () => {} };
  const view = new Tabs();
  view.init({}, cx);

  // Hidden sidebar: reserves 70px padding after root.padding(12) and shows #sidebar-restore
  const hiddenTree = view.render();
  assert.equal(hiddenTree._pl, 70);
  const restoreBtn = findById(hiddenTree, "sidebar-restore");
  assert.ok(restoreBtn, "Hidden sidebar should render #sidebar-restore button in tab bar");
  restoreBtn._onClick({}, cx);
  assert.ok(events.some(([a, args]) => a === "layout.show" && args?.id === "sidebar"));

  // Rail sidebar (76px) + root.padding(12) + gap(12): traffic lights cleared, no restore button
  sidebarState = { id: "sidebar", hidden: false, size: { px: 76 } };
  const railTree = view.render();
  assert.equal(railTree._pl, 10);
  assert.equal(findById(railTree, "sidebar-restore"), null);

  // Fullscreen macOS: always 10px
  assert.equal(
    computeLightsPadding({ padding: 12, gap: 12, traffic_lights: [18, 20] }, { hidden: true }, { platform: "macos", titlebar: "none", fullscreen: true }, 1),
    10
  );
});

async function focusHistoryHarness() {
  const events = [];
  const tabs = [{ id: "ta", name: "A" }, { id: "tb", name: "B" }];
  let livePanes = [
    { pane: "pa", tab: "ta" },
    { pane: "pb", tab: "ta" },
    { pane: "pc", tab: "tb" },
    { pane: "pd", tab: "tb" },
  ];
  let currentPane = "pa";
  let rejectFocus = false;
  const makeEl = () => {
    const el = { _id: null, _children: [], _onClick: null };
    const proxy = new Proxy(el, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "on_click") return (fn) => { target._onClick = fn; return proxy; };
        if (prop === "child") return (child) => { if (child) target._children.push(child); return proxy; };
        if (prop === "children") return (children) => { target._children.push(...children); return proxy; };
        if (prop === "when") return (condition, fn) => { if (condition) fn(proxy); return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  const findById = (el, id) => {
    if (typeof el !== "object" || !el) return null;
    if (el._id === id) return el;
    return el._children.map((child) => findById(child, id)).find(Boolean) ?? null;
  };
  const context = vm.createContext({ Date, Math, RegExp, Set });
  const synthetic = (values) => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
  const kit = synthetic({ View: class {}, div: makeEl, svg: makeEl, image: makeEl });
  const base = synthetic({ h_flex: makeEl });
  const herdr = synthetic({
    spaces: () => [{ id: "space", active: true, tabs }],
    terminals: () => [],
    panes: () => livePanes,
    focused: () => currentPane ? { pane: currentPane } : null,
    run: (action, args) => {
      events.push([action, args]);
      if (action === "pane.focus" && !rejectFocus) currentPane = args.pane;
    },
    openOverlay: () => {},
    theme: () => ({ foreground: "#fff", muted: "#aaa", dim: "#888", border: "#333", hover: "#444" }),
    window: () => ({}),
    layout: () => ({}),
    settings: () => ({ zoom: 1 }),
  });
  const code = fs.readFileSync(path.resolve(import.meta.dirname, "../mods/enhanced-tabs/main.js"), "utf-8");
  const mod = new vm.SourceTextModule(code, { context });
  await mod.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr }[name]));
  await mod.evaluate();
  const cx = { notify: () => {}, stop_propagation: () => {} };
  const view = new mod.namespace.default();
  view.init({}, cx);
  const render = () => view.render();
  render();
  return {
    events,
    visit(pane) { currentPane = pane; render(); },
    close(pane) { livePanes = livePanes.filter((p) => p.pane !== pane); render(); },
    rejectFocus(value) { rejectFocus = value; },
    click(id) {
      const button = findById(render(), id);
      assert.ok(button, `Should render ${id}`);
      button._onClick({}, cx);
      render();
    },
    focused: () => currentPane,
  };
}

test("enhanced-tabs - focus history crosses tabs and replay keeps forward navigation available", async () => {
  const h = await focusHistoryHarness();
  h.visit("pb");
  h.visit("pc");
  h.visit(null);
  h.visit("pc");
  h.click("focus-back");
  assert.equal(h.focused(), "pb");
  h.click("focus-back");
  assert.equal(h.focused(), "pa");
  h.click("focus-back");
  assert.equal(h.events.length, 2, "History start does not issue another command");
  h.click("focus-forward");
  assert.equal(h.focused(), "pb");
  h.click("focus-forward");
  assert.equal(h.focused(), "pc");
  h.click("focus-forward");
  assert.equal(h.events.length, 4, "Repeated renders and replay do not append history entries");
  assert.ok(h.events.every(([action]) => action === "pane.focus"));
});

test("enhanced-tabs - focus history skips closed panes and clears forward branch after another selection", async () => {
  const h = await focusHistoryHarness();
  h.visit("pb");
  h.visit("pc");
  h.close("pb");
  h.click("focus-back");
  assert.equal(h.focused(), "pa");
  h.visit("pd");
  h.click("focus-forward");
  assert.equal(h.focused(), "pd");
  assert.equal(h.events.length, 1, "A new focus clears the former forward branch");
  h.click("focus-back");
  assert.equal(h.focused(), "pa");
  assert.ok(h.events.every(([, args]) => args.pane !== "pb"), "Never targets a closed pane");
});

test("enhanced-tabs - rejected focus navigation preserves its history cursor", async () => {
  const h = await focusHistoryHarness();
  h.visit("pc");
  h.rejectFocus(true);
  h.click("focus-back");
  assert.equal(h.focused(), "pc");
  h.rejectFocus(false);
  h.click("focus-back");
  assert.equal(h.focused(), "pa", "A failed focus command can be retried");
  h.click("focus-forward");
  assert.equal(h.focused(), "pc");
});
