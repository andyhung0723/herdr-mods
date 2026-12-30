// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, HoverCard } from "gpui-base";
import { spaces, machines, panes, terminals, focused, run, openOverlay, closeOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, props, appHome, keys } from "herdr";

function teamWorker(terminal) {
  const { owner, provider, model, role } = terminal.labels ?? {};
  if (owner !== "control-plane" || !model || !role) return null;
  const logo = { claude: "claude", codex: "codex", agy: "antigravity" }[provider];
  if (typeof logo !== "string") return null;
  const title = word => word.replace(/(^|-)[a-z]/g, c => c.toUpperCase());
  const name = title(model) + " · " + title(role);
  const tip = [name, terminal.report?.msg, terminal.name, terminal.address].filter(Boolean).join(" / ");
  return { name, tip, icon: "custom-icons/" + logo + ".svg" };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Herdr 0.1.21's own row at the top of the sidebar.
const hasTopRow = (node) =>
  (node?.content?.mod === "sheet-side" && node.content.props?.part === "top") ||
  (node?.children ?? []).some((child) => hasTopRow(child));

// In a window on macOS, that row has no search field: the list of spaces starts with it.
const needsSearch = () => window()?.platform === "macos" && !window().fullscreen && !narrow() && hasTopRow(layout());

const MODIFIERS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", super: "⌘", win: "⌘", secondary: "⌘", fn: "Fn" };

// "cmd-shift-p" as macOS writes it: ⇧⌘P
function macShortcut(strokes) {
  return (strokes.match(/\S+/g) ?? []).map((stroke) => {
    const [, names = "", key] = stroke.match(/^(.*-)?(.+)$/);
    const held = names.toLowerCase().split("-").map((name) => MODIFIERS[name]);
    if (/^[A-Z]$/.test(key)) held.push("⇧");
    const label = key === "escape" ? "Esc" : key[0].toUpperCase() + key.slice(1);
    return [...new Set(Object.values(MODIFIERS))].filter((sign) => held.includes(sign)).join("") + label;
  }).join(", ");
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

const BUILTIN_ICONS = [
  { label: "預設", path: "mods/enhanced-spaces/space.svg" },
  { label: "Folder", path: "mods/workspace-chrome/folder.svg" },
  { label: "Layers", path: "mods/workspace-chrome/layers.svg" },
  { label: "Server", path: "mods/workspace-chrome/server.svg" },
  { label: "Branch", path: "mods/workspace-chrome/branch.svg" },
  { label: "Git", path: "icons/git.svg" },
  { label: "Claude", path: "icons/claude.svg" },
  { label: "Codex", path: "icons/codex.svg" },
  { label: "AGY", path: "icons/antigravity.svg" },
  { label: "Docker", path: "icons/docker.svg" },
  { label: "Next", path: "icons/next.svg" },
  { label: "Node", path: "icons/node.svg" },
  { label: "Python", path: "icons/python.svg" },
  { label: "TS", path: "icons/tsc.svg" },
  { label: "Go", path: "icons/go.svg" },
  { label: "Cargo", path: "icons/cargo.svg" },
  { label: "Bun", path: "icons/bun.svg" },
  { label: "Vite", path: "icons/vite.svg" },
  { label: "GCloud", path: "icons/gcloud.svg" },
  { label: "K8s", path: "icons/kubectl.svg" },
  { label: "Supabase", path: "icons/supabase.svg" },
  { label: "Vercel", path: "icons/vercel.svg" },
  { label: "Nvim", path: "icons/nvim.svg" },
  { label: "Agent", path: "icons/agent.svg" },
];

const QUICK_EMOJIS = ["🚀", "💼", "🧪", "📁", "⚡", "🛠️", "🎨", "📦", "🤖", "🔥", "🌐", "📝", "🔒", "🎯"];

export function resolveSpaceIconEntry(iconsMap, spaceId) {
  const entry = iconsMap?.[spaceId];
  if (!entry || typeof entry !== "object" || !entry.value) {
    return { kind: "svg", value: "mods/enhanced-spaces/space.svg" };
  }
  return entry;
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

// Claude Code keeps reporting `working` after its turn ends while background shells live;
// only the report's message tells the two apart.
const ONLY_SHELLS_LEFT = /^\d+ shells? still running$/;
const withBackground = (item, report) =>
  item.status === "working" && ONLY_SHELLS_LEFT.test(report?.msg ?? "") ? { ...item, status: "in_background" } : item;

const STATUS_LABEL = { error: "失敗", working: "執行中", in_background: "背景中", blocked: "待確認", done: "完成", idle: "閒置" };
const STATUS_ICON = { working: "spinner", in_background: "terminal", done: "check" };

function statusBadge(t, status, compact = false) {
  const label = STATUS_LABEL[status];
  if (!label) return div();
  const color = status === "error" ? t.blocked : t[status] ?? t.dim;
  const symbol = status === "blocked" || status === "error"
    ? div().w(12).flex().justify_center().font_bold().child("!")
    : svg(`mods/workspace-chrome/${STATUS_ICON[status] ?? "clock"}.svg`)
        .size(12).flex_none().text_color(color).when(status === "working", el => el.spin(900));
  return h_flex().flex_none().h(18).gap(4).items_center().justify_center()
    .text_size(11).font_medium().text_color(color)
    .when(!compact, el => el.w(60))
    .when(status === "blocked" && !compact, el => el.rounded(5).bg(color + "26"))
    .child(symbol)
    .when(!compact, el => el.child(label));
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

// Only draw a Core snapshot when every leaf still matches exactly one live Pane.
export function paneRects(root, members, width, height) {
  const live = new Map(members.map(p => [p.pane, p]));
  const rects = [];
  function visit(node, x, y, w, h) {
    if (!node || w < 18 || h < 16) return false;
    if (node.type === "block") {
      const pane = live.get(node.id);
      if (!pane) return false;
      live.delete(node.id);
      rects.push({ pane, x, y, w, h });
      return true;
    }
    if (node.type !== "row" && node.type !== "column") return false;
    const children = node.children;
    if (!Array.isArray(children) || !children.length) return false;
    if (!children.every(c => Number.isFinite(c?.weight) && c.weight > 0)) return false;
    const total = children.reduce((sum, c) => sum + c.weight, 0);
    if (!Number.isFinite(total)) return false;
    const row = node.type === "row";
    let weight = 0, start = 0;
    for (const child of children) {
      weight += child.weight;
      const end = Math.round((row ? w : h) * (weight / total));
      const ok = row ? visit(child, x + start, y, end - start, h)
        : visit(child, x, y + start, w, end - start);
      if (!ok) return false;
      start = end;
    }
    return true;
  }
  return visit(root, 0, 0, width, height) && !live.size ? rects : null;
}

export default class Spaces extends View {
  init(_props, cx) {
    const p = typeof props === "function" ? props() : {};
    if (p?.iconPicker) {
      this.customIcons = [];
      this.colorMode = resolveSpaceIconEntry(shared("space.icons"), p.spaceId).kind === "image";
      this.importing = false;
      this.importError = null;
      this.loadCustomIcons(cx);
      return;
    }
    this.mapTicket = 0;
    this.expansion = new Map(JSON.parse(localStorage.getItem("workspace.expansion") ?? "[]"));
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top.stdout.trim()}/.git` };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  openIconPicker(w) {
    openOverlay({
      mod: "enhanced-spaces",
      kind: "popup",
      width: 316,
      height: 410,
      props: { iconPicker: true, spaceId: w.id, spaceName: w.name },
    });
  }

  loadCustomIcons(cx) {
    const homeDir = typeof appHome === "function" ? appHome() : "";
    if (!homeDir) return;
    const customDir = `${homeDir}/icons/spaces`;
    cx.spawn(async (scx) => {
      try {
        const res = await exec("sh", [
          "-c",
          'mkdir -p "$1" && ls -1 "$1" 2>/dev/null | grep -iE "\\.(svg|png|jpe?g|webp)$" | sort',
          "sh",
          customDir,
        ]);
        if (res.code === 0) {
          this.customIcons = res.stdout
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((name) => ({ label: name.replace(/\.[^.]+$/, ""), path: `icons/spaces/${name}` }));
          scx.notify();
        }
      } catch {}
    });
  }

  setSpaceIcon(spaceId, entry) {
    const current = { ...(shared("space.icons") ?? {}) };
    if (!entry) delete current[spaceId];
    else current[spaceId] = entry;
    setShared("space.icons", current);
  }

  setSpaceColor(spaceId, color) {
    const current = { ...(shared("space.colors") ?? {}) };
    current[spaceId] = color;
    setShared("space.colors", current);
  }

  importCustomIcon(spaceId, cx) {
    if (this.importing) return;
    const homeDir = typeof appHome === "function" ? appHome() : "";
    if (!homeDir) return;
    this.importing = true;
    this.importError = null;
    cx.notify();

    cx.spawn(async (scx) => {
      try {
        const pick = await exec("osascript", [
          "-e",
          'POSIX path of (choose file of type {"public.svg-image", "public.png", "public.jpeg"} with prompt "選擇 Space 圖示 (SVG / PNG)")',
        ]);
        const srcPath = pick.stdout?.trim();
        if (pick.code === 0 && srcPath) {
          const rawName = srcPath.split("/").pop() || "custom.svg";
          const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_");
          const destDir = `${homeDir}/icons/spaces`;
          const destPath = `${destDir}/${safeName}`;
          const cp = await exec("sh", ["-c", 'mkdir -p "$1" && cp "$2" "$3"', "sh", destDir, srcPath, destPath]);
          if (cp.code === 0) {
            const relPath = `icons/spaces/${safeName}`;
            const isNonSvg = !safeName.toLowerCase().endsWith(".svg");
            const kind = isNonSvg || this.colorMode ? "image" : "svg";
            this.setSpaceIcon(spaceId, { kind, value: relPath });
            this.loadCustomIcons(scx);
          } else {
            this.importError = "複製檔案失敗";
          }
        }
      } catch {
        this.importError = "匯入失敗";
      } finally {
        this.importing = false;
        scx.notify();
      }
    });
  }

  renderAvatar(entry, fill) {
    if (entry.kind === "emoji") {
      return h_flex()
        .size(18)
        .flex_none()
        .rounded(5)
        .bg(fill)
        .items_center()
        .justify_center()
        .child(div().text_size(11.5).child(entry.value));
    }
    if (entry.kind === "image") {
      return h_flex()
        .size(18)
        .flex_none()
        .rounded(5)
        .items_center()
        .justify_center()
        .child(image(entry.value).w(18).h(18).flex_none().rounded(4));
    }
    return h_flex()
      .size(18)
      .flex_none()
      .rounded(5)
      .bg(fill)
      .items_center()
      .justify_center()
      .child(svg(entry.value).size(11).text_color("#ffffff"));
  }

  renderIconPicker(t, p, cx) {
    const spaceId = p.spaceId;
    const spaceName = p.spaceName || "Space";
    const iconsMap = shared("space.icons") ?? {};
    const colorsMap = shared("space.colors") ?? {};
    const current = resolveSpaceIconEntry(iconsMap, spaceId);
    const currentColor = colorsMap[spaceId] ?? "ansi6";
    const fill = currentColor.startsWith("#") ? currentColor : (MARK[currentColor] ?? t[currentColor]);
    const overlayId = p.overlay;

    const sectionTitle = (title) =>
      div().text_size(10.5).font_medium().text_color(t.dim).child(title);

    const iconChip = (item, isCustom = false) => {
      const isSvgFile = /\.svg$/i.test(item.path);
      const active = current.value === item.path && (current.kind === "svg" || current.kind === "image");
      const kind = !isSvgFile || (isCustom && this.colorMode) ? "image" : "svg";
      return h_flex()
        .id(`pick-icon-${item.path}`)
        .size(30)
        .flex_none()
        .rounded(7)
        .items_center()
        .justify_center()
        .cursor_pointer()
        .bg(active ? t.selected : (t.surface ?? "#ffffff12"))
        .border(1)
        .border_color(active ? (t.accent ?? t.border) : t.border)
        .hover((s) => s.bg(t.hover))
        .tooltip(item.label)
        .on_click((_e, clickCx) => {
          this.setSpaceIcon(spaceId, { kind, value: item.path });
          clickCx.notify();
        })
        .child(
          kind === "image"
            ? image(item.path).w(18).h(18).flex_none().rounded(3)
            : svg(item.path).size(14).flex_none().text_color(active ? t.foreground : t.muted)
        );
    };

    return v_flex()
      .size_full()
      .p(12)
      .gap(10)
      .bg(t.popover ?? t.chrome)
      .text_color(t.foreground)
      // Header
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .items_center()
              .gap(8)
              .min_w(0)
              .flex_1()
              .child(this.renderAvatar(current, fill))
              .child(div().truncate().text_size(12.5).font_semibold().child(spaceName))
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                div()
                  .id("icon-reset")
                  .px(7)
                  .py(3)
                  .rounded(5)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .bg(t.surface ?? "#ffffff12")
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, clickCx) => {
                    this.setSpaceIcon(spaceId, null);
                    clickCx.notify();
                  })
                  .child("還原預設")
              )
              .when(Boolean(overlayId), (el) =>
                el.child(
                  div()
                    .id("icon-picker-close")
                    .size(22)
                    .rounded(5)
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_color(t.dim)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click(() => closeOverlay(overlayId))
                    .child("✕")
                )
              )
          )
      )
      // Color Swatches
      .child(
        v_flex()
          .flex_none()
          .gap(5)
          .child(sectionTitle("方塊顏色"))
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .children(
                Object.entries(MARK).map(([key, hex]) => {
                  const selected = currentColor === key;
                  return div()
                    .id(`pick-color-${key}`)
                    .size(20)
                    .rounded(6)
                    .bg(hex)
                    .cursor_pointer()
                    .border(selected ? 2 : 1)
                    .border_color(selected ? t.foreground : "#00000033")
                    .on_click((_e, clickCx) => {
                      this.setSpaceColor(spaceId, key);
                      clickCx.notify();
                    });
                })
              )
          )
      )
      // Pinned Custom SVG/PNG import bar
      .child(
        v_flex()
          .flex_none()
          .gap(6)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(sectionTitle("自訂 SVG / PNG (icons/spaces)"))
              .child(
                div()
                  .id("toggle-color-mode")
                  .px(6)
                  .py(2)
                  .rounded(4)
                  .text_size(10)
                  .cursor_pointer()
                  .bg(this.colorMode ? (t.selected ?? t.hover) : (t.surface ?? "#ffffff12"))
                  .text_color(this.colorMode ? t.foreground : t.dim)
                  .border(1)
                  .border_color(this.colorMode ? (t.accent ?? t.border) : t.border)
                  .tooltip("切換自訂圖示為「單色染白」或「保留原色」")
                  .on_click((_e, clickCx) => {
                    this.colorMode = !this.colorMode;
                    if (current.value.startsWith("icons/spaces/") && /\.svg$/i.test(current.value)) {
                      this.setSpaceIcon(spaceId, {
                        kind: this.colorMode ? "image" : "svg",
                        value: current.value,
                      });
                    }
                    clickCx.notify();
                  })
                  .child(this.colorMode ? "保留原色" : "單色染白")
              )
          )
          .child(
            h_flex()
              .gap(6)
              .flex_wrap()
              .child(
                h_flex()
                  .id("import-custom-svg")
                  .flex_none()
                  .h(30)
                  .px(10)
                  .gap(5)
                  .rounded(7)
                  .items_center()
                  .cursor_pointer()
                  .bg(t.surface ?? "#ffffff12")
                  .border(1)
                  .border_color(t.border)
                  .text_size(11.5)
                  .text_color(t.foreground)
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, clickCx) => this.importCustomIcon(spaceId, clickCx))
                  .child(div().whitespace_nowrap().child(this.importing ? "匯入中…" : "+ 從 Finder 匯入"))
              )
              .children(this.customIcons.map((item) => iconChip(item, true)))
          )
          .when(Boolean(this.importError), (el) =>
            el.child(div().text_size(10.5).text_color(t.blocked ?? "#f38ba8").child(this.importError))
          )
      )
      // Scrollable body
      .child(
        v_flex()
          .id("icon-picker-scroll")
          .flex_1()
          .min_h(0)
          .gap(10)
          .overflow_y_scrollbar()
          // Emoji quick grid
          .child(
            v_flex()
              .flex_none()
              .gap(5)
              .child(sectionTitle("Emoji"))
              .child(
                h_flex()
                  .gap(5)
                  .flex_wrap()
                  .children(
                    QUICK_EMOJIS.map((emoji) => {
                      const active = current.kind === "emoji" && current.value === emoji;
                      return h_flex()
                        .id(`pick-emoji-${emoji}`)
                        .size(28)
                        .rounded(7)
                        .items_center()
                        .justify_center()
                        .cursor_pointer()
                        .text_size(14)
                        .bg(active ? t.selected : (t.surface ?? "#ffffff12"))
                        .border(1)
                        .border_color(active ? (t.accent ?? t.border) : t.border)
                        .hover((s) => s.bg(t.hover))
                        .on_click((_e, clickCx) => {
                          this.setSpaceIcon(spaceId, { kind: "emoji", value: emoji });
                          clickCx.notify();
                        })
                        .child(emoji);
                    })
                  )
              )
          )
          // Built-in icons grid
          .child(
            v_flex()
              .flex_none()
              .gap(5)
              .child(sectionTitle("內建圖示"))
              .child(
                h_flex()
                  .gap(5)
                  .flex_wrap()
                  .children(BUILTIN_ICONS.map((item) => iconChip(item, false)))
              )
          )
      );
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(ps = panes()) {
    const sp = spaces();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  setExpanded(key, expanded) {
    if (this.expansion.get(key) === expanded) return;
    this.expansion.set(key, expanded);
    this.expansionDirty = true;
  }

  saveExpansion(sp) {
    if (!this.expansionDirty) return;
    const live = new Set();
    for (const space of sp) {
      live.add(`space:${space.id}`);
      for (const tab of space.tabs) live.add(`tab:${tab.id}`);
    }
    // Remote IDs include a machine prefix and can disappear while disconnected.
    for (const key of this.expansion.keys()) {
      if (!key.includes("/") && !live.has(key)) this.expansion.delete(key);
    }
    localStorage.setItem("workspace.expansion", JSON.stringify([...this.expansion]));
    this.expansionDirty = false;
  }

  workspaceIndex(ps) {
    const all = terminals().map(term => withBackground(term, term.report));
    const reports = new Map(all.map(term => [term.address, term.report]));
    const byTab = new Map();
    for (const p of ps) {
      if (!byTab.has(p.tab)) byTab.set(p.tab, []);
      byTab.get(p.tab).push(withBackground(p, reports.get(p.terminal)));
    }
    const focus = focused();
    const path = JSON.stringify([focus?.space, focus?.tab, focus?.pane]);
    if (this.focusPath !== path && focus?.space) {
      this.clearPreview();
      this.focusPath = path;
      this.setExpanded(`space:${focus.space}`, true);
      if (focus.tab) this.setExpanded(`tab:${focus.tab}`, true);
      const machine = spaces().find(s => s.id === focus.space)?.machine ?? null;
      this.folded.delete(machine);
    }
    const attached = new Set(ps.map(p => p.terminal).filter(Boolean));
    const children = new Map();
    for (const term of all) {
      if (!term.parent || term.state !== "live" || attached.has(term.address)) continue;
      if (!children.has(term.parent)) children.set(term.parent, []);
      children.get(term.parent).push(term);
    }
    return { byTab, focus, children };
  }

  disclosure(id, open, toggle, t) {
    return div().id(id).size(18).flex_none().flex().items_center().justify_center()
      .rounded(4).cursor_pointer().hover(s => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        toggle();
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).text_color(t.dim));
  }

  requestMap(tab, machine, on, cx) {
    if (!on) {
      if (this.mapHover === tab) this.mapHover = null;
      return;
    }
    this.mapHover = tab;
    const ticket = ++this.mapTicket;
    cx.timer.after(180, cx => {
      if (ticket !== this.mapTicket || this.mapHover !== tab) return;
      this.mapSnapshot = { tab, pending: true };
      cx.notify();
      cx.spawn(async cx => {
        let root = null;
        try {
          const args = [`${appHome()}/mods/enhanced-spaces/pane_map.py`, tab];
          if (machine) args.push(machine);
          const result = await exec("python3", args, { timeout: 3200 });
          if (result.code === 0) root = JSON.parse(result.stdout);
        } catch {
          // A disconnected machine or an older Core still has a usable pane list.
        }
        if (ticket !== this.mapTicket) return;
        this.mapSnapshot = { tab, root };
        cx.notify();
      });
    });
  }

  mapTile(t, rect, selected, visible) {
    const { pane: p, x, y, w, h } = rect;
    const title = p.program?.name || p.mod || p.title || "Terminal";
    const detail = p.name || p.title || title;
    const active = p.pane === selected;
    return v_flex().id(`map-pane-${p.pane}`).absolute().left(x + 2).top(y + 2)
      .w(w - 4).h(h - 4).rounded(5).overflow_hidden().items_center().justify_center()
      .border(1).border_color(active ? t.accent : t.border).bg(active ? t.selected : t.surface)
      .gap(4).cursor_pointer().hover(s => s.bg(t.hover).border_color(t.accent))
      .tooltip([title, detail, p.pane, STATUS_LABEL[p.status]].filter(Boolean).join(" · "))
      .on_hover((on, cx) => this.previewPane(p, on && visible && !active, cx))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.focusPane(p);
      })
      .when(h >= 61 && w >= 40 && Boolean(p.program?.icon), el => el.child(p.program.tint
        ? svg(p.program.icon).size(16).text_color(t.foreground)
        : image(p.program.icon).w(16).h(16)))
      .when(w >= 54 && h >= 26, el => el.child(h_flex().items_center().gap(5).max_w(w - 12)
        .when(Boolean(p.status), row => row.child(statusBadge(t, p.status, true)))
        .child(div().min_w(0).truncate().text_size(12).text_color(active ? t.accent : t.foreground).child(title))))
      .when(w >= 54 && h >= 46 && detail !== title, el => el.child(div().max_w(w - 12).truncate().text_size(10).text_color(t.muted).child(detail)))
      .when(w < 54 || h < 26, el => el.child(div().size(6).rounded_full().bg(t[p.status] ?? (p.status ? t.dim : t.accent))));
  }

  mapCard(t, trigger, w, tab, label, members, focus) {
    const snapshot = this.mapSnapshot;
    const pending = snapshot?.tab !== tab.id || snapshot.pending;
    const rects = !pending && paneRects(snapshot.root, members, 336, 180);
    const visible = w.active && tab.active && !tab.zoomed;
    const body = v_flex().w(360).p(12).gap(8).rounded(10).border(1).border_color(t.border)
      .bg(t.popover).shadow_lg().text_color(t.foreground).text_size(12)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().font_medium().child(`${w.name} / ${label}`))
        .child(div().text_color(t.dim).child(`${members.length} panes`)))
      .child(div().relative().w(336).h(180)
        .when(Boolean(rects), el => el.children(rects.map(rect => this.mapTile(t, rect, focus?.pane, visible))))
        .when(!rects, el => el.flex().items_center().justify_center().text_color(t.dim)
          .child(pending ? "讀取分割配置…" : "無法確認位置，請展開分頁選擇 Pane")));
    return HoverCard.new(`pane-map-${tab.id}`).open_delay(350).close_delay(320)
      .anchor("top_left")
      .trigger(trigger.on_hover((on, cx) => this.requestMap(tab.id, w.machine, on, cx)))
      .content(body);
  }

  previewPane(p, on, cx) {
    if (!on) {
      if (this.preview === p.pane) this.clearPreview();
      return;
    }
    this.preview = p.pane;
    cx.timer.after(120, () => {
      if (this.preview === p.pane && focused()?.tab === p.tab) setShared("workspace.previewPane", p.pane);
    });
  }

  focusPane(p) {
    this.clearPreview();
    if (panes().some(live => live.pane === p.pane && live.tab === p.tab)) {
      run("pane.focus", { pane: p.pane });
    }
  }

  // Core sums a Tab up as working when any of its agents says so, background shells included.
  tabStatus(tab, members, { children }) {
    if (tab.status !== "working") return tab.status;
    const statuses = (item, address) => [item.status,
      ...(children.get(address) ?? []).flatMap(child => statuses(child, child.address))];
    const all = members.flatMap(p => statuses(p, p.terminal));
    return !all.includes("working") && all.includes("in_background") ? "in_background" : "working";
  }

  workspaceRows(r, t, index) {
    const { w } = r;
    const spaceKey = `space:${w.id}`;
    if (w.active && !this.expansion.has(spaceKey)) this.setExpanded(spaceKey, true);
    const expanded = this.expansion.get(spaceKey) ?? false;
    const rows = [this.row(r, t, this.disclosure(`expand-space-${w.id}`, expanded,
      () => this.setExpanded(spaceKey, !expanded), t))];
    if (!expanded) return rows;
    for (const tab of w.tabs) {
      const members = index.byTab.get(tab.id) ?? [];
      const selected = w.active && tab.active;
      const first = members[0];
      const title = tab.named ? tab.name : first?.name || first?.title || first?.program?.name || tab.name;
      const label = title === String(tab.index) ? "Tab" : title;
      const path = `${w.name} / ${tab.index}  ${label}`;
      if (members.length === 1) {
        rows.push(this.paneRow(t, first, selected, index.focus, path, label));
        this.appendChildren(rows, t, index, first.terminal, 48);
        continue;
      }

      const tabKey = `tab:${tab.id}`;
      const split = members.length > 1;
      if (split && !this.expansion.has(tabKey)) this.setExpanded(tabKey, true);
      const open = split && this.expansion.get(tabKey);
      const trigger = h_flex().id(`workspace-tab-${tab.id}`).h(28).flex_none().pl(22).pr(8)
        .gap(5).items_center().rounded(6).cursor_pointer().text_size(12).font_medium()
        .text_color(selected ? t.accent : t.muted).hover(s => s.bg(t.hover))
        .when(!split, el => el.tooltip(path))
        .on_click(() => {
          if (split) this.setExpanded(tabKey, true);
          run("tab.select", { id: tab.id });
        })
        .when(split, el => el.child(this.disclosure(`expand-tab-${tab.id}`, open, () => this.setExpanded(tabKey, !open), t)))
        .child(svg("mods/workspace-chrome/layers.svg").size(13).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(label))
        .when(tab.zoomed, el => el.child(div().text_size(10).child("Zoom")))
        .when(split, el => el.child(div().text_color(t.dim).text_size(11).child(String(members.length))))
        .when(!open && Boolean(tab.status), el => el.child(statusBadge(t, this.tabStatus(tab, members, index))));
      rows.push(split ? this.mapCard(t, trigger, w, tab, `${tab.index}  ${label}`, members, index.focus) : trigger);
      if (open) {
        for (const p of members) {
          rows.push(this.paneRow(t, p, selected && !tab.zoomed, index.focus, path));
          this.appendChildren(rows, t, index, p.terminal, 66);
        }
      }
    }
    return rows;
  }

  appendChildren(rows, t, index, parent, indent) {
    for (const child of index.children.get(parent) ?? []) {
      const worker = teamWorker(child);
      const name = worker?.name || child.name || child.template || child.program?.name || child.address;
      const status = child.status;
      rows.push(h_flex().id(`workspace-child-${child.address}`).h(26).flex_none()
        .pl(indent).pr(8).gap(5).items_center().rounded(6).cursor_pointer()
        .text_size(12).text_color(t.muted).hover(s => s.bg(t.hover))
        .when(index.focus?.shown === child.address, el => el.bg(t.selected).text_color(t.foreground))
        .tooltip(worker?.tip ?? `${name} / ${child.address}`)
        .on_click(() => { this.clearPreview(); run("terminal.peek", { terminal: child.address }); })
        .child(div().child("↳"))
        .when(Boolean(worker), el => el.child(image(worker.icon).w(14).h(14).flex_none()))
        .child(div().flex_1().min_w(0).truncate().child(name))
        .when(Boolean(STATUS_LABEL[status]), el => el.child(statusBadge(t, status, !worker))));
      this.appendChildren(rows, t, index, child.address, indent + 14);
    }
  }

  paneRow(t, p, visible, focus, path, tabTitle = null) {
    const program = p.program;
    const name = program?.name || p.mod || "Terminal";
    const title = tabTitle || p.name || p.title || name;
    const selected = p.pane === focus?.pane;
    const tip = [path, p.name || name, p.pane, STATUS_LABEL[p.status]].filter(Boolean).join(" / ");
    return h_flex().id(`workspace-pane-${p.pane}`).relative().h(31).flex_none()
      .pl(tabTitle ? 30 : 48).pr(8).items_center().gap(7).rounded(6).text_size(13).cursor_pointer()
      .when(selected, el => el.bg(t.selected).text_color(t.foreground).font_medium()
        .child(div().absolute().left(3).top(6).h(19).w(3).rounded(2).bg(t.accent)))
      .when(!selected, el => el.text_color(t.foreground).hover(s => s.bg(t.hover)))
      .tooltip(tip)
      .on_hover((on, cx) => this.previewPane(p, on && visible && !selected, cx))
      .on_click(() => this.focusPane(p))
      .child(program?.icon && !program.tint
        ? image(program.icon).w(16).h(16).flex_none()
        : svg(program?.icon || "mods/workspace-chrome/terminal.svg").size(16).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(title))
      .when(Boolean(p.status), el => el.child(statusBadge(t, p.status)));
  }

  close() {
    this.clearPreview();
  }

  clearPreview() {
    const previous = this.preview;
    this.preview = null;
    if (previous && shared("workspace.previewPane") === previous) setShared("workspace.previewPane", null);
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const ps = panes();
    const rows = this.ordered(ps);
    const index = props()?.workspaceTree && !collapsed ? this.workspaceIndex(ps) : null;
    if (!index || (this.preview && !ps.some(p => p.pane === this.preview))) this.clearPreview();
    const draw = (r) => index ? this.workspaceRows(r, t, index) : [collapsed ? this.compact(r, t) : this.row(r, t)];
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => div().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(8).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.flatMap(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const folded = this.folded.has(m);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none()
        .when(collapsed, el => el.w(36).px(0).justify_center().rounded(6).tooltip(m ?? "This computer"))
        .when(!collapsed, el => el.px(8).gap(7))
        .items_center().text_size(11).text_color(t.dim)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none())
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none()
        .when(collapsed, el => el.w(36).px(0).justify_center().tooltip("New space"))
        .when(!collapsed, el => el.px(8).gap(7))
        .items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .child(svg("mods/workspace-chrome/plus.svg").size(12)).when(!collapsed, el => el.child("New space there"));
      if (!collapsed && rebuilt) return [head];
      return [head, ...(folded ? [] : mine.length ? mine.flatMap(draw) : [loading(m) ? loadingRow(m) : empty])];
    });
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree }, t, toggle = null) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const iconsMap = shared("space.icons") ?? {};
    const iconEntry = resolveSpaceIconEntry(iconsMap, w.id);
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on && !toggle, (el) => el.bg(t.selected).border(1).border_color(t.border))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(toggle ? 5 : 9)
          .items_center()
          .when(Boolean(toggle), el => el.child(toggle))
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).text_color(t.dim)))
          .when(!tree, el => el.child(
            div()
              .id(`space-icon-${w.id}`)
              .cursor_pointer()
              .tooltip("點擊自訂圖示與顏色")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.openIconPicker(w);
              })
              .child(this.renderAvatar(iconEntry, fill))
          ))
          .child(div().min_w(0).max_w(150).truncate().text_color(on ? t.accent : t.foreground).font_semibold().child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(Boolean(toggle) && w.status === "blocked" && !this.expansion.get(`space:${w.id}`), el => el.child(statusBadge(t, w.status))),
      );
  }

  compact({ w, g, tree }, t) {
    const colors = shared("space.colors") ?? {};
    const iconsMap = shared("space.icons") ?? {};
    const iconEntry = resolveSpaceIconEntry(iconsMap, w.id);
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const hasAlert = w.status === "blocked" || w.status === "done";
    const tip = g?.branch && g.branch !== "main" && g.branch !== "master"
      ? `${w.name} · ${g.branch}`
      : w.name;

    return h_flex()
      .relative()
      .id(`space-${w.id}`)
      .w(34)
      .h(32)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(8)
      .cursor_pointer()
      .tooltip(tip)
      .when(w.active, (el) => el.bg(t.selected).border(1).border_color(t.accent ?? t.border))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .child(
        tree
          ? svg("mods/workspace-chrome/branch.svg").size(14).text_color(w.active ? t.foreground : t.muted)
          : this.renderAvatar(iconEntry, fill)
      )
      .when(hasAlert, (el) =>
        el.child(
          div()
            .absolute()
            .top(3)
            .right(3)
            .size(7)
            .rounded_full()
            .bg(tone(t, w.status))
        )
      );
  }

  search(t) {
    const width = find(layout(), "sidebar")?.size?.px ?? Infinity;
    const shortcut = keys().find((k) => k.section === "global" && k.action === "app.palette")?.keys;
    return h_flex().id("spaces-search").h(28).flex_1().min_w(0).items_center().px(9).gap(8).rounded(7)
      .bg(t.hover).text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .on_click(() => run("app.palette"))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run"))
      .when(Boolean(shortcut) && width >= 210, el => el.child(div().flex_none().text_size(11).child(macShortcut(shortcut))));
  }

  render(cx) {
    const t = theme();
    const p = typeof props === "function" ? props() : {};
    if (p?.iconPicker) return this.renderIconPicker(t, p, cx);
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const rows = this.grouped(t, collapsed);
    this.saveExpansion(sp);
    return v_flex().size_full().min_h(0).text_size(13)
      .when(needsSearch(), el => el.child(
        h_flex().flex_none().px(8).pt(p?.workspaceTree ? 8 : 0).child(this.search(t))
      ))
      .child(
        h_flex()
          .id("spaces-header")
          .h(31)
          .when(collapsed, el => el.px(0).justify_center())
          .when(!collapsed, el => el.pl(16).pr(10).justify_between())
          .items_center()
          .text_size(11.5)
          .text_color(t.dim)
          .when(!collapsed, el => el.child("Spaces"))
          .child(
            div()
              .id("space-new")
              .size(26)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .tooltip("New space")
              .hover(s => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => run("space.new"))
              .child(svg("mods/workspace-chrome/plus.svg").size(14))
          )
      )
      .child(
        v_flex()
          .id("spaces-list")
          .flex_1()
          .min_h(0)
          .when(collapsed, el => el.px(0).pb(10).items_center().gap(4))
          .when(!collapsed, el => el.px(8).pb(14))
          .overflow_y_scrollbar()
          .mode("always")
          .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
          .children(rows)
      );
  }
}
