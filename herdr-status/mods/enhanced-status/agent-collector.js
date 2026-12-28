// Agent status collector for Claude Code, Codex, and Antigravity
import { home, readTextFile, exec, appHome } from "herdr";

let codexCache = { data: null, timestamp: 0 };
let agyCache = { data: null, timestamp: 0 };
const CACHE_TTL_MS = 30_000;

const STATUSLINE = ".cache/team-monitor/claude-statusline-input.json";
const CORE_TERMINALS = ".local/state/herdr-core/default/terminals.json";
const CLAUDE_ACCOUNTS = [".claude-work", ".claude"];

export function formatTimeRemaining(isoOrTimestamp) {
  if (!isoOrTimestamp) return null;
  const target =
    typeof isoOrTimestamp === "number"
      ? (isoOrTimestamp < 1e11 ? isoOrTimestamp * 1000 : isoOrTimestamp)
      : !isNaN(Number(isoOrTimestamp)) && String(isoOrTimestamp).length <= 10
      ? Number(isoOrTimestamp) * 1000
      : new Date(isoOrTimestamp).getTime();

  const now = Date.now();
  const diffMs = target - now;
  if (diffMs <= 0) return "Resets soon";
  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `in ${days}d ${remHours}h`;
  }
  if (hours > 0) return `in ${hours}h ${mins}m`;
  return `in ${mins}m`;
}

export function formatTokenCount(num) {
  if (!num || isNaN(num)) return "0";
  if (num >= 1_000_000_000) return (num / 1_000_000_000).toFixed(1) + "B";
  if (num >= 1_000_000) return (num / 1_000_000).toFixed(1) + "M";
  if (num >= 1_000) return (num / 1_000).toFixed(1) + "k";
  return String(num);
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

const accountOf = (transcriptPath) => transcriptPath?.split("/projects/")[0];

// Idle sessions keep rewriting the numbers from their last request. Usage only
// grows until the window resets, so the higher one is the newer one.
function latestLimit(known, next) {
  if (!known || !next) return next ?? known;
  if (known.resets_at !== next.resets_at) return known.resets_at > next.resets_at ? known : next;
  return known.used_percentage > next.used_percentage ? known : next;
}

// Every Claude session overwrites the same statusline file, so keep the last
// report of each one. Lives on globalThis to survive a mod reload.
async function rememberStatusline() {
  const seen = (globalThis.enhancedStatusClaude ??= { latest: null, sessions: new Map(), limits: new Map() });
  const live = await readJson(`${home()}/${STATUSLINE}`);
  if (!live) return seen;
  seen.latest = live;
  if (live.session_id) seen.sessions.set(live.session_id, live);
  if (live.rate_limits && live.transcript_path) {
    const account = accountOf(live.transcript_path);
    const known = seen.limits.get(account);
    seen.limits.set(account, {
      five_hour: latestLimit(known?.five_hour, live.rate_limits.five_hour),
      seven_day: latestLimit(known?.seven_day, live.rate_limits.seven_day),
    });
  }
  return seen;
}

// Claude Code records the session each process is running in <account>/sessions/<pid>.json.
async function findClaudeSession(terminal, h) {
  const core = await readJson(`${h}/${CORE_TERMINALS}`);
  const pid = Object.values(core?.terminals ?? {}).find((t) => t.address === terminal && t.state === "live")?.foreground?.pid;
  if (!pid) return null;
  for (const name of CLAUDE_ACCOUNTS) {
    const account = `${h}/${name}`;
    const session = await readJson(`${account}/sessions/${pid}.json`);
    if (session?.pid === pid && session.sessionId) return { account, id: session.sessionId, cwd: session.cwd };
  }
  return null;
}

function currentLimit(limit) {
  const percent = limit?.used_percentage ?? limit?.utilization;
  const resetsAt = limit?.resets_at ?? null;
  const resetMs = typeof resetsAt === "number" ? resetsAt * 1000 : Date.parse(resetsAt);
  if (typeof percent !== "number" || resetMs <= Date.now()) return { percent: null, resetsAt: null };
  return { percent: Math.round(percent), resetsAt };
}

function claudeLimits(limits) {
  const fiveHour = currentLimit(limits?.five_hour);
  return {
    fiveHourPercent: fiveHour.percent,
    sevenDayPercent: currentLimit(limits?.seven_day).percent,
    fiveHourResetsAt: fiveHour.resetsAt,
    timeRemaining: formatTimeRemaining(fiveHour.resetsAt),
  };
}

async function cachedClaudeLimits(session, h) {
  const paths = CLAUDE_ACCOUNTS.map((name) => `${h}/${name}`)
    .filter((account) => !session || account === session.account)
    .map((account) => `${account}/.claude.json`);
  // The default account may keep its config next to its folder instead of inside
  if (!session || session.account === `${h}/.claude`) paths.push(`${h}/.claude.json`);
  const configs = await Promise.all(paths.map(readJson));
  const [latest] = configs
    .map((config) => config?.cachedUsageUtilization)
    .filter(Boolean)
    .sort((a, b) => (b.fetchedAtMs ?? 0) - (a.fetchedAtMs ?? 0));
  return latest?.utilization ?? (configs.some(Boolean) ? {} : null);
}

export async function getLiveClaudeStatus(terminal = null) {
  const h = home();
  const seen = await rememberStatusline();
  const session = terminal ? await findClaudeSession(terminal, h) : null;
  const liveJson = session ? seen.sessions.get(session.id) : seen.latest;

  if (liveJson) {
    const modelDisplay = liveJson.model?.display_name || liveJson.model?.id || "Claude";
    const effortLevel = liveJson.effort?.level || "";
    const ctxPercent = liveJson.context_window?.used_percentage ?? null;
    const ctxTokens = liveJson.context_window?.total_input_tokens ?? 0;
    const limits = seen.limits.get(accountOf(liveJson.transcript_path)) ?? liveJson.rate_limits;
    const costUsd = liveJson.cost?.total_cost_usd;
    const formattedCost = typeof costUsd === "number" ? `$${costUsd.toFixed(2)}` : null;
    const agentCwd = liveJson.cwd || liveJson.workspace?.current_dir || null;

    let subagents = [];
    if (liveJson.transcript_path) {
      const [transcriptRaw, probeItems] = await Promise.all([
        readTextFile(liveJson.transcript_path).catch(() => null),
        collectClaudeSubagentsViaProbe(liveJson.transcript_path, h).catch(() => null),
      ]);
      const parsedItems = transcriptRaw ? parseTranscriptTasks(transcriptRaw) : [];
      subagents = mergeSubagents(parsedItems, probeItems);
    }
    const subagentsRunning = subagents.filter((s) => s.status === "running").length;
    const subagentsDone = subagents.filter((s) => s.status === "done").length;

    return {
      id: "claude",
      name: "Claude Code",
      model: modelDisplay,
      effort: effortLevel,
      contextPercent: ctxPercent,
      contextTokens: ctxTokens,
      ...claudeLimits(limits),
      cost: formattedCost,
      cwd: agentCwd,
      subagents: {
        total: subagents.length,
        running: subagentsRunning,
        done: subagentsDone,
        items: subagents,
      },
      source: "live-session",
      available: true,
    };
  }

  // Nothing reported yet: only the account's quota and the session's path are known
  const limits = (session && seen.limits.get(session.account)) ?? (await cachedClaudeLimits(session, h));
  if (limits) {
    return {
      id: "claude",
      name: "Claude Code",
      model: "Claude",
      effort: "",
      contextPercent: null,
      contextTokens: 0,
      ...claudeLimits(limits),
      cost: null,
      cwd: session?.cwd ?? null,
      source: "cached-config",
      available: true,
    };
  }

  return {
    id: "claude",
    name: "Claude Code",
    model: "Claude",
    effort: "",
    contextPercent: null,
    fiveHourPercent: null,
    sevenDayPercent: null,
    cost: null,
    available: false,
  };
}

export async function getLiveCodexStatus() {
  const h = home();
  let model = "gpt-6.1-sol";
  let effort = "medium";

  // 1. Read config.toml for current model & reasoning effort
  try {
    const cfg = await readTextFile(`${h}/.codex/config.toml`).catch(() => null);
    if (cfg) {
      const mMatch = cfg.match(/model\s*=\s*["']([^"']+)["']/);
      if (mMatch) model = mMatch[1];
      const eMatch = cfg.match(/model_reasoning_effort\s*=\s*["']([^"']+)["']/);
      if (eMatch) effort = eMatch[1];
    }
  } catch {}

  // 2. Rate limits with cache TTL
  const now = Date.now();
  if (codexCache.data && now - codexCache.timestamp < CACHE_TTL_MS) {
    return {
      ...codexCache.data,
      model,
      effort,
    };
  }

  let weekPercent = null;
  let resetsAt = null;
  let resetCredits = 0;

  try {
    const appH = typeof appHome === "function" ? appHome() : `${h}/.config/herdr-app`;
    const probeCandidates = [
      `${appH}/mods/enhanced-status/codex_limits.py`,
      `${appH}/mods/workspace-status/codex_limits.py`,
      `${appH}/mods/agent-quotas/codex_limits.py`,
    ];

    let probeScript = probeCandidates[0];
    for (const cand of probeCandidates) {
      const exists = await readTextFile(cand).catch(() => null);
      if (exists) {
        probeScript = cand;
        break;
      }
    }

    if (typeof exec === "function") {
      const res = await exec("python3", [probeScript]).catch(() => null);
      if (res?.code === 0 && res?.stdout?.trim()) {
        const parsed = JSON.parse(res.stdout.trim());
        if (typeof parsed?.usedPercent === "number") {
          weekPercent = Math.round(parsed.usedPercent);
          resetsAt = parsed.resetsAt;
          resetCredits = parsed.resetCredits || 0;
        }
      }
    }
  } catch {}

  let tokensToday = 0;
  try {
    if (typeof exec === "function") {
      const dbPath = `${h}/.codex/state_5.sqlite`;
      const res = await exec("sqlite3", [
        "-csv",
        "-noheader",
        dbPath,
        "SELECT COALESCE(SUM(tokens_used), 0) FROM threads WHERE updated_at >= unixepoch('now', 'localtime', 'start of day', 'utc');",
      ]).catch(() => null);
      if (res?.code === 0 && res?.stdout) {
        tokensToday = Number(res.stdout.trim()) || 0;
      }
    }
  } catch {}

  const result = {
    id: "codex",
    name: "Codex",
    model,
    effort,
    weekPercent,
    tokensToday,
    formattedTokens: formatTokenCount(tokensToday),
    resetsAt,
    timeRemaining: formatTimeRemaining(resetsAt),
    resetCredits,
    available: true,
  };

  codexCache = { data: result, timestamp: now };
  return result;
}

export async function getLiveAntigravityStatus() {
  const h = home();
  let model = "Gemini 3.8 Flash";
  let effort = "";

  // 1. Read settings.json
  try {
    const raw = await readTextFile(`${h}/.gemini/antigravity-cli/settings.json`).catch(() => null);
    if (raw) {
      const cfg = JSON.parse(raw);
      if (cfg.model) model = cfg.model;
    }
  } catch {}

  const effortMatch = model.match(/\(([^)]+)\)/);
  if (effortMatch) {
    effort = formatEffort(effortMatch[1]);
    model = model.replace(/\s*\([^)]+\)/g, "").trim();
  }

  // 2. Limits with cache TTL
  const now = Date.now();
  if (agyCache.data && now - agyCache.timestamp < CACHE_TTL_MS) {
    return {
      ...agyCache.data,
      model,
      effort,
    };
  }

  let fiveHour = null;
  let weekly = null;

  try {
    const appH = typeof appHome === "function" ? appHome() : `${h}/.config/herdr-app`;
    const probeCandidates = [
      `${appH}/mods/enhanced-status/antigravity_limits.py`,
      `${appH}/mods/workspace-status/antigravity_limits.py`,
      `${appH}/mods/agent-quotas/antigravity_limits.py`,
    ];

    let probeScript = probeCandidates[0];
    for (const cand of probeCandidates) {
      const exists = await readTextFile(cand).catch(() => null);
      if (exists) {
        probeScript = cand;
        break;
      }
    }

    if (typeof exec === "function") {
      const res = await exec("python3", [probeScript]).catch(() => null);
      if (res?.code === 0 && res?.stdout?.trim()) {
        const parsed = JSON.parse(res.stdout.trim());
        if (parsed?.model) {
          const em = parsed.model.match(/\(([^)]+)\)/);
          if (em) {
            effort = formatEffort(em[1]);
            model = parsed.model.replace(/\s*\([^)]+\)/g, "").trim();
          } else {
            model = parsed.model;
          }
        }
        if (parsed?.fiveHour && typeof parsed.fiveHour.percent === "number") {
          fiveHour = {
            percent: parsed.fiveHour.percent,
            remainingPercent: parsed.fiveHour.remainingPercent ?? (100 - parsed.fiveHour.percent),
            resetsAt: parsed.fiveHour.resetTime,
            timeRemaining: formatTimeRemaining(parsed.fiveHour.resetTime),
          };
        }
        if (parsed?.weekly && typeof parsed.weekly.percent === "number") {
          weekly = {
            percent: parsed.weekly.percent,
            remainingPercent: parsed.weekly.remainingPercent ?? (100 - parsed.weekly.percent),
            resetsAt: parsed.weekly.resetTime,
            timeRemaining: formatTimeRemaining(parsed.weekly.resetTime),
          };
        }
      }
    }
  } catch {}

  let stepsToday = 0;
  try {
    if (typeof exec === "function") {
      const dbPath = `${h}/.gemini/antigravity-cli/conversation_summaries.db`;
      const res = await exec("sqlite3", [
        "-csv",
        "-noheader",
        dbPath,
        "SELECT COALESCE(SUM(step_count), 0) FROM conversation_summaries WHERE date(last_modified_time, 'localtime') = date('now', 'localtime');",
      ]).catch(() => null);
      if (res?.code === 0 && res?.stdout) {
        stepsToday = Number(res.stdout.trim()) || 0;
      }
    }
  } catch {}

  const result = {
    id: "antigravity",
    name: "Antigravity",
    model,
    effort,
    fiveHour,
    weekly,
    stepsToday,
    available: true,
  };

  agyCache = { data: result, timestamp: now };
  return result;
}

export async function collectAllAgentsStatus({ claudeTerminal = null } = {}) {
  const [claude, codex, antigravity] = await Promise.all([
    getLiveClaudeStatus(claudeTerminal).catch(() => ({ id: "claude", available: false })),
    getLiveCodexStatus().catch(() => ({ id: "codex", available: false })),
    getLiveAntigravityStatus().catch(() => ({ id: "antigravity", available: false })),
  ]);

  return { claude, codex, antigravity };
}
