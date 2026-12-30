// Gets the numbers from agent_limits.py and puts them into words.
import { appHome, exec } from "herdr";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FIVE_HOURS = 300;
const WEEK = 10080;

export async function readLimits(...options) {
  const { code, stdout, stderr } = await exec("python3", [
    `${appHome()}/mods/agent-quotas/agent_limits.py`,
    ...options,
  ]);
  if (code !== 0) throw new Error(stderr.trim() || `agent_limits.py ended with code ${code}`);
  return JSON.parse(stdout);
}

/** A number that was read a while ago means nothing any more once its window is over */
export function asOfNow({ claude, codex, antigravity }) {
  const check = (owner) => ({
    ...owner,
    windows: owner.windows.map((w) => (w.endsAt <= Date.now() ? { ...w, used: null } : w)),
  });
  return {
    claude: claude.map(check),
    codex: codex.map(check),
    antigravity: antigravity && { ...antigravity, groups: antigravity.groups.map(check) },
  };
}

export function formatTokenCount(count) {
  if (count === null || count === undefined) return "—";
  if (count >= 1_000_000_000) return `${(count / 1_000_000_000).toFixed(1)}B`;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function timeLeft(ms) {
  if (ms >= DAY) return `${Math.floor(ms / DAY)}d ${Math.floor((ms % DAY) / HOUR)}h`;
  if (ms >= HOUR) return `${Math.floor(ms / HOUR)}h ${Math.floor((ms % HOUR) / MINUTE)}m`;
  return `${Math.floor(ms / MINUTE)}m`;
}

export function age(at) {
  if (!at) return "No numbers yet";
  const ms = Date.now() - at;
  if (ms < MINUTE) return "Just now";
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h ago`;
  if (ms < 2 * DAY) return "Yesterday";
  return `${Math.floor(ms / DAY)}d ago`;
}

export function resetText({ resetsAt }) {
  if (!resetsAt) return "";
  const left = resetsAt - Date.now();
  return left > 0 ? `Resets in ${timeLeft(left)}` : `Reset ${age(resetsAt).toLowerCase()}`;
}

/** One name for each place it is shown in */
const WINDOW_NAMES = {
  [FIVE_HOURS]: { card: "5hr Window", group: "5-Hour Window", row: "5h", short: "5h" },
  [WEEK]: { card: "Week Limit", group: "Weekly Window", row: "Week", short: "Wk" },
};

export function windowName(minutes, place) {
  const length = minutes % 1440 ? `${minutes / 60}h` : `${minutes / 1440}d`;
  return WINDOW_NAMES[minutes]?.[place] ?? (place === "card" ? `${length} Limit` : length);
}

/** What a tool's card shows even before there are numbers */
export function expectedWindows(tool, windows) {
  if (tool === "codex") return windows.length ? windows : [{ minutes: WEEK, used: null }];
  return [FIVE_HOURS, WEEK].map((minutes) => windows.find((w) => w.minutes === minutes) ?? { minutes, used: null });
}

export function money(amount, currency) {
  return currency === "USD" ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`;
}

export function planName(plan) {
  return plan ? plan[0].toUpperCase() + plan.slice(1).replaceAll("_", " ") : "";
}

export function lastUsed(accounts) {
  return accounts.reduce((last, account) => (account.usedAt > last.usedAt ? account : last));
}

/** The one number of an account that matters now. Extra credit is only used when a limit is reached. */
export function accountSummary({ windows, extra }) {
  const valid = windows.filter((w) => w.used !== null);
  if (extra && (!windows.length || valid.some((w) => w.used >= 100))) {
    const part = extra.used === null ? "" : ` (${extra.used}%)`;
    return { text: `Credit: ${money(extra.spent, extra.currency)}${part}`, used: extra.used };
  }
  if (!valid.length) return { text: "—", used: null };
  return { text: `${windowName(valid[0].minutes, "row")}: ${valid[0].used}%`, used: valid[0].used };
}

/** Prompts use up the 5 hours first and then the week. Some models only have a week. */
export function antigravitySummary({ groups }) {
  const group = groups.find((g) => g.active) ?? groups[0];
  const valid = group?.windows.filter((w) => w.used !== null) ?? [];
  if (!valid.length) return { text: "—", used: null };
  const { minutes, used } = valid.find((w) => w.used < 100) ?? valid.at(-1);
  const name = group.label === "Argon" ? group.label : `${group.label} ${windowName(minutes, "short")}`;
  return { text: `${name}: ${used}% (${100 - used}% left)`, used };
}
