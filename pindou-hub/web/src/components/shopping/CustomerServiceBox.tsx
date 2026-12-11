import { useEffect, useState } from "react";
import { Icon, toast } from "../ui";
import { copyText } from "../stock/download";
import type { CustomerServiceSummary } from "../../lib/shoppingExport";
import "./CustomerServiceBox.css";

/**
 * 发给客服的一句话下单文案模块：
 * 直接预览“4000颗包装：xx色号：xx包；1200颗包装：xx色号：xx包”，点击按钮即可一键复制发给客服。
 */
export function CustomerServiceBox({
  summary,
  subtitle
}: {
  summary: CustomerServiceSummary;
  /** 可选副标题，例如当前选中的档位或方案名 */
  subtitle?: string;
}) {
  const [copiedText, setCopiedText] = useState("");
  const copied = copiedText === summary.text;

  useEffect(() => {
    if (!copiedText) return;
    const t = window.setTimeout(() => setCopiedText(""), 2000);
    return () => window.clearTimeout(t);
  }, [copiedText]);

  if (!summary.text) return null;

  const handleCopy = async () => {
    const ok = await copyText(summary.text);
    if (!ok) {
      toast("复制失败，请点一下文本框手动全选复制");
      return;
    }
    setCopiedText(summary.text);
    toast("已复制下单文案");
  };

  return (
    <section className="panel panel-pad cs-box" aria-label="发给客服的下单文案" data-cs-box>
      <div className="cs-head">
        <div className="cs-title">
          <h3>发给客服的下单文案</h3>
          {subtitle ? <span className="chip chip-leaf">{subtitle}</span> : null}
          <span className="cs-chips">
            {summary.groups.map((g) => (
              <span className="chip num" key={g.beads}>
                {g.beads}颗 ×{g.totalPacks}包
              </span>
            ))}
          </span>
        </div>
        <div className="cs-actions">
          <button type="button" className="btn btn-sm btn-iron" onClick={() => void handleCopy()} data-cs-copy>
            <Icon name={copied ? "check" : "copy"} />
            {copied ? "已复制" : "一键复制给客服"}
          </button>
        </div>
      </div>

      <textarea
        className="cs-text"
        readOnly
        rows={Math.min(6, Math.max(2, Math.ceil(summary.text.length / 68)))}
        value={summary.text}
        aria-label="发给客服的一句话下单文案"
        data-cs-text
        onClick={(e) => e.currentTarget.select()}
      />

      {summary.fallbackEntries.length > 0 ? (
        <p className="meta cs-note">有 {summary.fallbackEntries.length} 个色号按颗数列出，包装规格可与客服确认。</p>
      ) : null}
    </section>
  );
}
