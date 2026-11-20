// Store, SQL security guard, secret masking, Agent redaction, and runner IPC for Herdr DB Workbench.
import {
  readTextFile,
  writeTextFile,
  exec,
  hc,
  home,
  appHome,
  focused,
  spaces,
  panes,
  agents,
  setShared,
} from "herdr";

export const ENGINES = ["sqlite", "postgres", "mysql"];
export const DEFAULT_PORTS = { sqlite: 0, postgres: 5432, mysql: 3306 };
export const SSL_MODES = ["prefer", "require", "disable"];
export const ROW_LIMITS = [100, 200, 500];
export const SHARED_STORE_VERSION_KEY = "db-client.store-version";
const LOCAL_STORAGE_KEY = "herdr.db-client.store.v1";
const MAX_HISTORY_ITEMS = 50;

const SENSITIVE_COL_RE =
  /(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credit[_-]?card|card[_-]?num|cvv|ssn|auth|cookie|session)/i;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const SQL_SECRET_LITERAL_RE =
  /(\b(?:password|passwd|pwd|secret|token|api_key|access_token)\b\s*=\s*)'[^']*'/gi;

export function uid(prefix = "id") {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function isSensitiveColumn(name) {
  return SENSITIVE_COL_RE.test(String(name || ""));
}

export function maskCellValue(val) {
  if (val === null || val === undefined) return "NULL";
  return "••••••••";
}

export function redactTextForAgent(val) {
  if (val === null || val === undefined) return null;
  return String(val)
    .replace(JWT_RE, "[REDACTED]")
    .replace(BEARER_RE, "$1[REDACTED]")
    .replace(EMAIL_RE, "[REDACTED]");
}

export function redactSqlForHistory(sql) {
  return String(sql || "").replace(SQL_SECRET_LITERAL_RE, "$1'[REDACTED]'");
}

export function stripSqlCommentsAndStrings(sql) {
  const s = String(sql || "");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const nxt = s[i + 1] || "";
    if (ch === "-" && nxt === "-") {
      i += 2;
      while (i < s.length && s[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "#") {
      i++;
      while (i < s.length && s[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (ch === "/" && nxt === "*") {
      i += 2;
      while (i + 1 < s.length && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") i += 2;
        else if (s[i] === "\\" && i + 1 < s.length) i += 2;
        else if (s[i] === "'") {
          i++;
          break;
        } else i++;
      }
      out += " '' ";
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < s.length) {
        if (s[i] === '"' && s[i + 1] === '"') i += 2;
        else if (s[i] === '"') {
          i++;
          break;
        } else i++;
      }
      out += ' "" ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function inspectSqlRisk(sql) {
  const cleaned = stripSqlCommentsAndStrings(sql);
  const stmts = cleaned
    .split(";")
    .map((x) => x.trim())
    .filter(Boolean);
  const reasons = [];
  let isWrite = false;
  const writeRe =
    /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|TRUNCATE|ALTER|GRANT|REVOKE|MERGE|COPY|VACUUM|ATTACH|DETACH)\b/i;
  const destructiveRe = /\b(DROP|TRUNCATE|ALTER|GRANT|REVOKE|ATTACH|DETACH)\b/i;

  for (const stmt of stmts) {
    if (writeRe.test(stmt)) isWrite = true;
    const m = stmt.match(destructiveRe);
    if (m) {
      const r = `Contains destructive statement: ${m[1].toUpperCase()}`;
      if (!reasons.includes(r)) reasons.push(r);
    }
    if (/^\s*DELETE\b/i.test(stmt) && !/\bWHERE\b/i.test(stmt)) {
      const r = "DELETE without WHERE clause";
      if (!reasons.includes(r)) reasons.push(r);
    }
    if (/^\s*UPDATE\b/i.test(stmt) && !/\bWHERE\b/i.test(stmt)) {
      const r = "UPDATE without WHERE clause";
      if (!reasons.includes(r)) reasons.push(r);
    }
  }
  return { isWrite, isDestructive: reasons.length > 0, reasons };
}

export function createEmptyConnection(engine = "sqlite") {
  const eng = ENGINES.includes(engine) ? engine : "sqlite";
  return {
    id: uid("conn"),
    name: eng === "sqlite" ? "Local SQLite" : eng === "postgres" ? "Local PostgreSQL" : "Local MySQL",
    engine: eng,
    filePath: "",
    host: "127.0.0.1",
    port: DEFAULT_PORTS[eng] || 5432,
    database: eng === "postgres" ? "postgres" : "",
    user: eng === "postgres" ? "postgres" : eng === "mysql" ? "root" : "",
    sslMode: "prefer",
    readOnly: true,
    hasPassword: false,
    updatedAt: Date.now(),
  };
}

export function sanitizeConnectionForDisk(conn) {
  return {
    id: String(conn?.id || uid("conn")),
    name: String(conn?.name || "Unnamed DB").trim() || "Unnamed DB",
    engine: ENGINES.includes(conn?.engine) ? conn.engine : "sqlite",
    filePath: String(conn?.filePath || "").trim(),
    host: String(conn?.host || "127.0.0.1").trim(),
    port: Number(conn?.port || DEFAULT_PORTS[conn?.engine] || 0),
    database: String(conn?.database || "").trim(),
    user: String(conn?.user || "").trim(),
    sslMode: SSL_MODES.includes(conn?.sslMode) ? conn.sslMode : "prefer",
    readOnly: conn?.readOnly !== false,
    hasPassword: Boolean(conn?.hasPassword),
    updatedAt: Number(conn?.updatedAt || Date.now()),
  };
}

function getAppHome() {
  if (typeof appHome === "function") return appHome();
  const h = typeof home === "function" ? home() : "";
  return `${h}/.config/herdr-app`;
}

function getStorePath() {
  return `${getAppHome()}/db-client.json`;
}

function defaultStore() {
  return {
    version: 1,
    connections: [],
    activeConnId: null,
    savedQueries: [],
    history: [],
    rowLimit: 200,
    maskSecrets: true,
  };
}

function parseStoreJson(raw) {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const conns = Array.isArray(parsed.connections)
      ? parsed.connections.map(sanitizeConnectionForDisk)
      : [];
    return {
      version: 1,
      connections: conns,
      activeConnId: typeof parsed.activeConnId === "string" ? parsed.activeConnId : conns[0]?.id || null,
      savedQueries: Array.isArray(parsed.savedQueries) ? parsed.savedQueries : [],
      history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY_ITEMS) : [],
      rowLimit: ROW_LIMITS.includes(parsed.rowLimit) ? parsed.rowLimit : 200,
      maskSecrets: parsed.maskSecrets !== false,
    };
  } catch {
    return null;
  }
}

export async function loadStore() {
  const path = getStorePath();
  let raw = null;
  try {
    raw = await readTextFile(path);
  } catch {
    raw = null;
  }
  let parsed = parseStoreJson(raw);
  if (!parsed && typeof localStorage !== "undefined") {
    try {
      parsed = parseStoreJson(localStorage.getItem(LOCAL_STORAGE_KEY));
    } catch {}
  }
  const def = defaultStore();
  return {
    ...def,
    ...(parsed ?? {}),
    lastExpectedRaw: typeof raw === "string" ? raw : null,
  };
}

export async function saveStore(state) {
  const payload = {
    version: 1,
    connections: Array.isArray(state?.connections)
      ? state.connections.map(sanitizeConnectionForDisk)
      : [],
    activeConnId: state?.activeConnId || null,
    savedQueries: Array.isArray(state?.savedQueries) ? state.savedQueries : [],
    // History never stores result rows, only redacted SQL + metadata.
    history: Array.isArray(state?.history)
      ? state.history.slice(0, MAX_HISTORY_ITEMS).map((h) => ({
          id: h.id || uid("h"),
          connId: h.connId || null,
          connName: h.connName || "",
          engine: h.engine || "sqlite",
          sql: redactSqlForHistory(h.sql || ""),
          ok: Boolean(h.ok),
          rowCount: Number(h.rowCount || 0),
          elapsedMs: Number(h.elapsedMs || 0),
          at: Number(h.at || Date.now()),
        }))
      : [],
    rowLimit: ROW_LIMITS.includes(state?.rowLimit) ? state.rowLimit : 200,
    maskSecrets: state?.maskSecrets !== false,
  };

  const serialized = JSON.stringify(payload, null, 2) + "\n";

  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, serialized);
    } catch {}
  }

  const filePath = getStorePath();
  const expected = state?.lastExpectedRaw ?? null;
  try {
    await writeTextFile(filePath, serialized, expected);
  } catch {
    try {
      const fresh = await readTextFile(filePath);
      await writeTextFile(filePath, serialized, typeof fresh === "string" ? fresh : null);
    } catch {}
  }

  if (typeof exec === "function") {
    exec("chmod", ["600", filePath]).catch(() => null);
  }

  try {
    setShared(SHARED_STORE_VERSION_KEY, Date.now());
  } catch {}

  return serialized;
}

async function resolvePythonBin() {
  const appH = getAppHome();
  const venvPy = `${appH}/data/db-venv/bin/python`;
  const check = await exec("test", ["-x", venvPy]).catch(() => null);
  if (check && check.code === 0) return venvPy;
  return "python3";
}

function getRunnerPath() {
  return `${getAppHome()}/mods/db-client/runner.py`;
}

export async function invokeRunner(payload, { timeoutMs = 20_000, useTempFile = false } = {}) {
  if (typeof exec !== "function") {
    return { ok: false, error: "exec() unavailable in this environment" };
  }
  const pyBin = await resolvePythonBin();
  const runnerPath = getRunnerPath();

  try {
    let args;
    if (useTempFile) {
      const tmpPath = `${getAppHome()}/data/.db-keychain-tmp-${uid("kc")}.json`;
      await writeTextFile(tmpPath, JSON.stringify(payload), null);
      await exec("chmod", ["600", tmpPath]).catch(() => null);
      args = [runnerPath, "--payload-file", tmpPath];
    } else {
      args = [runnerPath, "--payload", JSON.stringify(payload)];
    }

    const res = await exec(pyBin, args, { timeout: timeoutMs });
    if (res?.code !== 0 || !res?.stdout?.trim()) {
      return {
        ok: false,
        error: res?.stderr?.trim() || "DB runner failed",
      };
    }
    return JSON.parse(res.stdout.trim());
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export async function setKeychainPassword(connId, password) {
  return invokeRunner(
    { action: "keychain.set", connId, password: String(password ?? "") },
    { timeoutMs: 12_000, useTempFile: true }
  );
}

export async function deleteKeychainPassword(connId) {
  return invokeRunner({ action: "keychain.delete", connId }, { timeoutMs: 12_000 });
}

export async function testConnection(conn) {
  return invokeRunner(
    { action: "test", connection: sanitizeConnectionForDisk(conn), timeoutSec: 10 },
    { timeoutMs: 15_000 }
  );
}

export async function listTables(conn) {
  return invokeRunner(
    { action: "tables", connection: sanitizeConnectionForDisk(conn), timeoutSec: 10 },
    { timeoutMs: 15_000 }
  );
}

export async function getTableSchema(conn, table, schema = "") {
  return invokeRunner(
    { action: "schema", connection: sanitizeConnectionForDisk(conn), table, schema, timeoutSec: 10 },
    { timeoutMs: 15_000 }
  );
}

export async function runQuery(conn, sql, { readOnly = true, confirmDestructive = false, limit = 200, timeoutSec = 10 } = {}) {
  return invokeRunner(
    {
      action: "query",
      connection: sanitizeConnectionForDisk(conn),
      sql,
      readOnly: readOnly !== false,
      confirmDestructive: Boolean(confirmDestructive),
      limit,
      timeoutSec,
    },
    { timeoutMs: Math.max(20_000, (timeoutSec + 5) * 1000) }
  );
}

export function buildPreviewSql(conn, tableName, schemaName = "", limit = 100) {
  const eng = conn?.engine || "sqlite";
  const q = (id) => (eng === "mysql" ? `\`${String(id).replace(/`/g, "``")}\`` : `"${String(id).replace(/"/g, '""')}"`);
  const target =
    eng === "postgres" && schemaName && schemaName !== "public"
      ? `${q(schemaName)}.${q(tableName)}`
      : q(tableName);
  return `SELECT * FROM ${target} LIMIT ${Number(limit) || 100};`;
}

export function formatRowsAsJson(columns, rows, maskSecrets = true) {
  const cols = Array.isArray(columns) ? columns : [];
  const list = (Array.isArray(rows) ? rows : []).map((row) => {
    const obj = {};
    cols.forEach((col, i) => {
      const val = row?.[i] ?? null;
      obj[col] = maskSecrets && isSensitiveColumn(col) ? maskCellValue(val) : val;
    });
    return obj;
  });
  return JSON.stringify(list, null, 2);
}

export function formatRowsAsMarkdown(columns, rows, maskSecrets = true) {
  const cols = Array.isArray(columns) ? columns : [];
  if (cols.length === 0) return "";
  const esc = (v) => String(v ?? "NULL").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const header = `| ${cols.map(esc).join(" | ")} |`;
  const sep = `| ${cols.map(() => "---").join(" | ")} |`;
  const body = (Array.isArray(rows) ? rows : []).map((row) => {
    const cells = cols.map((col, i) => {
      const val = row?.[i] ?? null;
      return esc(maskSecrets && isSensitiveColumn(col) ? maskCellValue(val) : val);
    });
    return `| ${cells.join(" | ")} |`;
  });
  return [header, sep, ...body].join("\n");
}

export function buildAgentSchemaPrompt(conn, tableName, schema, lastError = "", sql = "") {
  const lines = [
    `Please help me with SQL for this ${conn?.engine || "database"} connection (${conn?.name || "DB"}).`,
    "",
  ];
  if (tableName && schema?.columns?.length) {
    lines.push(`### Table Schema: \`${tableName}\``);
    for (const c of schema.columns) {
      const flags = [c.pk ? "PK" : null, c.nullable ? "NULL" : "NOT NULL", c.defaultValue != null ? `DEFAULT ${c.defaultValue}` : null]
        .filter(Boolean)
        .join(", ");
      lines.push(`- \`${c.name}\`: \`${c.type}\` (${flags})`);
    }
    if (Array.isArray(schema.foreignKeys) && schema.foreignKeys.length > 0) {
      lines.push("", "### Foreign Keys");
      for (const fk of schema.foreignKeys) {
        lines.push(`- \`${fk.column}\` -> \`${fk.refTable}.${fk.refColumn}\``);
      }
    }
  }
  if (sql && sql.trim()) {
    lines.push("", "### Current SQL", "```sql", redactSqlForHistory(sql.trim()), "```");
  }
  if (lastError) {
    lines.push("", "### Error Message", "```text", redactTextForAgent(lastError), "```");
  }
  lines.push("", "(Note: Schema only — no table rows were included for privacy.)");
  return lines.join("\n");
}

export function buildAgentMaskedSamplePrompt(conn, tableName, schema, queryResult, sql = "") {
  const base = buildAgentSchemaPrompt(conn, tableName, schema, queryResult?.error || "", sql);
  const cols = Array.isArray(queryResult?.columns) ? queryResult.columns : [];
  const rows = Array.isArray(queryResult?.rows) ? queryResult.rows.slice(0, 5) : [];
  if (cols.length === 0 || rows.length === 0) return base;

  const maskedRows = rows.map((row) =>
    cols.map((col, i) => {
      const val = row?.[i] ?? null;
      if (isSensitiveColumn(col)) return "[REDACTED]";
      return redactTextForAgent(val);
    })
  );
  const md = formatRowsAsMarkdown(cols, maskedRows, false);
  return `${base}\n\n### Masked Sample (max 5 rows, PII/secrets redacted)\n${md}`;
}

function cleanAgentTitle(title) {
  if (!title) return "";
  return String(title).replace(/^[^\p{L}\p{N}./~_-]+/u, "").trim();
}

function isUsefulTitle(title, programName) {
  if (!title) return false;
  const c = cleanAgentTitle(title);
  if (!c) return false;
  if (programName && c.toLowerCase() === String(programName).toLowerCase()) return false;
  return !/^\d+$/.test(c);
}

export function resolveAvailableAgents(preferredAddress = null) {
  const f = typeof focused === "function" ? focused() : null;
  const allAgents = typeof agents === "function" ? agents() : [];
  const allSpaces = typeof spaces === "function" ? spaces() : [];
  const allPanes = typeof panes === "function" ? panes() : [];

  const tabMap = new Map();
  for (const s of allSpaces) {
    for (const t of s.tabs ?? []) tabMap.set(t.id, t);
  }

  const candidates = [];
  for (const a of allAgents) {
    const tab = tabMap.get(a.tab);
    const pane = allPanes.find((p) => p.pane === a.pane || p.terminal === a.address);
    const title = pane?.title || a.title || "";
    let rowName = tab?.name || "";
    if (!tab?.named || /^\d+$/.test(rowName)) {
      rowName = isUsefulTitle(title, a.program?.name) ? cleanAgentTitle(title) : a.program?.name || a.app || "Agent";
    }
    const baseLabel = a.space_name ? `${a.space_name} · ${rowName}` : rowName;
    candidates.push({
      address: a.address,
      space: a.space,
      tab: a.tab,
      shortLabel: baseLabel,
      label: `${baseLabel} (${a.status || "idle"})`,
      status: a.status,
      isFocused: Boolean(a.focused || (f?.terminal && a.address === f.terminal)),
    });
  }

  let selected = preferredAddress ? candidates.find((c) => c.address === preferredAddress) || null : null;
  if (!selected) {
    selected =
      candidates.find((c) => c.isFocused) ||
      candidates.find((c) => f?.tab && c.tab === f.tab) ||
      candidates.find((c) => f?.space && c.space === f.space) ||
      candidates[0] ||
      null;
  }
  return { candidates, selected };
}

export async function sendPromptToAgent(prompt, agentAddress) {
  if (!prompt) return { ok: false, error: "Empty prompt" };
  if (!agentAddress) return { ok: false, error: "No active Agent terminal found" };
  if (typeof hc !== "function") return { ok: false, error: "hc() unavailable" };
  try {
    const out = await hc(["send", agentAddress, prompt]);
    return {
      ok: out?.code === 0,
      error: out?.code === 0 ? null : out?.stderr || `hc send failed (${out?.code})`,
    };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export async function copyTextToClipboard(text, cx = null) {
  if (!text) return { ok: false, error: "Empty text" };
  try {
    if (typeof cx?.write_to_clipboard === "function") {
      cx.write_to_clipboard(text);
      return { ok: true, error: null };
    }
    if (typeof exec === "function") {
      const res = await exec("python3", [
        "-c",
        "import os, subprocess, sys; env = {**os.environ, 'LC_ALL': 'en_US.UTF-8', 'LANG': 'en_US.UTF-8', '__CF_USER_TEXT_ENCODING': '0x1F5:0x8000100:0x8000100'}; subprocess.run(['pbcopy'], input=sys.argv[1].encode('utf-8'), env=env, check=True)",
        text,
      ]);
      return { ok: res.code === 0, error: res.code === 0 ? null : res.stderr || "pbcopy failed" };
    }
    return { ok: false, error: "Clipboard unavailable" };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
