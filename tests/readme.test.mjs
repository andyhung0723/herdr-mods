import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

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

for (const [name, text] of Object.entries(readmes)) {
  test(`${name} lists every mod folder`, () => {
    for (const folder of globSync("herdr-*/", { cwd: root })) {
      assert.match(text, new RegExp(`^\\| \\[\`${folder.replace(/\/$/, "")}\`\\]\\(`, "m"), folder);
    }
  });

  test(`${name} lists every shortcut the installers set`, () => {
    const keys = globSync("herdr-*/install.py", { cwd: root }).flatMap((installer) => {
      const source = read(installer);
      const isSet = (line) => {
        const constant = line.match(/^([A-Z_]+) = /)?.[1];
        return !constant || (!constant.startsWith("LEGACY_") && source.split(constant).length > 2);
      };
      return source
        .split("\n")
        .filter(isSet)
        .flatMap((line) => [...line.matchAll(/"((?:ctrl-b|cmd)[ -][^"\s]+)"/g)].map(([, key]) => key));
    });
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
