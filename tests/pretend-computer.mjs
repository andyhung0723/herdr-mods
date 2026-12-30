// A home folder with accounts in it, the programs a mod may run there, and what a view draws.
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const LIMITS_SCRIPT = join(import.meta.dirname, "..", "agent_limits.py");
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export function pretendComputer(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-mods-")));
  t.after(() => rmSync(home, { recursive: true }));
  const log = join(home, "programs.log");
  const seconds = (time) => Math.floor(time / 1000);

  const write = (name, content, at = Date.now()) => {
    const path = join(home, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    utimesSync(path, at / 1000, at / 1000);
    return path;
  };
  const program = (name, script) => {
    const account = "${CODEX_HOME:+ ${CODEX_HOME##*/}}";
    chmodSync(write(`bin/${name}`, `#!/bin/sh\necho "${name}${account}" >> "${log}"\n${script}\n`), 0o755);
  };

  const untilAllowed = `i=0; until [ -e "${home}/may-answer" ] || [ $((i += 1)) -gt 200 ]; do sleep 0.05; done`;

  return {
    home,
    write,
    program,
    /** Lets the programs that were set up with `waits` answer */
    letAnswer: () => write("may-answer", ""),
    read: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    /** The programs that were started, like "codex .codex-work" */
    started: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),

    /** What Herdr's exec does. agent_limits.py is the real one, whichever mod has a copy of it. */
    exec: (command, args) =>
      new Promise((resolve, reject) => {
        const isLimits = basename(args[0]) === basename(LIMITS_SCRIPT);
        const child = spawn(command, isLimits ? ["-B", LIMITS_SCRIPT, ...args.slice(1)] : args, {
          env: { HOME: home, PATH: `${home}/bin:/usr/bin:/bin` },
        });
        const output = { stdout: "", stderr: "" };
        for (const name of ["stdout", "stderr"]) child[name].on("data", (chunk) => (output[name] += chunk));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, ...output }));
      }),

    /** `five` and `week` are [percentage, time until the reset], which is null before the first message */
    claude(folder, { five, week, at = 0, usedAt = at, extra } = {}) {
      const limit = (value) =>
        value && { utilization: value[0], resets_at: value[1] && new Date(Date.now() + value[1]).toISOString() };
      mkdirSync(join(home, folder, "projects"), { recursive: true });
      write(`${folder}/history.jsonl`, "", Date.now() + usedAt);
      utimesSync(join(home, folder, "projects"), 0, 0);
      write(`${folder}/.claude.json`, {
        oauthAccount: { accountUuid: "a", organizationName: "Acme", seatTier: "team" },
        cachedUsageUtilization: {
          accountUuid: "a",
          fetchedAtMs: Date.now() + at,
          utilization: { five_hour: limit(five), seven_day: limit(week), extra_usage: extra },
        },
      });
    },

    statusline({ folder = ".claude", session = "a", five, week, apiTime = 1000, ...more }) {
      const limit = (value) => value && { used_percentage: value[0], resets_at: seconds(Date.now() + value[1]) };
      write(".cache/herdr/claude-statusline.json", {
        session_id: session,
        transcript_path: `${home}/${folder}/projects/x/${session}.jsonl`,
        cwd: `${home}/${session}`,
        cost: { total_api_duration_ms: apiTime },
        rate_limits: { five_hour: limit(five), seven_day: limit(week) },
        ...more,
      });
    },

    codex(folder, { week, five, at = 0, plan = "plus", model, effort } = {}) {
      const limit = (minutes, value) =>
        value ? { window_minutes: minutes, used_percent: value[0], resets_at: seconds(Date.now() + value[1]) } : null;
      mkdirSync(join(home, folder, "sessions"), { recursive: true });
      if (model) write(`${folder}/config.toml`, `model = "${model}"\nmodel_reasoning_effort = "${effort}"\n`);
      if (!week) return;
      const windows = [limit(300, five), limit(10080, week)].filter(Boolean);
      const limits = { limit_id: "codex", primary: windows[0], secondary: windows[1] ?? null, plan_type: plan };
      const time = Date.now() + at;
      write(
        `${folder}/sessions/2026/12/30/rollout-${time}.jsonl`,
        `${JSON.stringify({ timestamp: new Date(time).toISOString(), payload: { type: "token_count", rate_limits: limits } })}\n`,
        time,
      );
    },

    /** Codex answers with these numbers. `answers` is { folder: percentage } */
    codexAnswers(answers, { resets = 0, waits = false } = {}) {
      const result = (used) => ({
        rateLimits: {
          limitId: "codex",
          planType: "plus",
          primary: { usedPercent: used, windowDurationMins: 10080, resetsAt: seconds(Date.now() + 4 * DAY) },
        },
        rateLimitResetCredits: { availableCount: resets },
      });
      for (const [folder, used] of Object.entries(answers)) {
        write(
          `${folder}/answer.json`,
          `${JSON.stringify({ id: 1, result: {} })}\n${JSON.stringify({ id: 2, result: result(used) })}\n`,
        );
      }
      program("codex", `${waits ? untilAllowed : ""}\ncat "$CODEX_HOME/answer.json"\nsleep 5`);
    },

    /** Antigravity is installed, and answers with this 5-hour percentage */
    antigravity({ five = 12, model = "Gemini 3.8 Flash (Medium)", waits = false } = {}) {
      const bucket = (window, used, resetsIn) => ({
        window,
        remaining_fraction: 1 - used / 100,
        reset_time: new Date(Date.now() + resetsIn).toISOString(),
      });
      const groups = [
        {
          name: "Gemini Models",
          buckets: [bucket("5h", five, 3 * HOUR + 5.5 * MINUTE), bucket("weekly", 8, 5 * DAY + 2.5 * HOUR)],
        },
        { name: "Claude and GPT Models", buckets: [bucket("5h", 0, HOUR), bucket("weekly", 3, DAY)] },
      ];
      write(".gemini/antigravity-cli/settings.json", { model });
      write("agy.json", { command: { data: { groups } } });
      program("agy", `${waits ? untilAllowed : ""}\ncat "${home}/agy.json"`);
    },
  };
}

export async function until(happened, describe) {
  const giveUpAt = performance.now() + 10_000;
  while (!happened()) {
    if (performance.now() > giveUpAt) throw new Error(`Still waiting. Now: ${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Stands in for every element of gpui-kit and remembers what a person would see and do. */
export function element(source = "") {
  const seen = { id: null, tooltip: "", source, children: [], click: null, calls: {} };
  const proxy = new Proxy(seen, {
    get(target, name) {
      if (name === "seen") return seen;
      if (name === "child") return (child) => (target.children.push(child), proxy);
      if (name === "children") return (children) => (target.children.push(...children), proxy);
      if (name === "when") return (condition, then) => (condition ? then(proxy) : proxy);
      return (...args) => {
        if (name === "id") target.id = args[0];
        else if (name === "tooltip") target.tooltip = args[0];
        else if (name === "on_click") target.click = args[0];
        target.calls[name] = args;
        return proxy;
      };
    },
  });
  return proxy;
}

/** Every element of a drawing, the outer ones first */
export function elements(drawing) {
  if (!drawing?.seen) return [];
  return [drawing.seen, ...drawing.seen.children.flatMap(elements)];
}

export function byId(drawing, id) {
  return elements(drawing).find((seen) => (id instanceof RegExp ? id.test(seen.id) : seen.id === id));
}

/** The words in a drawing in reading order, like "Codex Plus Just now Week Limit: 34% used" */
export function words(drawing) {
  const texts = (node) => (typeof node === "object" ? (node?.seen ?? node)?.children.flatMap(texts) : String(node));
  return texts(drawing).filter(Boolean).join(" ");
}
