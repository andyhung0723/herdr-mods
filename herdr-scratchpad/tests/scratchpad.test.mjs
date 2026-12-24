import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

async function harness(overrides = {}) {
  const events = [];
  const sharedMap = new Map();
  const fileMap = new Map();
  const clipboard = [];
  let triggerCommand = null;

  const api = {
    appHome: () => "/app-home",
    shared: (k) => sharedMap.get(k) ?? null,
    setShared: (k, v) => sharedMap.set(k, v),
    nextCommand: () => new Promise((resolve) => {
      triggerCommand = resolve;
    }),
    readTextFile: async (path) => {
      events.push(["readTextFile", path]);
      return fileMap.get(path) ?? null;
    },
    writeTextFile: async (path, content) => {
      events.push(["writeTextFile", path, content]);
      fileMap.set(path, content);
      return null;
    },
    exec: async (cmd, args) => {
      events.push(["exec", cmd, args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    closeOverlay: (id) => {
      events.push(["closeOverlay", id]);
    },
    openOverlay: (spec) => {
      events.push(["openOverlay", spec]);
      return "overlay-scratchpad";
    },
    run: (cmd, args) => {
      events.push(["run", cmd, args]);
    },
    theme: () => ({
      surface: "#181825",
      background: "#1e1e2e",
      border: "#313244",
      foreground: "#cdd6f4",
      muted: "#a6adc8",
      dim: "#6c7086",
      accent: "#cba6f7",
      raised: "#313244",
      hover: "#45475a",
      solid_foreground: "#1e1e2e",
      ansi1: "#f38ba8",
      ansi2: "#a6e3a1",
      ansi3: "#f9e2af",
      ansi4: "#89b4fa",
      ansi5: "#cba6f7",
      ansi6: "#94e2d5",
    }),
    settings: () => ({ font_family: "JetBrains Mono" }),
    props: () => ({ overlay: "overlay-123" }),
    notify: (n) => events.push(["notify", n]),
    ...overrides,
  };

  // Herdr has no setTimeout: a mod that calls it breaks there, so it must break here too
  const context = vm.createContext({ console, Date });

  const synthetic = (values) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [name, value] of Object.entries(values)) this.setExport(name, value);
      },
      { context }
    );

  const herdr = synthetic(api);
  const storageCode = await readFile(new URL("../mods/scratchpad/storage.js", import.meta.url), "utf8");
  const storageMod = new vm.SourceTextModule(storageCode, { context });
  await storageMod.link((name) => ({ "herdr": herdr }[name]));
  await storageMod.evaluate();

  const element = new Proxy({}, { get: () => () => element });
  const kit = synthetic({
    View: class {},
    div: () => element,
    svg: () => element,
  });

  let focusCalls = 0;

  class MockTextareaState {
    constructor(opts) {
      this._val = opts?.value || "";
      this._handlers = [];
      this.focused = false;
      this.softWrap = false;
      this.selectedRange = null;
    }
    value() {
      return this._val;
    }
    set_value(v) {
      this._val = v;
      for (const h of this._handlers) h({}, cx);
    }
    set_soft_wrap(w) {
      this.softWrap = w;
    }
    set_selected_range(range) {
      this.selectedRange = range;
    }
    focus() {
      this.focused = true;
      focusCalls++;
    }
    on(event, handler) {
      if (event === "change") this._handlers.push(handler);
    }
    release() {}
  }

  const base = synthetic({
    v_flex: () => element,
    h_flex: () => element,
    TextareaState: {
      new: (opts) => new MockTextareaState(opts),
    },
    Textarea: { new: () => element },
    EditorState: {
      new: (opts) => new MockTextareaState(opts),
    },
    Editor: { new: () => element },
    InputState: {
      new: (opts) => ({
        value: () => opts?.value || "",
        on: () => {},
      }),
    },
    Input: { new: () => element },
  });

  const mainCode = await readFile(new URL("../mods/scratchpad/main.js", import.meta.url), "utf8");
  const mainMod = new vm.SourceTextModule(mainCode, { context });
  await mainMod.link((name) => ({
    "herdr": herdr,
    "gpui-kit": kit,
    "gpui-base": base,
    "./storage.js": storageMod,
  }[name]));
  await mainMod.evaluate();

  const cx = {
    focus_handle: () => ({
      focus: () => {
        focusCalls++;
      },
    }),
    notify: () => {},
    spawn: (fn) => fn(cx),
    write_to_clipboard: (text) => clipboard.push(text),
    timer: {
      after: (_ms, fn) => fn(cx),
    },
  };

  return {
    storage: storageMod.namespace,
    View: mainMod.namespace.default,
    cx,
    events,
    clipboard,
    sharedMap,
    fileMap,
    getFocusCalls: () => focusCalls,
  };
}

test("storage provides default store structure and creates new tabs", async () => {
  const { storage } = await harness();

  const def = storage.getDefaultStore();
  assert.equal(Array.isArray(def.tabs), true);
  assert.equal(def.tabs.length, 1);
  assert.equal(def.tabs[0].title, "Quick Scratch");
  assert.equal(def.activeTabId, def.tabs[0].id);

  const newTab = storage.createDefaultTab("tab-custom", "Custom Snippet");
  assert.equal(newTab.id, "tab-custom");
  assert.equal(newTab.title, "Custom Snippet");
});

test("Scratchpad controller handles toggle command and opens 800x560 overlay", async () => {
  const { View, cx, events, sharedMap } = await harness();

  const controller = new View();
  controller.init({ role: "controller" }, cx);

  // Trigger toggle
  controller.toggle(cx);

  const openEvents = events.filter((e) => e[0] === "openOverlay");
  assert.equal(openEvents.length, 1);
  const spec = openEvents[0][1];
  assert.equal(spec.mod, "scratchpad");
  assert.equal(spec.kind, "dialog");
  assert.equal(spec.width, 800);
  assert.equal(spec.height, 560);
  assert.equal(sharedMap.get("scratchpad.open-overlay"), "overlay-scratchpad");

  // Second toggle should close it
  controller.toggle(cx);
  const closeEvents = events.filter((e) => e[0] === "closeOverlay");
  assert.equal(closeEvents.length, 1);
  assert.equal(closeEvents[0][1], "overlay-scratchpad");
  assert.equal(sharedMap.get("scratchpad.open-overlay"), null);
});

test("Scratchpad dialog saves synchronously on change and persists across reopen", async () => {
  const { View, cx, sharedMap, getFocusCalls } = await harness();

  // 1. First session: open dialog and type text
  const pad1 = new View();
  pad1.init({ role: "dialog", overlay: "overlay-1" }, cx);

  // Focus should have been called for auto-focus
  assert.ok(getFocusCalls() > 0, "Editor focus must be triggered automatically on open");

  pad1.editor.set_value("Todo: refactor layout state now");

  // Verify that sharedMap was instantly updated synchronously
  const saved = sharedMap.get("scratchpad.store");
  assert.ok(saved);
  assert.equal(saved.tabs[0].content, "Todo: refactor layout state now");

  // User hits Esc / close
  await pad1.close(cx);

  // 2. Second session: reopened
  const pad2 = new View();
  pad2.init({ role: "dialog", overlay: "overlay-2" }, cx);

  // Content must be 100% preserved even after loadStore runs
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pad2.getActiveTab().content, "Todo: refactor layout state now");
  assert.equal(pad2.editor.value(), "Todo: refactor layout state now");
  // Cursor must be positioned at the end of the text (length = 31)
  assert.equal(pad2.editor.selectedRange?.start, 31);
  assert.equal(pad2.editor.selectedRange?.end, 31);
});

test("Scratchpad quick actions: copyAll, clearCurrent", async () => {
  const { View, cx, clipboard } = await harness();

  const pad = new View();
  pad.init({ role: "dialog", overlay: "test-overlay" }, cx);

  // Set editor value
  pad.editor.set_value("echo 'hello world from scratchpad'");

  // 1. Copy All
  pad.copyAll(cx);
  assert.equal(pad.copied, false); // timer.after fired immediately in test cx
  assert.deepEqual(clipboard, ["echo 'hello world from scratchpad'"]);

  // 2. Clear Current
  pad.clearCurrent(cx);
  assert.equal(pad.editor.value(), "");
  assert.equal(pad.getActiveTab().content, "");
});

const STORE_PATH = "/app-home/data/scratchpad/store.json";
const storeWith = (...contents) =>
  JSON.stringify({
    activeTabId: "t0",
    tabs: contents.map((content, i) => ({ id: `t${i}`, title: `Note ${i}`, content, updatedAt: 100 })),
  });
const settle = () => new Promise((r) => setTimeout(r, 10));

test("typing is saved to disk without setTimeout", async () => {
  const { View, cx, fileMap } = await harness();
  const pad = new View();
  pad.init({ role: "dialog", overlay: "o" }, cx);
  await settle();

  pad.editor.set_value("remember this");
  await settle();

  assert.match(fileMap.get(STORE_PATH), /remember this/);
});

test("an unreadable store is backed up before anything overwrites it", async () => {
  const { storage, fileMap } = await harness();
  fileMap.set(STORE_PATH, '{"tabs": [{"content": "precious"');

  assert.equal(await storage.loadStore(), null);

  const backups = [...fileMap.keys()].filter((path) => path.includes("store.corrupt-"));
  assert.equal(backups.length, 1);
  assert.match(fileMap.get(backups[0]), /precious/);
});

test("closing before the notes have loaded does not replace them with an empty note", async () => {
  const { View, cx, fileMap } = await harness();
  fileMap.set(STORE_PATH, storeWith("precious"));

  const pad = new View();
  pad.init({ role: "dialog", overlay: "o" }, cx);
  await pad.close(cx);
  await settle();

  assert.match(fileMap.get(STORE_PATH), /precious/);
});

test("a failed save is reported once and never falls back to overwriting through a shell", async () => {
  const { View, cx, events } = await harness({
    writeTextFile: async () => {
      throw new Error("stale snapshot");
    },
  });
  const pad = new View();
  pad.init({ role: "dialog", overlay: "o" }, cx);
  await settle();

  pad.editor.set_value("one");
  await settle();
  pad.editor.set_value("two");
  await settle();

  assert.equal(events.filter((e) => e[0] === "notify" && e[1].level === "error").length, 1);
  assert.equal(events.filter((e) => e[0] === "exec" && e[1] === "sh").length, 0);
});

test("a closed or cleared note can be restored", async () => {
  const { View, cx, fileMap } = await harness();
  fileMap.set(STORE_PATH, storeWith("first", "second", "third"));
  const pad = new View();
  pad.init({ role: "dialog", overlay: "o" }, cx);
  await settle();

  pad.closeTab("t1", cx);
  assert.deepEqual(Array.from(pad.tabs, (t) => t.content), ["first", "third"]);
  pad.restoreRemoved(cx);
  assert.deepEqual(Array.from(pad.tabs, (t) => t.content), ["first", "second", "third"]);
  assert.equal(pad.activeTabId, "t1");

  pad.clearCurrent(cx);
  assert.equal(pad.getActiveTab().content, "");
  pad.restoreRemoved(cx);
  assert.equal(pad.editor.value(), "second");
  assert.equal(pad.tabs.length, 3);
  assert.equal(pad.removed, null);
});

test("notes that could not be read are not overwritten", async () => {
  const { View, cx, events } = await harness({
    readTextFile: async () => {
      throw new Error("larger than 1 MiB");
    },
  });
  const pad = new View();
  pad.init({ role: "dialog", overlay: "o" }, cx);
  await settle();
  pad.editor.set_value("new text");
  await settle();

  assert.equal(events.filter((e) => e[0] === "writeTextFile").length, 0);
  assert.ok(events.some((e) => e[0] === "notify" && e[1].level === "error"));
});

test("typing before the notes have loaded keeps both the new text and the old notes", async () => {
  const { storage, View, cx, fileMap } = await harness();
  const [defaultTab] = storage.getDefaultStore().tabs;
  const store = JSON.parse(storeWith("precious"));
  store.tabs[0].id = store.activeTabId = defaultTab.id;
  fileMap.set(STORE_PATH, JSON.stringify(store));

  const pad = new View();
  pad.init({ role: "dialog", overlay: "o" }, cx);
  pad.editor.set_value("typed right away");
  await settle();
  pad.editor.set_value("typed right away, and more");
  await settle();

  assert.deepEqual(
    JSON.parse(fileMap.get(STORE_PATH)).tabs.map((t) => t.content),
    ["precious", "typed right away, and more"]
  );
});
