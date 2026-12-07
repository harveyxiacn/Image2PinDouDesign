export type CountSort = "code" | "quantity";

export default function CountSortToggle({ value, onChange }: {
  value: CountSort;
  onChange: (value: CountSort) => void;
}) {
  return (
    <div className="pt-sort-bar">
      <div className="seg" role="group" aria-label="用量表排序">
        <button type="button" aria-pressed={value === "code"} onClick={() => onChange("code")}>色号 A–Z</button>
        <button type="button" aria-pressed={value === "quantity"} onClick={() => onChange("quantity")}>数量从多到少</button>
      </div>
    </div>
  );
}
