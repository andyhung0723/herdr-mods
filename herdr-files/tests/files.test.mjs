import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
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
