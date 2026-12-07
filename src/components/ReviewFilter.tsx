import "./ReviewFilter.css";

/** The full result stays available while the user inspects disputed colors. */
export default function ReviewFilter({ onlyReview, onChange, reviewCount, total }: {
  onlyReview: boolean;
  onChange: (next: boolean) => void;
  reviewCount: number;
  total: number;
}) {
  if (!reviewCount) return <span role="status">{total ? `${total} 个色号全部一致` : "暂无色号可核对"}</span>;
  return <div className="bead-review-filter" role="group" aria-label="核对范围">
    <button type="button" title="显示完整用量表" aria-pressed={!onlyReview} onClick={() => onChange(false)}>全部 {total} 色</button>
    <button type="button" title="仅显示需要核对的色号" aria-pressed={onlyReview} onClick={() => onChange(true)}>待核对 {reviewCount} 色</button>
  </div>;
}
