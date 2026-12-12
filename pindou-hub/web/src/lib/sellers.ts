// 卖家资料：每个卖家有自己的包规格/价格、套装、运费和包邮门槛。
// 内置的“默认报价”就是用户 2026-11-06 确认的那份报价，数字不变；自定义卖家只存在共享偏好里
// （prefs.sellers / prefs.sellerId），随偏好一起同步，不新增同步集合。
// 并发编辑：偏好整条记录“后写者胜”（与其他偏好一致），但卖家按“每个卖家后写者胜”合并（每个卖家有自己的 updatedAt），
// 删除记成墓碑 prefs.sellersDeleted（过期后清理）。两台设备改不同的卖家不会互相覆盖；合并的决定见 prefsMerge.ts，
// 挂在 db.mergeRemote 里。选中的 sellerId / sellerDefaultHidden 仍随整条偏好后写者胜。旧版本写的记录照常读取。
import { getSnapshot } from "./db";
import type { SharedPrefs } from "./model";
import {
  BASE_PRICE_1200, builtinSeller, DEFAULT_SELLER_ID, money, normalizeTiers, num,
  type Seller, type SellerKit, type SellerPack
} from "@engine/refillPricing";
export {
  BASE_PRICE_1200, builtinSeller, DEFAULT_4000_TIERS, DEFAULT_SELLER_ID, formatTierBreakdown,
  isAM, normalizeTiers, resolveTierPricing, shippingFor,
  type PackTier, type Seller, type SellerKit, type SellerPack, type TierBreakdownItem, type TierPricingResult
} from "@engine/refillPricing";

/** 已知套装的色数（豆仓默认主推 221 色；自定义卖家仍可手填其他色数）；套装每色 1200 颗。 */
export const KNOWN_KIT_COLORS = [221] as const;
export const MAX_SELLERS = 12;
export const MAX_PACKS = 5;
export const MAX_KITS = 6;

/** 卖家被删除的记录：删除时间 at。之后没有比它更新的编辑，这个卖家就保持已删除。 */
export type SellerTomb = { id: string; at: number };
/** 墓碑保留多久、最多几条；过期后旧设备再同步回来的同 id 卖家会重新出现，这是可接受的代价。 */
export const TOMB_KEEP_DAYS = 60;
export const MAX_TOMBS = 40;

export function normalizeTombs(raw: unknown): SellerTomb[] {
  const best = new Map<string, number>();
  for (const t of Array.isArray(raw) ? raw : []) {
    const id = typeof (t as SellerTomb)?.id === "string" ? (t as SellerTomb).id : "";
    const at = Number((t as SellerTomb)?.at);
    if (!id || !Number.isFinite(at) || at <= 0) continue;
    best.set(id, Math.max(best.get(id) ?? 0, at));
  }
  return [...best].map(([id, at]) => ({ id, at })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function pruneTombs(tombs: SellerTomb[], now: number): SellerTomb[] {
  return tombs.filter((t) => now - t.at <= TOMB_KEEP_DAYS * 86_400_000).sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)).slice(0, MAX_TOMBS).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** 内置卖家改用别的 1200 颗装单价（保持 prefs.price1200 有效）。 */
export function withPrice1200(seller: Seller, price1200: number): Seller {
  if (!seller.builtin) return seller;
  return { ...seller, packs: seller.packs.map((p) => (p.id === "p1200" ? { ...p, price: price1200 } : p)) };
}

/** 把任意存储内容整理成合法卖家；不合法返回 null（同步来的脏数据不会让页面崩）。 */
export function normalizeSeller(raw: unknown): Seller | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id && r.id !== DEFAULT_SELLER_ID ? r.id.slice(0, 40) : "";
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 30) : "";
  if (!id || !name) return null;
  const packs: SellerPack[] = [];
  for (const p of Array.isArray(r.packs) ? r.packs : []) {
    if (!p || typeof p !== "object" || packs.length >= MAX_PACKS) continue;
    const beads = Math.round(num((p as SellerPack).beads));
    const price = money(num((p as SellerPack).price));
    if (!(beads >= 50 && beads <= 100000) || !(price > 0)) continue;
    const min = Math.round(num((p as SellerPack).minPacks, 0));
    const pid = typeof (p as SellerPack).id === "string" && (p as SellerPack).id ? (p as SellerPack).id.slice(0, 20) : `p${beads}`;
    const tiers = normalizeTiers((p as SellerPack).tiers);
    const stackable = (p as SellerPack).stackable === false ? false : undefined;
    packs.push({
      id: pid,
      beads,
      price,
      ...(min > 1 ? { minPacks: Math.min(min, 999) } : {}),
      ...((p as SellerPack).scope === "A-M" ? { scope: "A-M" as const } : {}),
      ...(tiers.length ? { tiers, ...(stackable === false ? { stackable: false } : {}) } : {})
    });
  }
  if (!packs.length) return null;
  const kits: SellerKit[] = [];
  for (const k of Array.isArray(r.kits) ? r.kits : []) {
    if (!k || typeof k !== "object" || kits.length >= MAX_KITS) continue;
    const colors = Math.round(num((k as SellerKit).colors));
    const price = money(num((k as SellerKit).price));
    if (!(colors >= 1 && colors <= 500) || !(price > 0)) continue;
    const kid = typeof (k as SellerKit).id === "string" && (k as SellerKit).id ? (k as SellerKit).id.slice(0, 20) : `k${kits.length + 1}`;
    kits.push({ id: kid, colors, price });
  }
  const shipping = Math.max(0, money(num(r.shipping, 0)));
  const free = num(r.freeShipping);
  const note = typeof r.note === "string" ? r.note.trim().slice(0, 200) : "";
  const stamp = num(r.updatedAt);
  return {
    id, name, packs, kits, shipping,
    ...(note ? { note } : {}),
    ...(free > 0 ? { freeShipping: money(free) } : {}),
    ...(stamp > 0 ? { updatedAt: stamp } : {})
  };
}

/** 保存前的检查，返回给用户看的一句话；通过返回 null。 */
export function validateSeller(seller: Seller): string | null {
  if (!seller.name.trim()) return "请填写卖家名称";
  if (!seller.packs.length) return "至少要有一种单色包";
  const sizes = new Set<number>();
  for (const p of seller.packs) {
    if (!(p.beads >= 50) || !Number.isFinite(p.beads)) return "单色包颗数至少 50";
    if (!(p.price > 0) || !Number.isFinite(p.price)) return "单色包价格要大于 0";
    if (p.minPacks != null && !(p.minPacks >= 1)) return "最少包数要大于 0";
    if (p.tiers) {
      const seenTiers = new Set<number>();
      for (const t of p.tiers) {
        if (!(t.packs >= 1) || !Number.isFinite(t.packs)) return "阶梯套餐包数要大于 0";
        if (!(t.price > 0) || !Number.isFinite(t.price)) return "阶梯套餐价格要大于 0";
        if (seenTiers.has(t.packs)) return `阶梯档位 ${t.packs} 包重复了`;
        seenTiers.add(t.packs);
      }
    }
    if (sizes.has(p.beads)) return `${p.beads} 颗的包重复了`;
    sizes.add(p.beads);
  }
  for (const k of seller.kits) {
    if (!(k.colors >= 1) || !(k.price > 0)) return "套装的色数和价格要大于 0";
  }
  if (!(seller.shipping >= 0) || !Number.isFinite(seller.shipping)) return "运费不能为负";
  if (seller.freeShipping != null && !(seller.freeShipping > 0)) return "包邮门槛要大于 0，不设请留空";
  return null;
}

type SellerFields = Pick<SharedPrefs, "sellers" | "sellerId" | "sellerDefaultHidden" | "sellersDeleted">;

/** 偏好里的自定义卖家（已清洗、去重、限量）。 */
export function customSellers(prefs: SellerFields | null | undefined): Seller[] {
  const seen = new Set<string>();
  const out: Seller[] = [];
  for (const raw of prefs?.sellers ?? []) {
    const s = normalizeSeller(raw);
    if (!s || seen.has(s.id) || out.length >= MAX_SELLERS) continue;
    seen.add(s.id);
    out.push(s);
  }
  return out;
}

/** 列表里能看到、能选的卖家：默认卖家（没被隐藏，或没有别的卖家时）+ 自定义卖家。 */
export function listSellers(prefs: (SellerFields & { price1200?: number }) | null | undefined): Seller[] {
  const custom = customSellers(prefs);
  const builtin = builtinSeller(prefs?.price1200 === 1.5 ? 1.5 : BASE_PRICE_1200);
  return prefs?.sellerDefaultHidden && custom.length ? custom : [builtin, ...custom];
}

/** 当前选中的卖家；没选、选中的已被删除或隐藏时回到第一个可见卖家。 */
export function currentSeller(prefs: (SellerFields & { price1200?: number }) | null | undefined): Seller {
  const all = listSellers(prefs);
  return all.find((s) => s.id === prefs?.sellerId) ?? all[0];
}

/** 页面之外（成本函数的默认参数）取当前卖家：读本机最新的偏好快照。 */
export function activeSeller(): Seller {
  try { return currentSeller(getSnapshot().prefs); } catch { return builtinSeller(); }
}

export type SellerPatch = Partial<Pick<SharedPrefs, "sellers" | "sellerId" | "sellerDefaultHidden" | "sellersDeleted">>;

/** 写回偏好的字段；墓碑总是带上（没有就是 undefined，保存时会去掉这个键）。 */
function patchFor(prefs: SellerFields, customs: Seller[], sellerId: string | undefined, hidden: boolean | undefined, tombs: SellerTomb[] = normalizeTombs(prefs.sellersDeleted)): SellerPatch {
  return { sellers: customs, sellerId, sellerDefaultHidden: hidden && customs.length ? true : undefined, sellersDeleted: tombs.length ? tombs : undefined };
}

export function newSellerId(now = Date.now(), rand = Math.random()): string {
  return `s${now.toString(36)}${Math.floor(rand * 36 ** 4).toString(36).padStart(4, "0")}`;
}

/** 一个空白的新卖家草稿（带常见的一种包）。 */
export function blankSeller(id: string): Seller {
  return { id, name: "", packs: [{ id: "p1200", beads: 1200, price: 1.26 }], kits: [], shipping: 0 };
}

/** 复制：新 id，名字加“（副本）”；内置卖家复制出来的是可编辑的自定义卖家。 */
export function duplicateSeller(seller: Seller, id: string, now = Date.now()): Seller {
  const { builtin: _b, ...rest } = seller;
  return {
    ...rest,
    id,
    name: `${seller.name}（副本）`.slice(0, 30),
    packs: seller.packs.map((p) => ({ ...p, ...(p.tiers ? { tiers: p.tiers.map((t) => ({ ...t })) } : {}) })),
    kits: seller.kits.map((k) => ({ ...k })),
    updatedAt: now
  };
}

/** 新增或更新一个自定义卖家，并返回要写回偏好的字段。 */
export function upsertSeller(prefs: SellerFields, seller: Seller, now = Date.now(), select = false): SellerPatch {
  const clean = normalizeSeller({ ...seller, updatedAt: now });
  const customs = customSellers(prefs);
  if (!clean) return patchFor(prefs, customs, prefs.sellerId, prefs.sellerDefaultHidden);
  const i = customs.findIndex((s) => s.id === clean.id);
  if (i >= 0) customs[i] = clean;
  else if (customs.length < MAX_SELLERS) customs.push(clean);
  return patchFor(prefs, customs, select ? clean.id : prefs.sellerId, prefs.sellerDefaultHidden, normalizeTombs(prefs.sellersDeleted).filter((t) => t.id !== clean.id));
}

/** 删除自定义卖家（内置不可删）；删掉当前选中的就回到默认。 */
export function removeSeller(prefs: SellerFields, id: string, now = Date.now()): SellerPatch {
  const before = customSellers(prefs);
  const customs = before.filter((s) => s.id !== id);
  // 记一个墓碑，另一台设备同步到时才知道是“删除了”而不是“没有这个卖家”
  const tombs = before.length === customs.length ? normalizeTombs(prefs.sellersDeleted) : [...normalizeTombs(prefs.sellersDeleted).filter((t) => t.id !== id), { id, at: Math.max(now, (before.find((s) => s.id === id)?.updatedAt ?? 0) + 1) }];
  return patchFor(prefs, customs, prefs.sellerId === id ? undefined : prefs.sellerId, prefs.sellerDefaultHidden, pruneTombs(tombs, now));
}

export function selectSeller(prefs: SellerFields, id: string | undefined): SellerPatch {
  return patchFor(prefs, customSellers(prefs), id && id !== DEFAULT_SELLER_ID ? id : undefined, prefs.sellerDefaultHidden);
}

/** 隐藏 / 恢复内置默认卖家；隐藏时若当前选的是它，就改选第一个自定义卖家。 */
export function setDefaultHidden(prefs: SellerFields, hidden: boolean): SellerPatch {
  const customs = customSellers(prefs);
  if (hidden && !customs.length) return patchFor(prefs, customs, prefs.sellerId, false);
  const sellerId = hidden && (!prefs.sellerId || prefs.sellerId === DEFAULT_SELLER_ID) ? customs[0].id : prefs.sellerId;
  return patchFor(prefs, customs, sellerId, hidden);
}

/** 恢复默认：显示内置卖家并选中它（自定义卖家保留）。 */
export function resetToDefaultSeller(prefs: SellerFields): SellerPatch {
  return patchFor(prefs, customSellers(prefs), undefined, false);
}

/** 还差多少元免运费；已免或没有门槛返回 0。 */
export function freeShippingGap(seller: Pick<Seller, "shipping" | "freeShipping">, goods: number): number {
  if (!(goods > 0) || !(seller.shipping > 0) || seller.freeShipping == null) return 0;
  return Math.max(0, Math.round((seller.freeShipping - goods) * 100) / 100);
}

// ---------- 入库记卖家 ----------

/** 找不到卖家（已删除 / 别的设备上的）时显示的名字。 */
export const GONE_SELLER_LABEL = "已删除的卖家";
export const UNRECORDED_SELLER_LABEL = "未记录卖家";

/** 卖家 id → 名字（包含默认卖家，即使被隐藏也认得）。 */
export function sellerNameMap(prefs: (SellerFields & { price1200?: number }) | null | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  const builtin = builtinSeller(prefs?.price1200 === 1.5 ? 1.5 : BASE_PRICE_1200);
  map[builtin.id] = builtin.name;
  for (const s of customSellers(prefs)) map[s.id] = s.name;
  return map;
}

/**
 * 单色入库默认选哪个卖家：最近一次记过卖家的入库（卖家还在才算）；没有就用偏好里明确选过的卖家；都没有就不记。
 * 不会因为“默认卖家排第一”就替用户记上。
 */
export function defaultSellerId(
  prefs: (SellerFields & { price1200?: number }) | null | undefined,
  txns: Array<{ kind: string; delta: number; sellerId?: string; deleted?: boolean; at: number }>
): string {
  const alive = new Set(listSellers(prefs).map((s) => s.id));
  let best: { at: number; id: string } | null = null;
  for (const t of txns) {
    if (t.deleted || t.kind !== "purchase" || !(t.delta > 0) || !t.sellerId || !alive.has(t.sellerId)) continue;
    if (!best || t.at > best.at) best = { at: t.at, id: t.sellerId };
  }
  if (best) return best.id;
  return prefs?.sellerId && alive.has(prefs.sellerId) ? prefs.sellerId : "";
}
