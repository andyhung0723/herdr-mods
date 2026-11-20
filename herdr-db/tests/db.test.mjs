import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";

const RUNNER_PATH = path.resolve(import.meta.dirname, "../mods/db-client/runner.py");
const STORE_PATH = path.resolve(import.meta.dirname, "../mods/db-client/store.js");
const MAIN_PATH = path.resolve(import.meta.dirname, "../mods/db-client/main.js");

function runRunner(payload, { useTempFile = false } = {}) {
  let args;
  let tmpFile = null;
  if (useTempFile) {
    tmpFile = path.join(os.tmpdir(), `herdr-db-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(tmpFile, JSON.stringify(payload), { mode: 0o600 });
    args = [RUNNER_PATH, "--payload-file", tmpFile];
  } else {
    args = [RUNNER_PATH, "--payload", JSON.stringify(payload)];
  }
  const stdout = execFileSync("python3", args, { encoding: "utf-8" });
  return { result: JSON.parse(stdout.trim()), tmpFile };
}

function createTempSqlite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-db-sqlite-"));
  const dbPath = path.join(dir, "sample.sqlite");
  execFileSync("python3", [
    "-c",
    `
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.executescript("""
  CREATE TABLE orgs (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    org_id INTEGER REFERENCES orgs(id),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    api_token TEXT
  );
  INSERT INTO orgs VALUES (1, 'Acme');
  INSERT INTO users VALUES (1, 1, 'alice@example.com', 's3cr3t_hash_1', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature12345');
  INSERT INTO users VALUES (2, 1, 'bob@example.com', 's3cr3t_hash_2', 'tok_live_abc');
  INSERT INTO users VALUES (3, 1, 'carol@example.com', 's3cr3t_hash_3', 'tok_live_def');
""")
db.commit()
db.close()
`,
    dbPath,
  ]);
  return { dir, dbPath };
}

async function loadModules({ roleProps = {} } = {}) {
  const files = new Map();
  const events = [];

  const makeEl = (tag) => {
    const el = { _tag: tag, _id: null, _children: [], _onClick: null };
    const proxy = new Proxy(el, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === "id") return (id) => { target._id = id; return proxy; };
        if (prop === "child") return (c) => { if (c != null) target._children.push(c); return proxy; };
        if (prop === "children") return (arr) => { for (const c of arr || []) if (c != null) target._children.push(c); return proxy; };
        if (prop === "when") return (cond, fn) => { if (cond && typeof fn === "function") fn(proxy); return proxy; };
        if (prop === "on_click") return (fn) => { target._onClick = fn; return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };

  const makeInputState = (opts = {}) => {
    let val = opts.value ?? "";
    return { value: () => val, set_value: (v) => { val = String(v ?? ""); }, focus: () => {}, on: () => {} };
  };

  const context = vm.createContext({
    Date,
    Math,
    RegExp,
    JSON,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Promise,
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.get(k) ?? null; },
      setItem(k, v) { this._m.set(k, String(v)); },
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
  const base = synthetic({
    v_flex: () => makeEl("v_flex"),
    h_flex: () => makeEl("h_flex"),
    InputState: { new: makeInputState },
    Input: { new: () => makeEl("Input") },
    EditorState: { new: makeInputState },
    Editor: { new: () => makeEl("Editor") },
  });
  const herdr = synthetic({
    readTextFile: async (p) => files.get(p) ?? null,
    writeTextFile: async (p, content) => { files.set(p, content); },
    exec: async (cmd, args) => {
      events.push([cmd, args]);
      return { code: 0, stdout: '{"ok":true}', stderr: "" };
    },
    hc: async (args) => {
      events.push(["hc", args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    home: () => "/home/user",
    appHome: () => "/home/user/.config/herdr-app",
    focused: () => ({ terminal: "term-1", tab: "t1", space: "s1" }),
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

  return { store: storeMod.namespace, DbClientView: mainMod.namespace.default, files, events };
}

test("runner.py - SQLite test, tables, schema, RO lock, destructive guard, and row limit", () => {
  const { dir, dbPath } = createTempSqlite();
  try {
    const conn = { id: "conn_test", engine: "sqlite", filePath: dbPath };

    const t = runRunner({ action: "test", connection: conn }).result;
    assert.equal(t.ok, true);
    assert.equal(t.engine, "sqlite");

    const tbls = runRunner({ action: "tables", connection: conn }).result;
    assert.equal(tbls.ok, true);
    assert.deepEqual(tbls.tables.map((x) => x.name), ["orgs", "users"]);

    const sch = runRunner({ action: "schema", connection: conn, table: "users" }).result;
    assert.equal(sch.ok, true);
    assert.equal(sch.columns.find((c) => c.name === "id")?.pk, true);
    assert.equal(sch.foreignKeys[0]?.refTable, "orgs");

    // SELECT with limit=2 caps rows and reports hasMore=true
    const sel = runRunner({ action: "query", connection: conn, sql: "SELECT * FROM users ORDER BY id", readOnly: true, limit: 2 }).result;
    assert.equal(sel.ok, true);
    assert.equal(sel.rowCount, 2);
    assert.equal(sel.hasMore, true);

    // Read-Only blocks write statements
    const roBlocked = runRunner({ action: "query", connection: conn, sql: "DELETE FROM users WHERE id = 3", readOnly: true }).result;
    assert.equal(roBlocked.ok, false);
    assert.equal(roBlocked.readOnlyBlocked, true);

    // Read-Write blocks destructive DELETE without WHERE until confirmed
    const delGuard = runRunner({ action: "query", connection: conn, sql: "DELETE FROM users", readOnly: false, confirmDestructive: false }).result;
    assert.equal(delGuard.ok, false);
    assert.equal(delGuard.requiresConfirm, true);
    assert.ok(delGuard.reasons.some((r) => r.includes("DELETE without WHERE")));

    // Read-Write blocks DROP TABLE until confirmed
    const dropGuard = runRunner({ action: "query", connection: conn, sql: "DROP TABLE users", readOnly: false, confirmDestructive: false }).result;
    assert.equal(dropGuard.ok, false);
    assert.equal(dropGuard.requiresConfirm, true);

    // Confirmed write with WHERE succeeds
    const delOk = runRunner({ action: "query", connection: conn, sql: "DELETE FROM users WHERE id = 3", readOnly: false }).result;
    assert.equal(delOk.ok, true);
    assert.equal(delOk.affectedRows, 1);

    // Sensitive directory path is blocked
    const blockedPath = runRunner({
      action: "test",
      connection: { id: "conn_bad", engine: "sqlite", filePath: path.join(os.homedir(), ".ssh", "known_hosts") },
    }).result;
    assert.equal(blockedPath.ok, false);
    assert.match(blockedPath.error, /Blocked access/);

    // --payload-file is automatically deleted by runner
    const { result: pfRes, tmpFile } = runRunner({ action: "test", connection: conn }, { useTempFile: true });
    assert.equal(pfRes.ok, true);
    assert.equal(fs.existsSync(tmpFile), false, "Ephemeral payload file must be deleted immediately");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("store.js - never persists passwords, masks sensitive columns, and redacts Agent prompts", async () => {
  const { store, files } = await loadModules();

  await store.saveStore({
    connections: [{ id: "c1", name: "Prod PG", engine: "postgres", host: "db.internal", port: 5432, user: "admin", password: "SUPER_SECRET_PASSWORD" }],
    activeConnId: "c1",
    history: [{ id: "h1", connId: "c1", connName: "Prod PG", engine: "postgres", sql: "SELECT * FROM users WHERE password = 'my-raw-password'", ok: true, rowCount: 1, elapsedMs: 12 }],
  });

  const savedJson = files.get("/home/user/.config/herdr-app/db-client.json");
  assert.ok(savedJson);
  assert.ok(!savedJson.includes("SUPER_SECRET_PASSWORD"), "Password must never be written to db-client.json");
  assert.ok(!savedJson.includes("my-raw-password"), "Inline SQL password literal must be redacted in history");

  // Masking sensitive columns in JSON & Markdown exports
  const cols = ["id", "email", "password_hash", "api_key"];
  const rows = [[1, "alice@example.com", "hash123", "sk_live_999"]];
  const maskedJson = store.formatRowsAsJson(cols, rows, true);
  assert.ok(!maskedJson.includes("hash123") && !maskedJson.includes("sk_live_999"));
  assert.ok(maskedJson.includes("••••••••"));

  // Agent Schema-Only prompt contains schema but ZERO row values
  const schema = {
    table: "users",
    columns: [
      { name: "id", type: "INTEGER", pk: true, nullable: false },
      { name: "email", type: "TEXT", pk: false, nullable: false },
    ],
    foreignKeys: [{ column: "org_id", refTable: "orgs", refColumn: "id" }],
  };
  const schemaPrompt = store.buildAgentSchemaPrompt({ name: "App DB", engine: "sqlite" }, "users", schema, "", "SELECT * FROM users");
  assert.ok(schemaPrompt.includes("`email`: `TEXT`"));
  assert.ok(schemaPrompt.includes("`org_id` -> `orgs.id`"));
  assert.ok(!schemaPrompt.includes("alice@example.com"));

  // Agent Masked Sample caps at 5 rows and redacts sensitive cols, emails, and JWTs
  const sampleRows = Array.from({ length: 8 }, (_, i) => [
    i + 1,
    `user${i}@example.com`,
    `hash_${i}`,
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature12345",
  ]);
  const samplePrompt = store.buildAgentMaskedSamplePrompt(
    { name: "App DB", engine: "sqlite" },
    "users",
    schema,
    { columns: cols, rows: sampleRows },
    "SELECT * FROM users"
  );
  assert.ok(!samplePrompt.includes("user0@example.com"), "Emails must be redacted in Agent sample");
  assert.ok(!samplePrompt.includes("hash_0"), "Sensitive columns must be redacted in Agent sample");
  assert.ok(!samplePrompt.includes("signature12345"), "JWT tokens must be redacted in Agent sample");
  assert.ok(!samplePrompt.includes("| 6 |"), "Sample must be capped at 5 rows");
});

test("main.js - renders both Right-Side Panel and Popup Dialog modes cleanly", async () => {
  const cx = { focus_handle: () => ({ focus: () => {} }), timer: { every: () => ({ cancel: () => {} }) }, notify: () => {} };

  const panelMod = await loadModules({ roleProps: {} });
  const panelView = new panelMod.DbClientView();
  panelView.init({}, cx);
  const panelTree = panelView.render();
  assert.equal(panelTree._id, "db-workbench-panel");

  const dialogMod = await loadModules({ roleProps: { overlay: "db-client" } });
  const dialogView = new dialogMod.DbClientView();
  dialogView.init({}, cx);
  const dialogTree = dialogView.render();
  assert.equal(dialogTree._id, "db-workbench-dialog");
});
