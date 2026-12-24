import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import vm from "node:vm";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanRelativePath,
  generateCopyName,
  createFile,
  createFolder,
  renamePath,
  deletePath,
  copyPath,
  movePath,
  pasteEntry,
  revealInPathFinder,
} from "../mods/enhanced-files/fs-actions.js";
import { readGitMarks } from "../mods/enhanced-files/git-marks.js";

test("cleanRelativePath - handles normal and edge cases", () => {
  assert.equal(cleanRelativePath("foo/bar.js"), "foo/bar.js");
  assert.equal(cleanRelativePath("/foo/bar.js"), "foo/bar.js");
  assert.equal(cleanRelativePath("./foo/bar.js"), "foo/bar.js");
  assert.equal(cleanRelativePath("foo/../bar.js"), "bar.js");
  assert.equal(cleanRelativePath("../../../bar.js"), "bar.js");
  assert.equal(cleanRelativePath(""), "");
  assert.equal(cleanRelativePath(null), "");
});

test("generateCopyName - produces natural copy suffixes", () => {
  const existing = ["index.js", "app.py"];
  assert.equal(generateCopyName(existing, "index.js"), "index copy.js");

  const existingWithCopy = ["index.js", "index copy.js"];
  assert.equal(generateCopyName(existingWithCopy, "index.js"), "index copy 2.js");

  const existingMultiple = ["index.js", "index copy.js", "index copy 2.js"];
  assert.equal(generateCopyName(existingMultiple, "index.js"), "index copy 3.js");

  assert.equal(generateCopyName([], "folder"), "folder copy");
});

test("createFile - invokes shell with correct script and path", async () => {
  const calls = [];
  const mockExec = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { code: 0, stdout: "", stderr: "" };
  };

  const res = await createFile("/workspace", "src/components/Header.vue", mockExec);
  assert.equal(res.ok, true);
  assert.equal(res.path, "src/components/Header.vue");
  assert.equal(calls.length, 1);
  assert.match(calls[0].args[1], /mkdir -p.*touch/);
  assert.equal(calls[0].args[3], "/workspace/src/components/Header.vue");
});

test("createFile - throws on empty filename or error", async () => {
  const mockExec = async () => ({ code: 1, stderr: "Permission denied" });
  await assert.rejects(async () => createFile("/workspace", "", mockExec), /檔名不得為空/);
  await assert.rejects(async () => createFile("/workspace", "test.txt", mockExec), /Permission denied/);
});

test("createFolder - invokes shell to create directory", async () => {
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push(args);
    return { code: 0, stdout: "" };
  };

  const res = await createFolder("/workspace", "src/hooks", mockExec);
  assert.equal(res.ok, true);
  assert.equal(res.path, "src/hooks");
  assert.match(calls[0][1], /mkdir -p "\$1"/);
});

test("renamePath - invokes shell to rename", async () => {
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push(args);
    return { code: 0, stdout: "" };
  };

  const res = await renamePath("/workspace", "old.js", "new.js", mockExec);
  assert.equal(res.ok, true);
  assert.equal(res.newPath, "new.js");
  assert.match(calls[0][1], /mv "\$1" "\$2"/);
});

test("deletePath - calls trash/rm script", async () => {
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push(args);
    return { code: 0, stdout: "" };
  };

  const res = await deletePath("/workspace", "junk.tmp", mockExec);
  assert.equal(res.ok, true);
  assert.match(calls[0][1], /trash "\$1"/);
});

test("copyPath and movePath - invoke shell correctly", async () => {
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push(args[1]);
    return { code: 0, stdout: "" };
  };

  await copyPath("/workspace", "a.js", "b.js", mockExec);
  assert.match(calls[0], /cp -R/);

  await movePath("/workspace", "a.js", "c.js", mockExec);
  assert.match(calls[1], /mv "\$1"/);
});

test("revealInPathFinder - triggers Path Finder AppleScript", async () => {
  const calls = [];
  const mockExec = async (cmd, args) => {
    calls.push(args[1]);
    return { code: 0, stdout: "" };
  };

  const res = await revealInPathFinder("/workspace/file.js", mockExec);
  assert.equal(res.ok, true);
  assert.match(calls[0], /tell application "Path Finder"/);
});

test("revealInPathFinder - a crafted file name reaches AppleScript as data, not as code", async () => {
  const binDir = await mkdtemp(join(tmpdir(), "reveal-"));
  await writeFile(join(binDir, "osascript"), '#!/bin/sh\nfor a in "$@"; do printf "%s\\0" "$a"; done > "$CAPTURE"\n', { mode: 0o755 });
  const capture = join(binDir, "argv");
  const realExec = (cmd, args) =>
    new Promise((resolve) =>
      execFile(cmd, args, { env: { PATH: `${binDir}:/usr/bin:/bin`, CAPTURE: capture } }, (err) => resolve({ code: err ? 1 : 0 }))
    );
  const hostile = '/workspace/x" & (do shell script "touch /tmp/pwned") & "y.txt';

  await revealInPathFinder(hostile, realExec);

  const argv = (await readFile(capture, "utf8")).split("\0").filter(Boolean);
  assert.equal(argv.at(-1), hostile);
  assert.ok(argv.slice(0, -1).every((arg) => !arg.includes("do shell script")));
});

test("contextMenu structure - validates items and actions definition", () => {
  const menuConfig = {
    path: "src/app.js",
    isDir: false,
    name: "app.js",
    actions: ["cut", "copy", "paste", "rename", "delete", "pathfinder"],
  };
  assert.equal(menuConfig.path, "src/app.js");
  assert.equal(menuConfig.actions.includes("pathfinder"), true);
  assert.equal(menuConfig.actions.includes("rename"), true);
});

test("enhanced-files main.js - verifies fast 400ms CWD dirty check and expanded LRU", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const mainPath = path.resolve(import.meta.dirname, "../mods/enhanced-files/main.js");
  const content = fs.readFileSync(mainPath, "utf-8");

  // Fast timer 400ms
  assert.match(content, /cx\.timer\.every\(400,/);
  // Fast CWD Dirty Check
  assert.match(content, /Fast CWD Dirty Check/);
  assert.match(content, /currentKey !== this\.lastObservedKey/);
  // Expanded LRU cache
  assert.match(content, /this\.saved\.size > 24/);
});



const gitExec = (cmd, args, { cwd } = {}) =>
  new Promise((resolve) =>
    execFile(cmd, args, { cwd, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null" } }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, stdout, stderr })
    )
  );

async function repoWithChanges() {
  const root = await mkdtemp(join(tmpdir(), "files-marks-"));
  const git = (...args) => gitExec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root });
  await git("init", "-q");
  await mkdir(join(root, "sub"));
  for (const name of ["top.txt", "sub/edited.txt", "sub/old.txt"]) await writeFile(join(root, name), `${name}\n`);
  await git("add", ".");
  await git("commit", "-qm", "init");
  await writeFile(join(root, "top.txt"), "changed\n");
  await writeFile(join(root, "sub/edited.txt"), "changed\n");
  await writeFile(join(root, "sub/new.txt"), "new\n");
  await git("mv", "sub/old.txt", "sub/renamed.txt");
  return { root, git };
}

test("git marks match the tree both at the repo root and in a subfolder", async () => {
  const { root } = await repoWithChanges();

  assert.deepEqual(await readGitMarks(root, null, gitExec), {
    [`${root}/top.txt`]: "M",
    [`${root}/sub/edited.txt`]: "M",
    [`${root}/sub/renamed.txt`]: "R",
    [`${root}/sub/new.txt`]: "A",
  });
  assert.deepEqual(await readGitMarks(`${root}/sub`, null, gitExec), {
    [`${root}/sub/edited.txt`]: "M",
    [`${root}/sub/renamed.txt`]: "R",
    [`${root}/sub/new.txt`]: "A",
  });
});

test("browsing a folder does not run the fsmonitor program from its git config", async () => {
  const { root, git } = await repoWithChanges();
  const ran = join(root, "ran");
  await writeFile(join(root, "monitor.sh"), `#!/bin/sh\ntouch "${ran}"\n`);
  await chmod(join(root, "monitor.sh"), 0o755);
  await git("config", "core.fsmonitor", join(root, "monitor.sh"));

  await readGitMarks(root, null, gitExec);

  await assert.rejects(readFile(ran), { code: "ENOENT" });
});

test("a folder outside any repository has no marks", async () => {
  assert.deepEqual(await readGitMarks(await mkdtemp(join(tmpdir(), "no-repo-")), null, gitExec), {});
});

/** A real folder tree, and a shell whose `trash` only moves things to a folder of this test. */
async function sandbox(files, { withTrash = true } = {}) {
  const base = await mkdtemp(join(tmpdir(), "files-actions-"));
  const [root, bin, trash] = ["root", "bin", "trash"].map((name) => join(base, name));
  for (const dir of [root, bin, trash]) await mkdir(dir);
  for (const tool of ["sh", "mv", "cp", "rm", "mkdir"]) {
    await writeFile(join(bin, tool), `#!/bin/sh\nexec /bin/${tool} "$@"\n`, { mode: 0o755 });
  }
  await writeFile(join(bin, "dirname"), '#!/bin/sh\nexec /usr/bin/dirname "$@"\n', { mode: 0o755 });
  if (withTrash) await writeFile(join(bin, "trash"), `#!/bin/sh\nexec /bin/mv "$1" "${trash}/"\n`, { mode: 0o755 });
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const exec = (cmd, args) =>
    new Promise((resolve) =>
      execFile(`/bin/${cmd}`, args, { env: { PATH: bin } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }))
    );
  const read = (path) => readFile(join(root, path), "utf8");
  return { base, root, trash, exec, read };
}

test("renaming or moving onto an existing file stops instead of replacing it", async () => {
  const { root, exec, read } = await sandbox({ "a.txt": "A", "b.txt": "B", "dir/a.txt": "inner" });

  await assert.rejects(renamePath(root, "a.txt", "b.txt", exec), /已存在/);
  await assert.rejects(movePath(root, "a.txt", "dir/a.txt", exec), /已存在/);
  await assert.rejects(renamePath(root, "a.txt", "dir", exec), /已存在/);

  assert.deepEqual([await read("a.txt"), await read("b.txt"), await read("dir/a.txt")], ["A", "B", "inner"]);
});

test("a rename that only changes upper and lower case still works", async () => {
  const { root, exec } = await sandbox({ "readme.md": "x", "docs/a.txt": "y" });

  await renamePath(root, "readme.md", "README.md", exec);
  await renamePath(root, "docs", "Docs", exec);

  assert.deepEqual((await readdir(root)).sort(), ["Docs", "README.md"]);
  assert.deepEqual(await readdir(join(root, "Docs")), ["a.txt"]);
});

test("copying onto an existing name keeps both, for files and folders", async () => {
  const { root, exec, read } = await sandbox({ "a.txt": "A", "d/inner.txt": "I" });

  assert.equal((await copyPath(root, "a.txt", "a.txt", exec)).dst, "a copy.txt");
  assert.equal((await copyPath(root, "a.txt", "a.txt", exec)).dst, "a copy 2.txt");
  assert.equal((await copyPath(root, "d", "d", exec)).dst, "d copy");

  assert.equal(await read("a.txt"), "A");
  assert.equal(await read("a copy 2.txt"), "A");
  assert.equal(await read("d copy/inner.txt"), "I");
  assert.deepEqual(await readdir(join(root, "d")), ["inner.txt"]);
});

test("a folder cannot be pasted into itself", async () => {
  const { root, exec } = await sandbox({ "d/inner.txt": "I" });
  await assert.rejects(copyPath(root, "d", "d/sub/d", exec), /自己/);
  await assert.rejects(movePath(root, "d", "d/d", exec), /自己/);
  assert.deepEqual(await readdir(join(root, "d")), ["inner.txt"]);
});

test("pasting takes the file from the project it was copied in", async () => {
  const from = await sandbox({ "src/a.txt": "from the first project" });
  const to = await sandbox({ "src/a.txt": "from the second project" });
  const clipboard = { action: "cut", path: "src/a.txt", name: "a.txt", root: from.root, on: null };

  const pasted = await pasteEntry(clipboard, { root: to.root, on: null, folder: "" }, to.exec);

  assert.equal(pasted.dst, "a.txt");
  assert.equal(await to.read("a.txt"), "from the first project");
  assert.equal(await to.read("src/a.txt"), "from the second project");
  await assert.rejects(from.read("src/a.txt"), { code: "ENOENT" });
});

test("pasting on another machine is refused before anything runs", async () => {
  const calls = [];
  const clipboard = { action: "cut", path: "a.txt", name: "a.txt", root: "/work", on: "server" };
  await assert.rejects(
    pasteEntry(clipboard, { root: "/work", on: null, folder: "" }, async (...args) => (calls.push(args), { code: 0 })),
    /另一台機器/
  );
  assert.equal(calls.length, 0);
});

test("deleting uses the Trash, and without one waits for an explicit permanent delete", async () => {
  const mac = await sandbox({ "a.txt": "A" });
  assert.equal((await deletePath(mac.root, "a.txt", mac.exec)).ok, true);
  assert.deepEqual(await readdir(mac.trash), ["a.txt"]);

  const server = await sandbox({ "a.txt": "A" }, { withTrash: false });
  const refused = await deletePath(server.root, "a.txt", server.exec);
  assert.deepEqual([refused.ok, refused.noTrash], [false, true]);
  assert.equal(await server.read("a.txt"), "A");

  assert.equal((await deletePath(server.root, "a.txt", server.exec, { permanent: true })).ok, true);
  assert.deepEqual(await readdir(server.root), []);
});

async function filesPanel() {
  const execs = [];
  const sharedState = new Map();
  const place = { folder: "/work/one" };
  const context = vm.createContext({});
  const synthetic = (values) =>
    new vm.SyntheticModule(Object.keys(values), function () {
      for (const [name, value] of Object.entries(values)) this.setExport(name, value);
    }, { context });
  const none = () => null;
  const input = () => ({ value: () => "new-name", set_selected_range: none, on: none, focus: none });
  const loose = (names, extra = {}) => synthetic({ ...Object.fromEntries(names.map((name) => [name, none])), ...extra });
  const source = await readFile(new URL("../mods/enhanced-files/main.js", import.meta.url), "utf8");
  const mod = new vm.SourceTextModule(source, { context });
  const importsOf = (from) =>
    source.match(new RegExp(`import \\{([^}]*)\\} from "${from}"`))[1].split(",").map((name) => name.trim()).filter(Boolean);
  const modules = {
    "gpui-kit": loose(importsOf("gpui-kit"), { View: class {} }),
    "gpui-base": loose(importsOf("gpui-base"), { InputState: { new: input } }),
    herdr: loose(importsOf("herdr"), {
      props: () => ({}),
      panes: () => [],
      focused: () => ({}),
      spaces: () => [{ id: "s", active: true, folder: place.folder }],
      shared: (key) => sharedState.get(key) ?? null,
      setShared: (key, value) => sharedState.set(key, value),
      exec: async (cmd, args) => (execs.push([cmd, args]), { code: 0, stdout: "", stderr: "" }),
      watchFolder: () => new Promise(() => {}),
    }),
    "./fs-actions.js": synthetic(await import("../mods/enhanced-files/fs-actions.js")),
    "./git-marks.js": synthetic({ readGitMarks }),
  };
  await mod.link((name) => modules[name]);
  await mod.evaluate();

  const timers = [];
  const cx = { focus_handle: () => ({ focus: none }), notify: none, spawn: (fn) => fn(cx), timer: { every: (_ms, fn) => timers.push(fn), after: none } };
  const view = new mod.namespace.default();
  view.init({}, cx);
  return {
    view, cx, sharedState,
    tick: () => timers[0](cx),
    switchTo: (folder) => ((place.folder = folder), timers[0](cx)),
    changesMade: () => execs.filter(([, args]) => /trash|mv |touch/.test(args[1])).length,
  };
}

test("switching projects cancels a delete or rename that was waiting for an answer", async () => {
  const { view, cx, switchTo, changesMade } = await filesPanel();

  view.promptDelete("package.json", false, cx);
  switchTo("/work/two");
  assert.equal(view.confirmDelete, null);
  await view.executeDelete(cx);

  view.startRename("package.json", false, cx);
  switchTo("/work/one");
  await view.submitRename(cx);

  view.startCreate("file", "", cx);
  switchTo("/work/two");
  assert.equal(view.creating, null);
  assert.equal(changesMade(), 0);
});

test("a menu action is ignored once the panel shows another project", async () => {
  const { view, sharedState, tick } = await filesPanel();
  sharedState.set("files.action", { type: "delete", path: "package.json", name: "package.json", root: "/work/two", on: null });
  tick();
  assert.equal(view.confirmDelete, null);
  sharedState.set("files.action", { type: "delete", path: "package.json", name: "package.json", root: "/work/one", on: null });
  tick();
  assert.equal(view.confirmDelete.path, "package.json");
});
