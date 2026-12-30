import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { HOUR, pretendComputer } from "./pretend-computer.mjs";

const root = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const readmes = { "README.md": read("README.md"), "README.zh-TW.md": read("README.zh-TW.md") };

const codeBlocks = (text) => [...text.matchAll(/^ *```(\w+)\n([\s\S]*?)^ *```/gm)].map(([, lang, body]) => ({ lang, body }));
const headingLevels = (text) =>
  text
    .replace(/^ *```[\s\S]*?^ *```/gm, "")
    .match(/^#+(?= )/gm)
    .map((hashes) => hashes.length);

test("both READMEs show the same commands and the same sections", () => {
  const [english, chinese] = Object.values(readmes);
  assert.deepEqual(codeBlocks(chinese), codeBlocks(english));
  assert.deepEqual(headingLevels(chinese), headingLevels(english));
});

test("the documented status line script gives the mods Claude Code's numbers", async (t) => {
  const computer = pretendComputer(t);
  const file = join(computer.home, ".cache/herdr/claude-statusline.json");
  computer.claude(".claude");
  computer.statusline({ five: [42, HOUR], cwd: '/tmp/100% "mine"' });
  const input = computer.read(file);
  rmSync(dirname(file), { recursive: true });

  const { body } = codeBlocks(readmes["README.md"]).find(({ lang }) => lang === "sh");
  const env = { ...process.env, HOME: computer.home };
  const { status, stdout, stderr } = spawnSync("bash", ["-c", body], { input, encoding: "utf8", env });
  assert.deepEqual([status, stdout, stderr], [0, "", ""]);
  assert.deepEqual(readdirSync(dirname(file)), ["claude-statusline.json"]);
  assert.equal(computer.read(file), input);
  assert.equal(statSync(file).mode & 0o777, 0o600);

  const limits = JSON.parse((await computer.exec("python3", ["agent_limits.py"])).stdout);
  assert.equal(limits.claude[0].windows[0].used, 42);
});

for (const [name, text] of Object.entries(readmes)) {
  test(`${name} lists every mod folder`, () => {
    for (const folder of globSync("herdr-*/", { cwd: root })) {
      assert.match(text, new RegExp(`^\\| \\[\`${folder.replace(/\/$/, "")}\`\\]\\(`, "m"), folder);
    }
  });

  test(`${name} lists every shortcut the installers set`, () => {
    const keys = globSync("herdr-*/install.py", { cwd: root }).flatMap((installer) =>
      [...read(installer).matchAll(/"((?:ctrl-b|cmd)[ -][^"\s]+)"/g)].map(([, key]) => key),
    );
    assert.ok(keys.length > 10);
    const shown = (key) =>
      key
        .replace(/^ctrl-b /, "Ctrl+B ")
        .replace("cmd-", "Cmd+")
        .replace("shift-", "Shift+")
        .replace(/[a-z]$/, (letter) => letter.toUpperCase());
    for (const key of new Set(keys)) assert.ok(text.includes(`\`${shown(key)}\``), `${shown(key)} is missing`);
  });

  // zsh, the default shell on macOS, passes a pasted "# comment" to the command as arguments
  test(`${name} has no comments in its commands`, () => {
    for (const { lang, body } of codeBlocks(text)) if (lang === "bash") assert.doesNotMatch(body, /(^|\s)# /m);
  });

  test(`${name} only links to files and headings that exist`, () => {
    const slug = (heading) =>
      heading
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s/g, "-");
    const anchors = new Set([...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => slug(heading)));
    for (const [, target] of text.matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
      if (target.startsWith("#")) assert.ok(anchors.has(target.slice(1)), target);
      else assert.ok(existsSync(join(root, target)), target);
    }
  });
}
