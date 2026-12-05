import { useMemo } from "react";
import { useData } from "../../lib/db";
import { listSellers } from "../../lib/sellers";

/** 入库时选“从哪个卖家买的”：空 = 不记录。选项来自偏好里的卖家，不会替用户猜。 */
export function SellerPick({ value, onChange, label = "卖家（选填）" }: { value: string; onChange: (id: string) => void; label?: string }) {
  const { prefs } = useData();
  const sellers = useMemo(() => listSellers(prefs), [prefs]);
  // 选中的卖家后来被删了：保留一个选项，免得下拉框悄悄显示成“不记录”
  const known = !value || sellers.some((s) => s.id === value);
  return (
    <label className="field sk-seller">
      <span>{label}</span>
      <select className="select" value={value} onChange={(e) => onChange(e.target.value)} data-buy-seller>
        <option value="">不记录卖家</option>
        {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        {known ? null : <option value={value}>已删除的卖家</option>}
      </select>
    </label>
  );
}
