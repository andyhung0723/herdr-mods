/**
 * Filesystem actions for Enhanced Files mod.
 * Supports file/folder creation, rename, move, delete (with Trash), copy, and Path Finder reveal.
 */

/**
 * Sanitizes and normalizes relative path. Prevents root escaping.
 * @param {string} path
 * @returns {string}
 */
export function cleanRelativePath(path) {
  if (!path || typeof path !== "string") return "";
  const parts = path.trim().replace(/^[\/\\]+/, "").split(/[\/\\]+/);
  const stack = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
}

/**
 * Generates duplicate name (e.g. "foo copy.js" or "foo copy 2.js").
 * @param {string[]} existingNames
 * @param {string} originalName
 * @returns {string}
 */
export function generateCopyName(existingNames, originalName) {
  const set = new Set(existingNames || []);
  const dotIdx = originalName.lastIndexOf(".");
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  const ext = dotIdx > 0 ? originalName.slice(dotIdx) : "";

  let candidate = `${base} copy${ext}`;
  if (!set.has(candidate)) return candidate;

  let counter = 2;
  while (set.has(`${base} copy ${counter}${ext}`)) {
    counter++;
  }
  return `${base} copy ${counter}${ext}`;
}

/**
 * Creates a new file at root + relativePath.
 */
export async function createFile(root, relativePath, execFn, options = {}) {
  const clean = cleanRelativePath(relativePath);
  if (!clean) throw new Error("檔名不得為空");
  const fullPath = `${root}/${clean}`;

  const script = `dir=$(dirname "$1"); mkdir -p "$dir" && touch "$1"`;
  const res = await execFn("sh", ["-c", script, "sh", fullPath], options);
  if (res && res.code !== 0) {
    throw new Error(res.stderr || `無法建立檔案: ${clean}`);
  }
  return { ok: true, path: clean, fullPath };
}

/**
 * Creates a new folder at root + relativePath.
 */
export async function createFolder(root, relativePath, execFn, options = {}) {
  const clean = cleanRelativePath(relativePath);
  if (!clean) throw new Error("資料夾名稱不得為空");
  const fullPath = `${root}/${clean}`;

  const script = `mkdir -p "$1"`;
  const res = await execFn("sh", ["-c", script, "sh", fullPath], options);
  if (res && res.code !== 0) {
    throw new Error(res.stderr || `無法建立資料夾: ${clean}`);
  }
  return { ok: true, path: clean, fullPath };
}

const TARGET_EXISTS = 17;
const NO_TRASH = 18;
const MAX_COPY_NAMES = 100;

// "-ef" (same file) lets a rename through that only changes upper and lower case
const MOVE_SCRIPT = `
  if [ -e "$2" ] || [ -L "$2" ]; then
    [ "$3" = case-only ] && [ "$1" -ef "$2" ] || exit ${TARGET_EXISTS}
  fi
  mkdir -p "$(dirname "$2")" && mv "$1" "$2"
`;

const COPY_SCRIPT = `
  if [ -e "$2" ] || [ -L "$2" ]; then exit ${TARGET_EXISTS}; fi
  mkdir -p "$(dirname "$2")" && cp -R "$1" "$2"
`;

const DELETE_SCRIPT = `
  if command -v trash >/dev/null 2>&1; then
    trash "$1"
  elif [ "$2" = permanent ]; then
    rm -rf "$1"
  else
    exit ${NO_TRASH}
  fi
`;

function assertOutside(srcFull, dstFull) {
  if (dstFull.startsWith(`${srcFull}/`)) throw new Error("不能把資料夾放進自己裡面");
}

async function moveWithoutReplacing(srcFull, dstFull, execFn, options) {
  assertOutside(srcFull, dstFull);
  const caseOnly = srcFull.toLowerCase() === dstFull.toLowerCase() ? "case-only" : "";
  const res = await execFn("sh", ["-c", MOVE_SCRIPT, "sh", srcFull, dstFull, caseOnly], options);
  if (res?.code === TARGET_EXISTS) throw new Error(`目標已存在，沒有覆蓋: ${dstFull}`);
  return res;
}

/**
 * Renames a file or folder. Fails if the new name is taken.
 */
export async function renamePath(root, oldRelPath, newRelPath, execFn, options = {}) {
  const cleanOld = cleanRelativePath(oldRelPath);
  const cleanNew = cleanRelativePath(newRelPath);
  if (!cleanOld || !cleanNew) throw new Error("路徑不得為空");
  if (cleanOld === cleanNew) return { ok: true, oldPath: cleanOld, newPath: cleanNew };

  const res = await moveWithoutReplacing(`${root}/${cleanOld}`, `${root}/${cleanNew}`, execFn, options);
  if (res && res.code !== 0) {
    throw new Error(res.stderr || `重新命名失敗: ${cleanOld} -> ${cleanNew}`);
  }
  return { ok: true, oldPath: cleanOld, newPath: cleanNew };
}

/**
 * Moves a file or directory to the Trash. On a machine without one, nothing is deleted and
 * `noTrash` is set, unless `permanent` says the person agreed to lose it.
 */
export async function deletePath(root, relativePath, execFn, { permanent = false, ...options } = {}) {
  const clean = cleanRelativePath(relativePath);
  if (!clean) throw new Error("路徑不得為空");

  const res = await execFn("sh", ["-c", DELETE_SCRIPT, "sh", `${root}/${clean}`, permanent ? "permanent" : ""], options);
  if (res?.code === NO_TRASH) return { ok: false, noTrash: true, path: clean };
  if (res && res.code !== 0) {
    throw new Error(res.stderr || `刪除失敗: ${clean}`);
  }
  return { ok: true, path: clean };
}

/**
 * Copies a file or directory. A taken name gets a "copy" suffix; `dst` is the name used.
 */
export async function copyPath(root, srcRelPath, dstRelPath, execFn, { sourceRoot = root, ...options } = {}) {
  const cleanSrc = cleanRelativePath(srcRelPath);
  const cleanDst = cleanRelativePath(dstRelPath);
  if (!cleanSrc || !cleanDst) throw new Error("來源或目標路徑不得為空");

  const srcFull = `${sourceRoot}/${cleanSrc}`;
  assertOutside(srcFull, `${root}/${cleanDst}`);

  const folder = cleanDst.slice(0, cleanDst.lastIndexOf("/") + 1);
  const wantedName = cleanDst.slice(folder.length);
  const taken = [];
  let name = wantedName;
  while (taken.length < MAX_COPY_NAMES) {
    const res = await execFn("sh", ["-c", COPY_SCRIPT, "sh", srcFull, `${root}/${folder}${name}`], options);
    if (res?.code !== TARGET_EXISTS) {
      if (res && res.code !== 0) throw new Error(res.stderr || `複製失敗: ${cleanSrc} -> ${folder}${name}`);
      return { ok: true, src: cleanSrc, dst: `${folder}${name}` };
    }
    taken.push(name);
    name = generateCopyName(taken, wantedName);
  }
  throw new Error(`「${wantedName}」的副本太多了`);
}

/**
 * Moves a file or directory. Fails if the target name is taken.
 */
export async function movePath(root, srcRelPath, dstRelPath, execFn, { sourceRoot = root, ...options } = {}) {
  const cleanSrc = cleanRelativePath(srcRelPath);
  const cleanDst = cleanRelativePath(dstRelPath);
  if (!cleanSrc || !cleanDst) throw new Error("來源或目標路徑不得為空");

  const srcFull = `${sourceRoot}/${cleanSrc}`;
  const dstFull = `${root}/${cleanDst}`;
  if (srcFull === dstFull) return { ok: true, src: cleanSrc, dst: cleanDst };

  const res = await moveWithoutReplacing(srcFull, dstFull, execFn, options);
  if (res && res.code !== 0) {
    throw new Error(res.stderr || `搬移失敗: ${cleanSrc} -> ${cleanDst}`);
  }
  return { ok: true, src: cleanSrc, dst: cleanDst };
}

/**
 * Pastes a cut or copied entry into `folder`, reading it from the project it came from.
 */
export async function pasteEntry(clipboard, { root, on, folder }, execFn) {
  if ((clipboard.on || null) !== (on || null)) {
    throw new Error(`「${clipboard.name}」在另一台機器上，不能跨機器貼上`);
  }
  const dst = folder ? `${folder}/${clipboard.name}` : clipboard.name;
  const transfer = clipboard.action === "cut" ? movePath : copyPath;
  return transfer(root, clipboard.path, dst, execFn, { on, sourceRoot: clipboard.root });
}

/**
 * Reveals file or directory in Path Finder with fallback to default Finder.
 */
export async function revealInPathFinder(fullPath, execFn, options = {}) {
  // The path travels as an argument: a file name spliced into the script would run as AppleScript.
  const script = `
    osascript -e '
      on run argv
        set revealTarget to POSIX file (item 1 of argv) as alias
        tell application "Path Finder"
          reveal revealTarget
          activate
        end tell
      end run
    ' "$1" 2>/dev/null || open -R "$1"
  `;
  const res = await execFn("sh", ["-c", script, "sh", fullPath], options).catch(() => null);
  return { ok: res?.code === 0 };
}
