// Shared Agent discovery, prompt formatting, and direct hc-send dispatch helper.
import { agents, exec, focused, hc, panes, spaces } from "herdr";

function cleanTitle(raw) {
  return String(raw || "")
    .replace(/^[\u2733\u2726\u2800-\u28ff\u25cf\u25cb\u25c6\u25aa\u2022\s]+/, "")
    .trim();
}

function isTellingTitle(title, progName, progKey) {
  const cleaned = cleanTitle(title);
  if (!cleaned) return false;
  const lower = cleaned.toLowerCase();
  if (lower === String(progName || "").toLowerCase()) return false;
  if (lower === String(progKey || "").toLowerCase()) return false;
  if (/^\d+$/.test(cleaned)) return false;
  return true;
}

export function resolveAvailableAgents(preferredAddress = null) {
  const f = typeof focused === "function" ? focused() : null;
  const allAgents = typeof agents === "function" ? agents() : [];
  const allPanes = typeof panes === "function" ? panes() : [];
  const allSpaces = typeof spaces === "function" ? spaces() : [];

  const paneByTerminal = new Map();
  const paneById = new Map();
  for (const p of allPanes) {
    if (p?.terminal) paneByTerminal.set(p.terminal, p);
    if (p?.pane) paneById.set(p.pane, p);
  }
  const spaceById = new Map(allSpaces.map((s) => [s.id, s]));

  const candidates = [];
  const seen = new Set();

  for (const a of allAgents) {
    if (!a?.address || seen.has(a.address)) continue;
    seen.add(a.address);
    const pane = paneByTerminal.get(a.address) || paneById.get(a.pane);
    const prog = a.program?.name || pane?.program?.name || a.app || "Agent";
    const progKey = (a.program?.key || pane?.program?.key || a.app || "").toLowerCase();
    const rawTitle = a.title || pane?.title;
    const rowName = isTellingTitle(rawTitle, prog, progKey) ? cleanTitle(rawTitle) : prog;
    const spaceName = a.space_name || spaceById.get(a.space)?.name || "";
    const baseLabel = spaceName && spaceName !== rowName ? `${spaceName} · ${rowName}` : rowName;

    candidates.push({
      address: a.address,
      baseLabel,
      label: baseLabel,
      shortLabel: rowName,
      tabIndex: a.tab_index ?? null,
      status: a.status || "idle",
      app: progKey || "agent",
      space: a.space || pane?.space || null,
      tab: a.tab || pane?.tab || null,
      cwd: pane?.cwd || null,
      isFocused: Boolean(a.focused || f?.agent === a.address || f?.terminal === a.address),
      isAgent: true,
    });
  }

  const focusedTerm = f?.agent || f?.terminal;
  if (focusedTerm && !seen.has(focusedTerm)) {
    seen.add(focusedTerm);
    const pane = paneByTerminal.get(focusedTerm) || paneById.get(f?.pane);
    const spaceName = spaceById.get(f?.space)?.name || "";
    const paneProg = pane?.program?.name || "Terminal";
    const rowName = isTellingTitle(pane?.title, paneProg, pane?.program?.key)
      ? cleanTitle(pane?.title)
      : paneProg;
    const baseLabel = spaceName && spaceName !== rowName ? `${spaceName} · ${rowName}` : rowName;

    candidates.push({
      address: focusedTerm,
      baseLabel,
      label: baseLabel,
      shortLabel: rowName,
      tabIndex: null,
      status: pane?.status || "idle",
      app: pane?.program?.key || "terminal",
      space: f?.space || pane?.space || null,
      tab: f?.tab || pane?.tab || null,
      cwd: pane?.cwd || f?.cwd || null,
      isFocused: true,
      isAgent: false,
    });
  }

  const labelCounts = new Map();
  const shortCounts = new Map();
  for (const c of candidates) {
    labelCounts.set(c.baseLabel, (labelCounts.get(c.baseLabel) || 0) + 1);
    shortCounts.set(c.shortLabel, (shortCounts.get(c.shortLabel) || 0) + 1);
  }
  candidates.forEach((c, idx) => {
    const suffix = ` #${c.tabIndex || idx + 1}`;
    if ((labelCounts.get(c.baseLabel) || 0) > 1) c.label = `${c.baseLabel}${suffix}`;
    if ((shortCounts.get(c.shortLabel) || 0) > 1) c.shortLabel = `${c.shortLabel}${suffix}`;
    delete c.baseLabel;
    delete c.tabIndex;
  });

  let selected = null;
  if (preferredAddress) {
    selected = candidates.find((c) => c.address === preferredAddress) || null;
  }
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

export async function copyToClipboard(text, cx = null) {
  if (!text) return false;
  try {
    if (typeof cx?.write_to_clipboard === "function") {
      cx.write_to_clipboard(text);
      return true;
    }
    if (typeof exec === "function") {
      const res = await exec("sh", [
        "-c",
        'printf "%s" "$1" | LC_ALL=en_US.UTF-8 LANG=en_US.UTF-8 __CF_USER_TEXT_ENCODING=0x1F5:0x8000100:0x8000100 pbcopy',
        "--",
        text,
      ]);
      return res.code === 0;
    }
  } catch {}
  return false;
}

export async function sendPromptToAgent(
  prompt,
  { targetAddress = null, force = false, fallbackCopy = true, cx = null } = {}
) {
  if (!prompt || !String(prompt).trim()) {
    return { ok: false, delivered: "none", target: null, error: "Empty prompt" };
  }

  const { candidates, selected } = resolveAvailableAgents(targetAddress);
  const target = targetAddress
    ? candidates.find((c) => c.address === targetAddress) || { address: targetAddress, shortLabel: targetAddress, label: targetAddress }
    : selected;

  if (target?.address && typeof hc === "function") {
    const args = ["send", ...(force ? ["--force"] : []), target.address, prompt];
    try {
      const res = await hc(args);
      if (res && res.code === 0) {
        return { ok: true, delivered: "agent", target, error: null };
      }
      const errMsg = res?.stderr || res?.stdout || "hc send failed";
      if (fallbackCopy) {
        const copied = await copyToClipboard(prompt, cx);
        if (copied) {
          return { ok: true, delivered: "clipboard", target, error: errMsg };
        }
      }
      return { ok: false, delivered: "none", target, error: errMsg };
    } catch (err) {
      if (fallbackCopy) {
        const copied = await copyToClipboard(prompt, cx);
        if (copied) {
          return { ok: true, delivered: "clipboard", target, error: String(err) };
        }
      }
      return { ok: false, delivered: "none", target, error: String(err) };
    }
  }

  if (fallbackCopy) {
    const copied = await copyToClipboard(prompt, cx);
    if (copied) {
      return { ok: true, delivered: "clipboard", target: null, error: "No active Agent terminal found" };
    }
  }

  return { ok: false, delivered: "none", target: null, error: "No active Agent terminal found" };
}

export function formatDiffReviewPrompt(comments, { repoRoot = "", branch = "" } = {}) {
  const list = Array.isArray(comments) ? comments.filter((c) => c && c.body && c.body.trim()) : [];
  if (list.length === 0) return "";

  const headerMeta = [];
  if (branch) headerMeta.push(`branch: ${branch}`);
  if (repoRoot) headerMeta.push(`repo: ${repoRoot}`);
  const metaSuffix = headerMeta.length ? ` (${headerMeta.join(" | ")})` : "";

  const lines = [
    `Please address the following ${list.length} inline diff review ${list.length === 1 ? "note" : "notes"}${metaSuffix}:`,
  ];

  const byGroup = new Map();
  for (const item of list) {
    const groupKey = `${item.file}${item.staged ? " [staged]" : ""}`;
    if (!byGroup.has(groupKey)) byGroup.set(groupKey, []);
    byGroup.get(groupKey).push(item);
  }

  for (const [groupKey, groupItems] of byGroup.entries()) {
    lines.push("", `## ${groupKey}`);
    groupItems.sort((a, b) => (a.line || 0) - (b.line || 0));
    for (const item of groupItems) {
      const loc = item.line ? `${item.file}:${item.line}` : item.file;
      const sideTag = item.kind === "-" ? " (removed line)" : item.kind === "+" ? " (added line)" : "";
      lines.push("", `### ${loc}${sideTag}`);
      if (item.hunkContext && item.hunkContext.trim()) {
        lines.push("```diff", item.hunkContext.trimEnd(), "```");
      } else if (item.lineText) {
        const prefix = item.kind === "+" || item.kind === "-" || item.kind === " " ? item.kind : "";
        lines.push("```diff", `${prefix}${item.lineText}`, "```");
      }
      lines.push(`Review note: ${item.body.trim()}`);
    }
  }

  lines.push("", "Apply the requested fixes cleanly and verify with relevant tests.");
  return lines.join("\n");
}

export function formatPrCommentsPrompt(pr, threads) {
  const unresolved = (Array.isArray(threads) ? threads : []).filter((t) => t && !t.isResolved);
  const lines = [
    `Please address the unresolved review comments on Pull Request #${pr.number}: "${pr.title}" (branch: ${pr.headRefName}).`,
  ];

  if (unresolved.length === 0) {
    lines.push("", "No unresolved inline review threads were found.");
    return lines.join("\n");
  }

  unresolved.forEach((thread, idx) => {
    const loc = thread.line ? `${thread.path}:${thread.line}` : thread.path || "General";
    lines.push("", `### ${idx + 1}. ${loc}`);
    for (const c of thread.comments || []) {
      const author = c.author || "reviewer";
      lines.push(`- **${author}**: ${String(c.body || "").trim()}`);
    }
  });

  lines.push("", "Please fix each issue cleanly and summarize what was changed.");
  return lines.join("\n");
}
