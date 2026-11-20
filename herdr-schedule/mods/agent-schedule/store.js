// Store, presets, cadence formatting, and runner IPC for Herdr Agent Scheduler.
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

export const AGENT_ENGINES = ["claude", "codex", "agy"];
export const PERMISSION_MODES = ["safe", "standard"];
export const CADENCES = ["daily", "weekdays", "hourly", "weekly", "interval", "manual"];
export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const SHARED_STORE_VERSION_KEY = "agent-schedule.store-version";
const MAX_INBOX_ITEMS = 100;

export const TASK_PRESETS = [
  {
    id: "preset_git_digest",
    name: "Daily Git & PR Digest",
    agent: "claude",
    mode: "safe",
    cadence: "weekdays",
    time: "09:00",
    prompt:
      "Summarize git commits from the last 24 hours, uncommitted changes, and any open PR/branch risks in this repo. Keep the report concise in bullet points.",
  },
  {
    id: "preset_dep_audit",
    name: "Weekly Dependency & Security Audit",
    agent: "codex",
    mode: "safe",
    cadence: "weekly",
    dayOfWeek: 0,
    time: "10:00",
    prompt:
      "Inspect package manifests and lockfiles in this workspace for outdated or risky dependencies, exposed secrets, or misconfigurations. Report prioritized findings without modifying files.",
  },
  {
    id: "preset_morning_brief",
    name: "Morning Project Status Briefing",
    agent: "agy",
    mode: "safe",
    cadence: "weekdays",
    time: "09:30",
    prompt:
      "Review recent git log, TODO/FIXME markers, and test health in this project. Produce a short morning briefing of top 3 next actions.",
  },
];

export function uid(prefix = "id") {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function resolveActiveCwd() {
  const f = typeof focused === "function" ? focused() : null;
  const allPanes = typeof panes === "function" ? panes() : [];
  const activeSpace = (typeof spaces === "function" ? spaces() : []).find((s) => s.active);
  const focusedPane =
    allPanes.find((p) => f?.pane && p.pane === f.pane) ||
    allPanes.find((p) => p.focused) ||
    null;
  const cwd = f?.cwd || focusedPane?.cwd || activeSpace?.folder || (typeof home === "function" ? home() : "");
  return String(cwd || "").replace(/\/+$/, "");
}

export function createEmptyTask(preset = null) {
  const base = preset || {};
  return {
    id: uid("task"),
    name: base.name || "New Scheduled Task",
    agent: AGENT_ENGINES.includes(base.agent) ? base.agent : "claude",
    mode: PERMISSION_MODES.includes(base.mode) ? base.mode : "safe",
    cadence: CADENCES.includes(base.cadence) ? base.cadence : "weekdays",
    time: base.time || "09:00",
    dayOfWeek: typeof base.dayOfWeek === "number" ? base.dayOfWeek : 0,
    intervalMinutes: Number(base.intervalMinutes || 60),
    cwd: base.cwd || resolveActiveCwd(),
    prompt: base.prompt || "",
    timeoutSec: Number(base.timeoutSec || 180),
    enabled: true,
    lastRunAt: null,
    lastStatus: null,
    lastSummary: "",
    updatedAt: Date.now(),
  };
}

export function sanitizeTask(task) {
  return {
    id: String(task?.id || uid("task")),
    name: String(task?.name || "Scheduled Task").trim() || "Scheduled Task",
    agent: AGENT_ENGINES.includes(task?.agent) ? task.agent : "claude",
    mode: PERMISSION_MODES.includes(task?.mode) ? task.mode : "safe",
    cadence: CADENCES.includes(task?.cadence) ? task.cadence : "manual",
    time: /^\d{1,2}:\d{2}$/.test(String(task?.time || "").trim()) ? String(task.time).trim() : "09:00",
    dayOfWeek: Math.max(0, Math.min(6, Number(task?.dayOfWeek ?? 0) || 0)),
    intervalMinutes: Math.max(5, Math.min(1440, Number(task?.intervalMinutes || 60))),
    cwd: String(task?.cwd || "").trim(),
    prompt: String(task?.prompt || "").trim(),
    timeoutSec: Math.max(10, Math.min(600, Number(task?.timeoutSec || 180))),
    enabled: task?.enabled !== false,
    lastRunAt: typeof task?.lastRunAt === "number" ? task.lastRunAt : null,
    lastStatus: task?.lastStatus || null,
    lastSummary: String(task?.lastSummary || ""),
    updatedAt: Number(task?.updatedAt || Date.now()),
  };
}

export function formatCadence(task) {
  const c = task?.cadence || "manual";
  if (c === "manual") return "Manual";
  if (c === "hourly") return `Hourly :${String(task?.time || "00:00").split(":")[1] || "00"}`;
  if (c === "daily") return `Daily ${task?.time || "09:00"}`;
  if (c === "weekdays") return `Weekdays ${task?.time || "09:00"}`;
  if (c === "weekly") return `Weekly ${WEEKDAYS[task?.dayOfWeek ?? 0] || "Mon"} ${task?.time || "09:00"}`;
  if (c === "interval") return `Every ${task?.intervalMinutes || 60}m`;
  return c;
}

export function formatRelativeTime(ms) {
  if (!ms) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function getAppHome() {
  if (typeof appHome === "function") return appHome();
  const h = typeof home === "function" ? home() : "";
  return `${h}/.config/herdr-app`;
}

function getStorePath() {
  return `${getAppHome()}/agent-schedule.json`;
}

function getInboxPath() {
  return `${getAppHome()}/agent-schedule-inbox.json`;
}

function getSchedulerPath() {
  return `${getAppHome()}/mods/agent-schedule/scheduler.py`;
}

export async function loadTasksStore() {
  const path = getStorePath();
  let raw = null;
  try {
    raw = await readTextFile(path);
  } catch {
    raw = null;
  }
  let tasks = [];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.tasks)) {
        tasks = parsed.tasks.map(sanitizeTask);
      }
    } catch {}
  }
  return { tasks, lastExpectedRaw: typeof raw === "string" ? raw : null };
}

export async function saveTasksStore(tasks, lastExpectedRaw = null) {
  const payload = {
    version: 1,
    tasks: Array.isArray(tasks) ? tasks.map(sanitizeTask) : [],
    updatedAt: Date.now(),
  };
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  const filePath = getStorePath();
  try {
    await writeTextFile(filePath, serialized, lastExpectedRaw);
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

export async function loadInboxStore() {
  const path = getInboxPath();
  let raw = null;
  try {
    raw = await readTextFile(path);
  } catch {
    raw = null;
  }
  let runs = [];
  let updatedAt = 0;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.runs)) {
        runs = parsed.runs.slice(0, MAX_INBOX_ITEMS);
      }
      updatedAt = Number(parsed?.updatedAt || 0);
    } catch {}
  }
  return { runs, updatedAt, lastExpectedRaw: typeof raw === "string" ? raw : null };
}

export async function saveInboxStore(runs, lastExpectedRaw = null) {
  const payload = {
    version: 1,
    runs: Array.isArray(runs) ? runs.slice(0, MAX_INBOX_ITEMS) : [],
    updatedAt: Date.now(),
  };
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  const filePath = getInboxPath();
  try {
    await writeTextFile(filePath, serialized, lastExpectedRaw);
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

export async function checkSchedulerStatus() {
  if (typeof exec !== "function") return { ok: false, daemonLoaded: false, agents: {} };
  try {
    const res = await exec("python3", [getSchedulerPath(), "--status"], { timeout: 10_000 });
    if (res?.code !== 0 || !res?.stdout?.trim()) {
      return { ok: false, daemonLoaded: false, agents: {} };
    }
    return JSON.parse(res.stdout.trim());
  } catch {
    return { ok: false, daemonLoaded: false, agents: {} };
  }
}

export async function runTaskNow(taskId, timeoutSec = 180) {
  if (typeof exec !== "function") return { ok: false, error: "exec() unavailable" };
  try {
    const res = await exec("python3", [getSchedulerPath(), "--run-task", String(taskId)], {
      timeout: Math.max(30_000, (Number(timeoutSec || 180) + 15) * 1000),
    });
    if (res?.code !== 0 || !res?.stdout?.trim()) {
      return { ok: false, error: res?.stderr?.trim() || "Scheduler runner failed" };
    }
    return JSON.parse(res.stdout.trim());
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

export function buildFollowUpPrompt(run) {
  const lines = [
    `Follow up on scheduled task report: **${run?.taskName || "Scheduled Task"}**`,
    `- Agent: \`${run?.agent || "claude"}\` (${run?.mode || "safe"})`,
    `- Status: ${run?.ok ? "OK" : "FAILED"}`,
    run?.cwd ? `- Working Directory: \`${run.cwd}\`` : null,
    "",
    "### Report Output",
    "```markdown",
    String(run?.output || "").slice(0, 8000),
    "```",
    "",
    "Please help me review and act on the key items above.",
  ].filter((x) => x !== null);
  return lines.join("\n");
}

function cleanAgentTitle(title) {
  if (!title) return "";
  return String(title).replace(/^[^\p{L}\p{N}./~_-]+/u, "").trim();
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
    const rowName = tab?.named ? tab.name : cleanAgentTitle(title) || a.program?.name || a.app || "Agent";
    const baseLabel = a.space_name ? `${a.space_name} · ${rowName}` : rowName;
    candidates.push({
      address: a.address,
      space: a.space,
      tab: a.tab,
      shortLabel: baseLabel,
      label: `${baseLabel} (${a.status || "idle"})`,
      isFocused: Boolean(a.focused || (f?.terminal && a.address === f.terminal)),
    });
  }

  const selected =
    (preferredAddress && candidates.find((c) => c.address === preferredAddress)) ||
    candidates.find((c) => c.isFocused) ||
    candidates.find((c) => f?.tab && c.tab === f.tab) ||
    candidates.find((c) => f?.space && c.space === f.space) ||
    candidates[0] ||
    null;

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
