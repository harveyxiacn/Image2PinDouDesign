// “接下来拼”队列的读写：队列存在共享偏好 prefs.buildQueue（图纸 id 数组，随偏好同步）。
// 读取时忽略已删除 / 已完成 / 不存在的图纸，写入时顺手清掉。
import { useMemo } from "react";
import { getSnapshot, putRecords, useData } from "../../lib/db";
import { addToQueue, moveInQueue, removeFromQueue, validQueue } from "../../lib/buildQueue";
import { toast } from "../ui";

/** 当前有效的队列（按顺序的图纸 id）。 */
export function useBuildQueue(): string[] {
  const { prefs, patterns } = useData();
  return useMemo(() => validQueue(prefs.buildQueue, patterns), [prefs.buildQueue, patterns]);
}

async function writeQueue(next: string[]): Promise<void> {
  const { prefs } = getSnapshot();
  await putRecords("prefs", [{ ...prefs, buildQueue: next, updatedAt: Math.max(Date.now(), (prefs.updatedAt ?? 0) + 1) }]);
}

function currentQueue(): string[] {
  const snap = getSnapshot();
  return validQueue(snap.prefs.buildQueue, snap.patterns);
}

/** 把图纸加到队尾并提示“已加入接下来拼（第 N 张）”。返回新加入的张数。 */
export async function addToBuildQueue(ids: string[], quiet = false): Promise<number> {
  const snap = getSnapshot();
  const known = new Set(validQueue(ids, snap.patterns));
  const want = ids.filter((id) => known.has(id));
  const before = currentQueue();
  const next = addToQueue(before, want);
  const added = next.length - before.length;
  if (!added) { if (!quiet) toast("已经在接下来拼里了"); return 0; }
  await writeQueue(next);
  if (!quiet) toast(added === 1 ? `已加入接下来拼（第 ${next.length} 张）` : `已加入接下来拼（第 ${before.length + 1}–${next.length} 张）`);
  return added;
}

export async function removeFromBuildQueue(id: string): Promise<void> {
  await writeQueue(removeFromQueue(currentQueue(), id));
}

export async function moveInBuildQueue(id: string, dir: -1 | 1): Promise<void> {
  const cur = currentQueue();
  const next = moveInQueue(cur, id, dir);
  if (next !== cur) await writeQueue(next);
}
