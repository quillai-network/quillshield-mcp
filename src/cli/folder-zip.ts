/**
 * Zip a local folder in-memory using fflate.
 *
 * Walks the directory tree, reads each file, and creates a zip buffer
 * with paths relative to the folder root. Excludes build artifacts and
 * test directories (mirrors the backend's HIDDEN_DIRS set).
 */
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, basename, sep } from "node:path";
import { zipSync, type Zippable } from "fflate";

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "out",
  "cache",
  "broadcast",
  "artifacts",
  "typechain",
  "typechain-types",
  ".forge-artifacts",
  "deps",
  "lib",
  "test",
  "tests",
  "script",
  "scripts",
  "mock",
  "mocks",
]);
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** Recursively walk a directory and return [relativePath, absolutePath] pairs. */
function walkDir(dir: string, base: string = dir): Array<[string, string]> {
  const results: Array<[string, string]> = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return results;
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry);
    const relPath = relative(base, fullPath).split(sep).join("/");
    let st;
    try {
      // Repository symlinks must not escape the selected folder or create
      // recursive directory cycles when preparing an upload.
      st = lstatSync(fullPath);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      results.push(...walkDir(fullPath, base));
    } else if (st.isFile()) {
      results.push([relPath, fullPath]);
    }
  }
  return results;
}

/**
 * Zip a folder into an in-memory buffer.
 * @param folderPath Absolute path to the folder to zip
 * @returns Uint8Array containing the zip data
 */
export function zipFolder(folderPath: string): Uint8Array {
  const files = walkDir(folderPath);
  const zippable: Zippable = {};
  let totalBytes = 0;

  for (const [relPath, absPath] of files) {
    const st = lstatSync(absPath);
    if (!st.isFile()) continue;
    if (totalBytes + st.size > MAX_TOTAL_BYTES) {
      throw new Error("Folder is too large. The total upload limit is 50 MiB. Remove large files or upload a zip directly.");
    }
    const bytes = new Uint8Array(readFileSync(absPath));
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error("Folder is too large. The total upload limit is 50 MiB.");
    }
    zippable[relPath] = bytes;
  }

  if (Object.keys(zippable).length === 0) {
    throw new Error(`No files found in folder: ${folderPath}`);
  }

  return zipSync(zippable, { level: 6 });
}

/** Get the folder name from a path (for use as project name fallback). */
export function folderName(folderPath: string): string {
  return basename(folderPath);
}
