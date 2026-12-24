// Scratchpad Data Persistence Service
import { appHome, readTextFile, writeTextFile, exec } from "herdr";

const REL_PATH = "data/scratchpad/store.json";

export function createDefaultTab(id = "tab-1", title = "Quick Scratch") {
  return {
    id,
    title,
    content: "",
    language: "markdown",
    updatedAt: 0,
  };
}

export function getDefaultStore() {
  const tab = createDefaultTab();
  return {
    activeTabId: tab.id,
    tabs: [tab],
  };
}

const storePath = () => `${appHome()}/${REL_PATH}`;

function parseStore(raw) {
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data?.tabs) ? data : null;
  } catch {
    return null;
  }
}

/** The saved notes, or null if there are none. Notes that can't be parsed are copied aside first. */
export async function loadStore() {
  const raw = await readTextFile(storePath());
  if (!raw) return null;

  const data = parseStore(raw);
  if (!data) {
    await writeTextFile(storePath().replace(/\.json$/, `.corrupt-${Date.now()}.json`), raw, null);
    return null;
  }
  if (data.tabs.length === 0) return null;

  if (!data.tabs.some((t) => t.id === data.activeTabId)) {
    data.activeTabId = data.tabs[0].id;
  }
  return data;
}

/** Resolves to false when the notes could not be written; the file on disk is then untouched. */
export async function saveStore(store) {
  if (!store || !Array.isArray(store.tabs) || store.tabs.length === 0) return false;

  const path = storePath();
  const serialized = JSON.stringify(store, null, 2);
  const write = async () => writeTextFile(path, serialized, await readTextFile(path));

  try {
    await exec("mkdir", ["-p", path.slice(0, path.lastIndexOf("/"))], { on: null });
    // Another copy can save between the read and the write: look again once
    await write().catch(write);
    return true;
  } catch (err) {
    console.error("scratchpad save failed:", err);
    return false;
  }
}
