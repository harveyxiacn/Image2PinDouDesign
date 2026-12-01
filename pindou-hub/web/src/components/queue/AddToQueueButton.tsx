// “加入接下来拼”按钮：图纸详情和下一张拼什么共用。已在队列里就变成“已在接下来拼 · 查看”。
import { useBuildQueue, addToBuildQueue } from "./queueStore";
import "./queue.css";

export function AddToQueueButton({ id, compact = false, className = "" }: { id: string; compact?: boolean; className?: string }) {
  const queue = useBuildQueue();
  const at = queue.indexOf(id);
  const size = compact ? " btn-sm" : "";
  if (at >= 0) {
    return <a className={`btn${size} qa-btn ${className}`.trim()} href="#/queue" data-add-to-queue data-state="queued" aria-label={`已在接下来拼（第 ${at + 1} 张），查看`}>已在接下来拼 · 查看</a>;
  }
  return <button type="button" className={`btn${size} qa-btn ${className}`.trim()} data-add-to-queue data-state="idle" aria-label="加入接下来拼" onClick={() => void addToBuildQueue([id])}>{compact ? "加入" : "加入接下来拼"}</button>;
}
