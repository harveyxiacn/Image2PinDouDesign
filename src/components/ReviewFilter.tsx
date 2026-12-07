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
    <button type="button" aria-pressed={!onlyReview} onClick={() => onChange(false)}>全部 {total}</button>
    <button type="button" aria-pressed={onlyReview} onClick={() => onChange(true)}>待核对 {reviewCount}</button>
  </div>;
}
