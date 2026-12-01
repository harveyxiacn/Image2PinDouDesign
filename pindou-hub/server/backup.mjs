// 拼豆仓 Hub 本地定时轮转备份：将 hub.db 安全复制到 dataDir/backups/hub-<timestamp>.db
// 按修改时间保留最新 keepCount 份，自动清理更早的旧备份。
import crypto from "node:crypto";
import path from "node:path";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";

const BACKUP_FILE_RE = /^hub-.+\.db$/;

function formatTimestamp(date = new Date()) {
  // 2026-12-01T09-44-47-123Z（跨平台文件系统安全）
  return date.toISOString().replace(/[:.]/g, "-");
}

export function listLocalBackups(dataDir) {
  const backupDir = path.join(dataDir, "backups");
  if (!existsSync(backupDir)) return [];
  const entries = [];
  for (const name of readdirSync(backupDir)) {
    if (!BACKUP_FILE_RE.test(name)) continue;
    const full = path.join(backupDir, name);
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      entries.push({ file: name, path: full, size: st.size, mtimeMs: st.mtimeMs });
    } catch { /* 忽略并发删除 */ }
  }
  entries.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.file.localeCompare(a.file));
  return entries;
}

/**
 * 将 dataDir/hub.db 安全复制到 dataDir/backups/hub-<timestamp>.db，
 * 并按修改时间保留最新 keepCount 份，自动删除更早的旧备份。
 */
export function runLocalBackup(dataDir, keepCount = 7) {
  const keep = Math.max(1, Math.trunc(Number(keepCount) || 7));
  const source = path.join(dataDir, "hub.db");
  const backupDir = path.join(dataDir, "backups");
  mkdirSync(backupDir, { recursive: true });

  if (!existsSync(source)) {
    return {
      ok: false,
      skipped: true,
      reason: "hub.db 不存在",
      removed: [],
      backups: listLocalBackups(dataDir).map(({ file, size, mtimeMs }) => ({ file, size, mtimeMs }))
    };
  }

  let filename = `hub-${formatTimestamp()}.db`;
  let dest = path.join(backupDir, filename);
  if (existsSync(dest)) {
    filename = `hub-${formatTimestamp()}-${crypto.randomBytes(3).toString("hex")}.db`;
    dest = path.join(backupDir, filename);
  }

  copyFileSync(source, dest);
  const createdStat = statSync(dest);

  const all = listLocalBackups(dataDir);
  const removed = [];
  for (const old of all.slice(keep)) {
    try {
      unlinkSync(old.path);
      removed.push(old.file);
    } catch { /* 忽略并发删除或权限异常 */ }
  }

  const kept = all.slice(0, keep).map(({ file, size, mtimeMs }) => ({ file, size, mtimeMs }));
  return {
    ok: true,
    file: filename,
    size: createdStat.size,
    createdAt: Date.now(),
    keepCount: keep,
    removed,
    backups: kept
  };
}
