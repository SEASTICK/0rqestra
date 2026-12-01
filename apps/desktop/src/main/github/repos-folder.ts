import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Where 0rqestra puts the repositories it clones: ~/repos unless the user chose another folder
// (kept in the app's own data, github-folder.json). Used by "From GitHub" and by shared projects.
export function reposFolderFile(userData: string): string {
  return path.join(userData, "github-folder.json");
}

export function reposFolder(userData: string): string {
  try {
    const saved = (JSON.parse(fs.readFileSync(reposFolderFile(userData), "utf8")) as { parent?: unknown }).parent;
    if (typeof saved === "string" && path.isAbsolute(saved)) return saved;
  } catch {
    /* none chosen yet */
  }
  return path.join(os.homedir(), "repos");
}
