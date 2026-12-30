// Agent status collector for Claude Code, Codex, and Antigravity
import { home, readTextFile, exec, appHome } from "herdr";

const STATUSLINE = ".cache/herdr/claude-statusline.json";
const CORE_TERMINALS = ".local/state/herdr-core/default/terminals.json";
const READ_LIMITS_EVERY_MS = 30_000;
const LOOK_AGAIN_AFTER_MS = 10_000;

function formatTimeRemaining(ms) {
  const hours = Math.floor(ms / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  if (hours >= 24) return `in ${Math.floor(hours / 24)}d ${hours % 24}h`;
  return hours > 0 ? `in ${hours}h ${mins}m` : `in ${mins}m`;
}

export function formatEffort(effort) {
  if (!effort) return "";
  const s = String(effort).trim().toLowerCase();
  if (s === "med" || s === "medium") return "medium";
  if (s === "high") return "high";
  if (s === "low") return "low";
  if (s === "extra_high" || s === "extra-high" || s === "extra high") return "extra high";
  return s;
}

export function formatShortModel(model) {
  if (!model) return "";
  const s = String(model);
  if (s.startsWith("claude-")) {
    return s.replace("claude-", "").replace(/-/g, " ");
  }
  return s;
}

export function formatCwd(cwd, userHome) {
  if (!cwd) return null;
  const h = userHome || "";
  if (h && (cwd === h || cwd === `${h}/`)) return "~";
  if (h && cwd.startsWith(h)) {
    const rel = cwd.slice(h.length).replace(/^\/+/, "");
    const parts = rel.split("/").filter(Boolean);
    return parts[parts.length - 1] || "~";
  }
  const parts = cwd.split("/").filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

export function shrinkPath(cwd, userHome, maxLen = 28) {
  if (!cwd) return "";
  let path = cwd;
  let isHome = false;

  if (userHome && path.startsWith(userHome)) {
    path = path.slice(userHome.length);
    isHome = true;
  }

  const parts = path.split("/").filter(Boolean);
  const formatted = isHome ? (parts.length === 0 ? "~" : `~/${parts.join("/")}`) : cwd;

  // If already at most 2 segments or short enough, don't shrink
  if (parts.length <= 2 || formatted.length <= maxLen) {
    return formatted;
  }

  // Keep last 2 segments full, shrink preceding segments to first character
  const leading = parts.slice(0, -2).map((seg) => {
    if (seg.startsWith(".") && seg.length > 1) return seg.slice(0, 2);
    return seg[0];
  });
  const trailing = parts.slice(-2);

  const contracted = [...leading, ...trailing].join("/");
  return isHome ? `~/${contracted}` : `/${contracted}`;
}

export function detectActiveAgent({ focused, panes, agents }) {
  const f = typeof focused === "function" ? focused() : null;
  const allPanes = typeof panes === "function" ? panes() : [];
  const allAgents = typeof agents === "function" ? agents() : [];

  // Match focused pane safely (require truthy pane id)
  const currentPane = allPanes.find(
    (p) => p.focused || (f?.pane && p.pane === f.pane)
  );

  // If focused pane is a regular shell (zsh/bash/fish), no agent is active
  if (currentPane?.program?.shell) {
    return null;
  }

  // Match focused agent safely (require truthy id)
  const currentAgent = allAgents.find(
    (a) => a.focused || (f?.agent && a.address === f.agent) || (f?.pane && a.pane === f.pane)
  );

  const apps = [
    currentPane?.app,
    currentAgent?.app,
  ].filter(Boolean).map((s) => String(s).toLowerCase());

  for (const app of apps) {
    if (app === "claude-code" || app === "claude") return "claude";
    if (app === "codex") return "codex";
    if (app === "antigravity" || app === "agy") return "antigravity";
  }

  const progKeys = [
    currentPane?.program?.key,
    currentPane?.program?.name,
    currentAgent?.program?.key,
    currentAgent?.program?.name,
  ].filter(Boolean).map((s) => String(s).toLowerCase());

  for (const key of progKeys) {
    if (key === "shell") continue;
    if (key === "claude" || key === "claude-code" || key === "claude code") return "claude";
    if (key === "codex") return "codex";
    if (key === "antigravity" || key === "agy") return "antigravity";
  }

  // Strict title check (only if not a path containing slashes)
  const titles = [currentPane?.title, currentAgent?.title]
    .filter(Boolean)
    .map((s) => String(s).trim().toLowerCase())
    .filter((s) => !s.includes("/"));

  for (const title of titles) {
    if (title === "claude" || title === "claude code" || title.startsWith("claude code -")) return "claude";
    if (title === "codex" || title.startsWith("codex -")) return "codex";
    if (title === "antigravity" || title === "agy" || title.startsWith("agy -")) return "antigravity";
  }

  return null;
}

const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task", "subagent", "dispatch_agent"]);

function markSubagentDoneByNotification(raw, tasks, agentIdToTaskId) {
  if (!raw) return;
  for (const match of raw.matchAll(/<tool-use-id>([^<]+)<\/tool-use-id>/g)) {
    const task = tasks.get(match[1]);
    if (task) task.status = "done";
  }
  for (const match of raw.matchAll(/(?:<task-id>|<agent-message from=")([^"<]+)/g)) {
    const tid = agentIdToTaskId.get(match[1]);
    const task = tid ? tasks.get(tid) : null;
    if (task) task.status = "done";
  }
}

export function parseTranscriptTasks(transcriptContent) {
  if (!transcriptContent) return [];
  const lines = transcriptContent.split("\n").filter(Boolean);
  const tasks = new Map();
  const agentIdToTaskId = new Map();

  for (const line of lines) {
    if (line.includes('"api-request-blob"')) continue;
    if (
      !line.includes("tool_use") &&
      !line.includes("tool_result") &&
      !line.includes("task-notification") &&
      !line.includes("agent-message") &&
      !line.includes("tool-use-id")
    ) {
      continue;
    }
    try {
      const entry = JSON.parse(line);
      if (!entry || entry.type === "api-request-blob") continue;

      if (entry.type === "queue-operation" || entry.type === "attachment") {
        const raw = String(entry.content || entry.attachment?.prompt || "");
        markSubagentDoneByNotification(raw, tasks, agentIdToTaskId);
        continue;
      }

      const msg = entry.message || entry;
      if (typeof msg?.content === "string") {
        if (msg.content.includes("<task-notification>") || msg.content.includes("<agent-message")) {
          markSubagentDoneByNotification(msg.content, tasks, agentIdToTaskId);
        }
        continue;
      }

      const contents = Array.isArray(msg?.content) ? msg.content : [];
      const tur = entry.toolUseResult;

      for (const item of contents) {
        if (!item || typeof item !== "object") continue;
        if (item.type === "tool_use" && SUBAGENT_TOOL_NAMES.has(item.name)) {
          if (!item.id || tasks.has(item.id)) continue;
          const inp = item.input || {};
          const name =
            inp.description ||
            inp.name ||
            inp.subagent_type ||
            (typeof inp.prompt === "string" ? inp.prompt.slice(0, 30) : "") ||
            "Subagent";
          tasks.set(item.id, {
            id: item.id,
            name: String(name),
            status: "running",
          });
        } else if (item.type === "tool_result" && tasks.has(item.tool_use_id)) {
          const t = tasks.get(item.tool_use_id);
          const isAsync =
            (tur && typeof tur === "object" && (tur.isAsync === true || tur.status === "async_launched")) ||
            JSON.stringify(item.content || "").includes("Async agent launched");

          if (isAsync) {
            const aid = tur && typeof tur === "object" ? tur.agentId : null;
            if (aid) {
              t.agentId = aid;
              agentIdToTaskId.set(aid, item.tool_use_id);
            }
          } else {
            t.status = "done";
          }
        }
      }
    } catch {}
  }

  return Array.from(tasks.values()).map(({ id, name, status }) => ({ id, name, status }));
}

async function collectClaudeSubagentsViaProbe(transcriptPath, h) {
  if (typeof exec !== "function" || !transcriptPath) return null;
  try {
    const appH = typeof appHome === "function" ? appHome() : `${h}/.config/herdr-app`;
    const probeCandidates = [
      `${appH}/mods/enhanced-status/claude_subagents.py`,
    ];

    let probeScript = probeCandidates[0];
    for (const cand of probeCandidates) {
      const exists = await readTextFile(cand).catch(() => null);
      if (exists) {
        probeScript = cand;
        break;
      }
    }

    const res = await exec("python3", [probeScript, "--transcript", transcriptPath]).catch(() => null);
    if (res?.code === 0 && res?.stdout?.trim()) {
      const parsed = JSON.parse(res.stdout.trim());
      if (Array.isArray(parsed?.items)) {
        return parsed.items;
      }
    }
  } catch {}
  return null;
}

function mergeSubagents(parsedItems, probeItems) {
  if (!Array.isArray(probeItems) || probeItems.length === 0) {
    return parsedItems;
  }
  if (!Array.isArray(parsedItems) || parsedItems.length === 0) {
    return probeItems;
  }
  const merged = new Map();
  for (const item of parsedItems) {
    if (item?.id) merged.set(item.id, item);
  }
  for (const item of probeItems) {
    if (!item?.id) continue;
    const prev = merged.get(item.id);
    if (!prev) {
      merged.set(item.id, item);
    } else {
      merged.set(item.id, {
        ...prev,
        ...item,
        status: prev.status === "done" || item.status === "done" ? "done" : item.status,
      });
    }
  }
  return Array.from(merged.values());
}

async function readJson(path) {
  try {
    return JSON.parse(await readTextFile(path));
  } catch {
    return null;
  }
}

// Every Claude session overwrites the same statusline file, so keep the last
// report of each one. Lives on globalThis to survive a mod reload.
async function rememberStatusline() {
  const seen = (globalThis.enhancedStatusClaude ??= { latest: null, sessions: new Map() });
  const live = await readJson(`${home()}/${STATUSLINE}`);
  if (!live) return seen;
  seen.latest = live;
  if (live.session_id) seen.sessions.set(live.session_id, live);
  return seen;
}

async function runLimits(...options) {
  const script = `${appHome()}/mods/enhanced-status/agent_limits.py`;
  const { code, stdout, stderr } = await exec("python3", [script, ...options]);
  if (code !== 0) throw new Error(stderr);
  return JSON.parse(stdout);
}

const limits = { data: null, readAt: 0, answer: null, reading: null, isAsking: false };

// Every account with its quotas. Read again when Claude has answered, because only
// an answer brings new numbers. A failed read leaves the numbers of the last one.
async function readLimits(live) {
  const answer = JSON.stringify([live?.session_id, live?.cost?.total_api_duration_ms, live?.rate_limits]);
  if (answer !== limits.answer || Date.now() - limits.readAt >= READ_LIMITS_EVERY_MS) {
    Object.assign(limits, { answer, readAt: Date.now() });
    limits.reading = runLimits().then(
      (data) => {
        limits.data = data;
        if (data.antigravity?.due) askAntigravity();
      },
      () => {}
    );
  }
  await limits.reading;
  return limits.data ?? { claude: [], codex: [], antigravity: null };
}

// Takes seconds, so nothing waits for it
async function askAntigravity() {
  if (limits.isAsking) return;
  limits.isAsking = true;
  try {
    limits.data = await runLimits("--ask", "antigravity");
  } catch {
  } finally {
    limits.isAsking = false;
  }
}

async function foregroundPid(terminal) {
  if (!terminal) return null;
  const core = await readJson(`${home()}/${CORE_TERMINALS}`);
  const found = Object.values(core?.terminals ?? {}).find((t) => t.address === terminal && t.state === "live");
  return found?.foreground?.pid ?? null;
}

const lastUsed = (accounts) =>
  accounts.reduce((last, account) => (last && last.usedAt >= account.usedAt ? last : account), null);

const WINDOW_NAMES = { 300: ["5h", "5-Hour"], 10080: ["7d", "7-Day"] };

function describeWindow({ minutes, used, resetsAt, endsAt }) {
  const length = minutes % 1440 ? `${minutes / 60}h` : `${minutes / 1440}d`;
  const [label, name] = WINDOW_NAMES[minutes] ?? [length, length];
  const isOver = endsAt <= Date.now();
  return {
    label,
    name,
    percent: isOver ? null : used,
    timeRemaining: resetsAt && !isOver ? formatTimeRemaining(resetsAt - Date.now()) : null,
  };
}

// The name is only worth showing when there is something to tell apart
const accountStatus = (account, accounts, windows = account?.windows ?? []) => ({
  account: accounts.length > 1 ? (account?.name ?? "") : "",
  limits: windows.map(describeWindow),
});

// Claude Code records the session each process is running in <account>/sessions/<pid>.json.
async function findClaudeSession(terminal, accounts) {
  const pid = await foregroundPid(terminal);
  if (!pid) return null;
  for (const account of accounts) {
    const session = await readJson(`${account.folder}/sessions/${pid}.json`);
    if (session?.pid === pid && session.sessionId) return { account, id: session.sessionId, cwd: session.cwd };
  }
  return null;
}

// For a session outside the ~/.claude* folders
function reportedWindows(rateLimits) {
  return [
    [300, rateLimits?.five_hour],
    [10080, rateLimits?.seven_day],
  ]
    .filter(([, limit]) => typeof limit?.used_percentage === "number")
    .map(([minutes, limit]) => ({
      minutes,
      used: Math.round(limit.used_percentage),
      resetsAt: limit.resets_at * 1000,
      endsAt: limit.resets_at * 1000,
    }));
}

async function collectClaudeSubagents(transcriptPath) {
  if (!transcriptPath) return [];
  const [transcriptRaw, probeItems] = await Promise.all([
    readTextFile(transcriptPath).catch(() => null),
    collectClaudeSubagentsViaProbe(transcriptPath, home()).catch(() => null),
  ]);
  return mergeSubagents(transcriptRaw ? parseTranscriptTasks(transcriptRaw) : [], probeItems);
}

async function getClaudeStatus(accounts, seen, terminal) {
  const session = await findClaudeSession(terminal, accounts);
  const live = session ? seen.sessions.get(session.id) : seen.latest;
  if (!live) {
    // Nothing reported yet: only the account's quota and the session's path are known
    const account = session?.account ?? lastUsed(accounts);
    return account && { ...accountStatus(account, accounts), contextPercent: null, cwd: session?.cwd ?? null };
  }

  const account =
    session?.account ??
    accounts.find(({ folders }) => folders.some((folder) => live.transcript_path?.startsWith(`${folder}/`)));
  const costUsd = live.cost?.total_cost_usd;
  const subagents = await collectClaudeSubagents(live.transcript_path);
  return {
    ...accountStatus(account, accounts, account?.windows ?? reportedWindows(live.rate_limits)),
    model: live.model?.display_name || live.model?.id,
    effort: live.effort?.level,
    contextPercent: live.context_window?.used_percentage ?? null,
    contextTokens: live.context_window?.total_input_tokens ?? 0,
    cost: typeof costUsd === "number" ? `$${costUsd.toFixed(2)}` : null,
    cwd: live.cwd || live.workspace?.current_dir || null,
    subagents: {
      total: subagents.length,
      running: subagents.filter((s) => s.status === "running").length,
      done: subagents.filter((s) => s.status === "done").length,
      items: subagents,
    },
  };
}

const codexPrograms = new Map();
let lastViewedCodex = null;

// Which account a running Codex uses doesn't change, so it is only looked up until it is known
async function findCodexAccount(terminal, accounts) {
  if (accounts.length < 2) return accounts[0] ?? null;
  const pid = await foregroundPid(terminal);
  if (!pid) return null;
  const program = `${terminal} ${pid}`;
  let known = codexPrograms.get(program);
  if (!known || (!known.folder && Date.now() - known.at >= LOOK_AGAIN_AFTER_MS)) {
    const found = await runLimits("--codex-terminal", String(pid)).catch(() => null);
    known = { folder: found?.codexTerminal ?? null, at: Date.now() };
    codexPrograms.set(program, known);
  }
  return accounts.find(({ folder }) => folder === known.folder) ?? null;
}

async function getCodexStatus(accounts, terminal) {
  const viewed = terminal === null ? null : await findCodexAccount(terminal, accounts);
  if (viewed) lastViewedCodex = viewed.folder;
  if (!accounts.length) return null;
  // The wrong account is worse than none, so the focused terminal gets no guess
  const account =
    terminal === null ? (accounts.find(({ folder }) => folder === lastViewedCodex) ?? lastUsed(accounts)) : viewed;
  return {
    ...accountStatus(account, accounts),
    model: account?.model,
    effort: account?.effort,
    tokensToday: account?.tokensToday,
  };
}

function getAntigravityStatus({ groups, model, effort }) {
  const group = groups.find(({ active }) => active) ?? groups[0];
  return { ...accountStatus(group, []), model, effort };
}

/** `codexTerminal` is null when no Codex is focused. A tool that isn't on this computer is null. */
export async function collectAllAgentsStatus({ claudeTerminal = null, codexTerminal = null } = {}) {
  const seen = await rememberStatusline();
  const { claude, codex, antigravity } = await readLimits(seen.latest);
  const [claudeStatus, codexStatus, quotaWindow] = await Promise.all([
    getClaudeStatus(claude, seen, claudeTerminal).catch(() => null),
    getCodexStatus(codex, codexTerminal).catch(() => null),
    readJson(`${appHome()}/mods/agent-quotas/mod.json`),
  ]);
  return {
    claude: claudeStatus,
    codex: codexStatus,
    antigravity: antigravity && getAntigravityStatus(antigravity),
    hasQuotaWindow: Boolean(quotaWindow),
  };
}
