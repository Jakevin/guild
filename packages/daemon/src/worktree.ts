import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";

export type WorktreeInfo = {
  id: string;
  path: string;
  repoRoot: string;
};

export type WorktreeEntry = {
  id: string;
  path: string;
};

export type RemoveWorktreeResult = {
  removed: boolean;
  reason?: string;
};

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GIT_TIMEOUT_MS = 10_000;

export function worktreesDir(dataDir: string): string {
  return join(dataDir, "worktrees");
}

export function safeWorktreeId(raw: string): string {
  const id = raw.trim();
  if (!id || !SAFE_ID_RE.test(id) || id.includes("..")) {
    throw new Error(`invalid worktree id: ${raw}`);
  }
  return id;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
  }).trim();
}

export function gitRepoRoot(dir: string): string | null {
  if (!dir || !existsSync(dir)) return null;
  try {
    const root = runGit(dir, ["rev-parse", "--show-toplevel"]);
    return root ? resolve(root) : null;
  } catch {
    return null;
  }
}

export function isGitRepo(dir: string): boolean {
  return gitRepoRoot(dir) !== null;
}

export function isWorktreeDirty(worktreePath: string): boolean {
  if (!existsSync(worktreePath)) return false;
  try {
    const status = runGit(worktreePath, ["status", "--porcelain"]);
    return status.length > 0;
  } catch {
    // Be conservative: keep the directory if status cannot be verified.
    return true;
  }
}

export function createWorktree(
  dataDir: string,
  id: string,
  baseDir: string,
): WorktreeInfo {
  const safeId = safeWorktreeId(id);
  const repoRoot = gitRepoRoot(baseDir);
  if (!repoRoot) {
    throw new Error(`not a git repository: ${baseDir}`);
  }
  const root = worktreesDir(dataDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  const path = join(root, safeId);
  if (existsSync(path)) {
    throw new Error(`worktree already exists: ${path}`);
  }
  runGit(repoRoot, ["worktree", "add", "--detach", path, "HEAD"]);
  try {
    chmodSync(path, 0o700);
  } catch {
    /* ignore fs that refuses chmod */
  }
  return { id: safeId, path, repoRoot };
}

function commonRepoRootFromWorktree(worktreePath: string): string | null {
  if (!existsSync(worktreePath)) return null;
  try {
    const commonDir = runGit(worktreePath, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    if (!commonDir) return null;
    const resolved = resolve(commonDir);
    if (resolved.endsWith("/.git") || resolved.endsWith("\\.git")) {
      return resolve(resolved, "..");
    }
    return resolved;
  } catch {
    return null;
  }
}

export function removeWorktree(
  worktreePath: string,
  baseDir?: string,
): RemoveWorktreeResult {
  const target = resolve(worktreePath);
  const repoRoot =
    (baseDir ? gitRepoRoot(baseDir) : null) ?? commonRepoRootFromWorktree(target);
  const existed = existsSync(target);
  if (!existed) {
    if (repoRoot) {
      try {
        runGit(repoRoot, ["worktree", "prune"]);
      } catch {
        /* best effort */
      }
    }
    return { removed: false, reason: "missing" };
  }
  if (repoRoot && resolve(repoRoot) === target) {
    return { removed: false, reason: "refused_repo_root" };
  }
  if (repoRoot) {
    try {
      runGit(repoRoot, ["worktree", "remove", "--force", target]);
    } catch {
      /* may already be detached/unregistered; fall through to prune + cleanup */
    }
    try {
      runGit(repoRoot, ["worktree", "prune"]);
    } catch {
      /* best effort */
    }
  }
  if (existsSync(target)) {
    rmSync(target, { recursive: true, force: true });
  }
  return { removed: true };
}

export function listWorktrees(dataDir: string): WorktreeEntry[] {
  const root = worktreesDir(dataDir);
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root)
      .sort()
      .flatMap((name) => {
        const path = join(root, name);
        try {
          if (statSync(path).isDirectory()) return [{ id: name, path }];
        } catch {
          /* skip unreadable entry */
        }
        return [];
      });
  } catch {
    return [];
  }
}
