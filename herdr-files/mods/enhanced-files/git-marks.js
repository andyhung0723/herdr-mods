/** Reads the change marks (M, A, D, R, U) shown next to files. */

// Browsing a folder must not run the program its .git/config names as fsmonitor
const READ_ONLY_GIT = ["--no-optional-locks", "-c", "core.fsmonitor=false"];

function markOf(status) {
  if (status.includes("U")) return "U";
  if (status.includes("?")) return "A";
  return status[0] !== " " ? status[0] : status[1];
}

/** `git status --porcelain -z` output as [path from the repository root, mark] pairs. */
function* parseStatus(stdout) {
  const fields = stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.length < 4) continue;
    const status = field.slice(0, 2);
    yield [field.slice(3), markOf(status)];
    if (/[RC]/.test(status)) i++; // the next field is the path it came from
  }
}

/** Marks by absolute path for the changed files under `cwd`; empty outside a repository. */
export async function readGitMarks(cwd, on, execFn) {
  const git = (...args) => execFn("git", [...READ_ONLY_GIT, ...args], { cwd, on });
  const [status, prefix] = await Promise.all([
    git("status", "--porcelain", "-uall", "-z", "--", "."),
    git("rev-parse", "--show-prefix"),
  ]);
  if (status.code !== 0 || prefix.code !== 0) return {};

  const folder = prefix.stdout.replace(/\n$/, "");
  const marks = {};
  for (const [path, mark] of parseStatus(status.stdout)) {
    if (path.startsWith(folder)) marks[`${cwd}/${path.slice(folder.length)}`] = mark;
  }
  return marks;
}
