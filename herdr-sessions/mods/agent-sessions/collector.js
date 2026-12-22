// Session collector, alias store, and resume helpers for agent-sessions mod
import { appHome, exec, run, readTextFile, writeTextFile } from "herdr";

const CACHE = new Map();
const IN_FLIGHT = new Map();
const CACHE_TTL_MS = 15000;

export const PROVIDERS = [
  { key: "all", label: "All", short: "All" },
  { key: "claude", label: "Claude", short: "C", icon: "mods/agent-sessions/claude.svg" },
  { key: "codex", label: "Codex", short: "X", icon: "mods/agent-sessions/codex.svg" },
  { key: "antigravity", label: "Antigravity", short: "A", icon: "mods/agent-sessions/antigravity.svg" },
];

export function resolveCollectorPath() {
  const h = typeof appHome === "function" ? appHome() : "";
  return `${h}/mods/agent-sessions/collector.py`;
}

export function resolveAliasesPath() {
  const h = typeof appHome === "function" ? appHome() : "";
  return `${h}/session-names.json`;
}

export function sessionKey(session) {
  if (!session?.provider || !session?.id) return "";
  return session.profile
    ? `${session.provider}:${session.profile}:${session.id}`
    : `${session.provider}:${session.id}`;
}

export function resolveDisplayTitle(session, aliases = {}) {
  const key = sessionKey(session);
  const custom = key && aliases && typeof aliases[key] === "string" ? aliases[key].trim() : "";
  return custom || session?.title || "";
}

export async function loadSessionAliases() {
  const filePath = resolveAliasesPath();
  if (!filePath || typeof readTextFile !== "function") {
    return { aliases: {}, raw: null };
  }
  try {
    const raw = await readTextFile(filePath);
    if (typeof raw !== "string" || !raw.trim()) {
      return { aliases: {}, raw: typeof raw === "string" ? raw : null };
    }
    const parsed = JSON.parse(raw);
    const aliases = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    return { aliases, raw };
  } catch {
    return { aliases: {}, raw: null };
  }
}

export async function saveSessionAlias(session, nextName, currentAliases = {}, lastRaw = null) {
  const key = sessionKey(session);
  if (!key) return { aliases: currentAliases, raw: lastRaw, ok: false };

  const updated = { ...(currentAliases || {}) };
  const trimmed = String(nextName ?? "").trim();
  if (!trimmed || trimmed === session?.title) {
    delete updated[key];
  } else {
    updated[key] = trimmed;
  }

  const filePath = resolveAliasesPath();
  if (!filePath || typeof writeTextFile !== "function") {
    return { aliases: updated, raw: lastRaw, ok: true };
  }

  const serialized = JSON.stringify(updated, null, 2) + "\n";
  try {
    await writeTextFile(filePath, serialized, lastRaw);
    return { aliases: updated, raw: serialized, ok: true };
  } catch {
    try {
      const fresh = typeof readTextFile === "function" ? await readTextFile(filePath) : null;
      const expected = typeof fresh === "string" ? fresh : null;
      await writeTextFile(filePath, serialized, expected);
      return { aliases: updated, raw: serialized, ok: true };
    } catch (err) {
      console.error("saveSessionAlias failed:", err);
      return { aliases: currentAliases, raw: lastRaw, ok: false };
    }
  }
}

export function buildResumeArgv(session) {
  if (!session?.id || !session?.provider) return null;
  const id = String(session.id).trim();
  if (!id) return null;
  const configDir = session.configDir ? String(session.configDir).trim() : "";
  switch (session.provider) {
    case "claude":
      if (configDir) {
        return ["env", `CLAUDE_CONFIG_DIR=${configDir}`, "CLAUDE_CODE_NO_FLICKER=1", "claude", "--resume", id];
      }
      return ["claude", "--resume", id];
    case "codex":
      if (configDir) {
        return ["env", `CODEX_HOME=${configDir}`, "codex", "resume", id];
      }
      return ["codex", "resume", id];
    case "antigravity":
      return ["agy", "--resume", id];
    default:
      return null;
  }
}

export function formatResumeCommand(session) {
  const argv = buildResumeArgv(session);
  if (!argv) return "";
  return argv.map((arg) => (/[\s"'$`\\]/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");
}

export function resumeSessionInTab(session, { spaceId = "", fallbackFolder = "", displayTitle = "" } = {}) {
  const argv = buildResumeArgv(session);
  if (!argv) return { ok: false, error: "Unsupported session provider or missing ID" };

  const folder = session.cwd || fallbackFolder || undefined;
  const rawTitle = (displayTitle || session.title || `${session.provider} session`).trim();
  const tabName = rawTitle.length > 26 ? `${rawTitle.slice(0, 25).trim()}…` : rawTitle;

  const args = {
    name: tabName,
    argv,
    focus: true,
  };
  if (spaceId) args.space = spaceId;
  if (folder) args.folder = folder;

  try {
    run("tab.new", args);
    return { ok: true, args, error: null };
  } catch (err) {
    return { ok: false, args, error: String(err) };
  }
}

export function clearSessionsCache() {
  CACHE.clear();
  IN_FLIGHT.clear();
}

export async function fetchSessions({ cwd = "", scope = "folder", provider = "all", limit = 15, force = false } = {}) {
  const normalizedScope = scope === "all" ? "all" : "folder";
  const effectiveCwd = normalizedScope === "all" ? "" : (cwd || "");
  const cacheKey = `${effectiveCwd}::${normalizedScope}::${provider}::${limit}`;
  const now = Date.now();
  if (!force && CACHE.has(cacheKey)) {
    const entry = CACHE.get(cacheKey);
    if (now - entry.timestamp < CACHE_TTL_MS) {
      return entry.data;
    }
  }

  if (IN_FLIGHT.has(cacheKey)) {
    return IN_FLIGHT.get(cacheKey);
  }

  const scriptPath = resolveCollectorPath();
  const args = [
    scriptPath,
    "--cwd",
    effectiveCwd,
    "--scope",
    normalizedScope,
    "--provider",
    provider || "all",
    "--limit",
    String(limit || 15),
  ];

  const promise = (async () => {
    try {
      const res = await exec("python3", args, { timeout: 6000 });
      if (res && res.code === 0 && res.stdout) {
        const data = JSON.parse(res.stdout);
        CACHE.set(cacheKey, { timestamp: Date.now(), data });
        return data;
      }
    } catch (err) {
      console.error("fetchSessions failed:", err);
    } finally {
      IN_FLIGHT.delete(cacheKey);
    }

    return {
      cwd: effectiveCwd,
      scope: normalizedScope,
      provider: provider || "all",
      sessions: [],
      error: true,
    };
  })();

  IN_FLIGHT.set(cacheKey, promise);
  return promise;
}
