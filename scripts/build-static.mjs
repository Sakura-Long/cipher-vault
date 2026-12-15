import { spawnSync } from "node:child_process";
import { access, rename } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const apiDirectory = path.join(projectRoot, "src", "app", "api");
const backupDirectory = path.join(projectRoot, `.cipher-vault-api-backup-${process.pid}`);
const nextCli = path.join(projectRoot, "node_modules", "next", "dist", "bin", "next");

async function exists(target) {
  try {
    await access(target, constants.F_OK);
    return true;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

if (!(await exists(apiDirectory))) throw new Error(`Next.js API route directory is missing: ${apiDirectory}`);
if (await exists(backupDirectory)) throw new Error(`Static build backup path already exists: ${backupDirectory}`);

let moved = false;
let buildError;
try {
  await rename(apiDirectory, backupDirectory);
  moved = true;
  const result = spawnSync(process.execPath, [nextCli, "build"], {
    cwd: projectRoot,
    env: { ...process.env, STATIC_EXPORT: "1" },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Static Next.js build failed with exit code ${result.status ?? "unknown"}.`);
} catch (error) {
  buildError = error;
} finally {
  if (moved) {
    try {
      if (await exists(apiDirectory)) throw new Error(`Cannot restore API routes because the original path now exists: ${apiDirectory}`);
      await rename(backupDirectory, apiDirectory);
    } catch (restoreError) {
      if (buildError) throw new AggregateError([buildError, restoreError], "Static build failed and API route restoration also failed.");
      throw restoreError;
    }
  }
}

if (buildError) throw buildError;
console.log("Static export completed. API routes were restored; output is in out/.");
