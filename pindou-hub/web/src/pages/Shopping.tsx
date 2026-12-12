// 焦点：建议购买清单——能直接复制去下单，买回来后一键入库。
// 2026-11-06：增加净需求 / 含损耗 / 整包 / 真实报价成本，并支持从采购方案页带入每色购买量。
import { useEffect, useMemo, useRef, useState } from "react";
import { Bead, Icon, Sheet, fmt, toast, DiffNumber, prefersReducedMotion, useRoute } from "../components/ui";
import { useData, putRecords } from "../lib/db";
import { countsToCsv, demandByCode, isActive, shoppingList, stockByCode, stockWithTransit, withLoss as applyLoss, type ShoppingRow } from "../lib/inventory";
import { colorOf } from "../lib/palette";
import { totalOf } from "../lib/model";
import { OrdersSection } from "../components/orders/OrdersSection";
import { cancelOne, recordPlacedOrderDetail, useTransit } from "../components/orders/store";
import { TransitNote } from "../components/orders/TransitNote";
import { isOpen, statusOf, subtractTransit } from "../lib/orders";
import { currentSeller, defaultSellerId, withPrice1200 } from "../lib/sellers";
import { excludeForTag } from "../lib/stockview";
import { commitPurchase } from "../components/stock/actions";
import { SellerPick } from "../components/stock/SellerPick";
import { CodeSheet } from "../components/stock/CodeSheet";
import { FastMoversBar } from "../components/stock/FastMoversBar";
import { normalizePrice1200, price1200Of } from "../lib/forecast";
import { analyzeFastMovers } from "../lib/fastMovers";
import { optimizeTierBundle, type BundleAllocationItem } from "@engine/bundleOptimizer";
import {
  buildCompleteCopyText,
  buildScopeTierBundle,
  customerServiceRowsFromPlan,
  formatCustomerServiceText,
  orderItemsFromCustomerServiceRows,
  reconcileAppliedAfterReceipt,
  withCustomerServicePackSize
} from "../lib/shoppingExport";
import { PriceNote } from "../components/stock/PriceNote";
import { allocatePrices, parseFen } from "../lib/pricing";
import { quoteManualPacks } from "../lib/manualPackQuote";
import { copyText, downloadText } from "../components/stock/download";
import {
  applyPlanToEdits, buildPurchasePlans, estimateCostForRows, formatMoney, formatPackLines, formatPacks, formatPlanPacks, mergePackLines, optimizePacks,
  planAppCurrent, planFromBundleOption, planPackLines, shipNote, type PackLine, type PurchasePlan, type PurchasePlanItem
} from "../lib/purchase";
import { availableDefaultPackSizes, availablePackSizes, packCountOfRow, packLinesText, packSizeFor } from "../lib/packRounding";
import { SubstitutePanel } from "../components/shopping/SubstitutePanel";
import { BundleTierPanel } from "../components/shopping/BundleTierPanel";
import { CustomerServiceBox } from "../components/shopping/CustomerServiceBox";
import { loadAccepted, planSubstitutes, saveAccepted, validAccepted, type SubstituteSuggestion } from "../lib/substitute";
import "./Shopping.css";

type DisplayShoppingRow = ShoppingRow & {
  bundleItem?: BundleAllocationItem;
  isStockupOnly?: boolean;
};

function formatLossInput(rate: number): string {
  return String(Number((Math.max(0, rate) * 100).toPrecision(12)));
}

function parseHorizon(raw: string | null): 1 | 2 | 3 {
  if (raw === "1") return 1;
  if (raw === "2") return 2;
  return 3;
}

function packLinesOfAlloc(alloc: BundleAllocationItem, avgPack4000Price: number, smallPackPrice: number): PackLine[] {
  const ls: PackLine[] = [];
  if (alloc.packs4000 > 0) ls.push({ id: "p4000", beads: alloc.bigBeadsPerPack, price: avgPack4000Price, n: alloc.packs4000 });
  if (alloc.smallLines?.length) {
    for (const s of alloc.smallLines) ls.push({ id: s.id, beads: s.beads, price: s.price, n: s.n });
  } else if (alloc.packsSmall > 0) {
    ls.push({ id: "p1200", beads: alloc.smallBeadsPerPack, price: smallPackPrice, n: alloc.packsSmall });
  }
  return ls;
}

export default function Shopping() {
  const data = useData();
  const active = useMemo(() => data.patterns.filter(isActive), [data.patterns]);
  const route = useRoute();
  const [onlyTag, setOnlyTag] = useState(route.query.get("tag") ?? "");
  const [onlyVerified, setOnlyVerified] = useState(route.query.get("verified") === "1");
  const [manual, setManual] = useState<Set<string>>(new Set());
  const [planCleared, setPlanCleared] = useState(false);
  const [applied, setApplied] = useState<PurchasePlan | null>(null);
  const [includeLow, setIncludeLow] = useState(route.query.get("low") !== "0");
  const [bundleHorizon, setBundleHorizon] = useState<1 | 2 | 3>(() => parseHorizon(route.query.get("h")));
  useEffect(() => {
    setOnlyTag(route.query.get("tag") ?? "");
    setOnlyVerified(route.query.get("verified") === "1");
    if (route.query.has("low")) setIncludeLow(route.query.get("low") !== "0");
    if (route.query.has("h")) setBundleHorizon(parseHorizon(route.query.get("h")));
    setPlanCleared(false);
  }, [route.query]);

  const scoped = useMemo(() => active.filter((p) => !onlyVerified || p.verifiedAt != null), [active, onlyVerified]);
  const tagsInPlan = useMemo(() => Array.from(new Set(scoped.flatMap((p) => p.tags))).sort(), [scoped]);
  // “只算某个标签”：不带该标签的计划图纸一律不计入；手动勾选在其基础上微调
  const excluded = useMemo(() => (onlyTag ? new Set([...excludeForTag(scoped, onlyTag), ...manual]) : manual), [scoped, onlyTag, manual]);
  const [loss, setLoss] = useState(() => formatLossInput(data.prefs.lossRate));
  const [lossEdited, setLossEdited] = useState(false);
  useEffect(() => {
    if (!lossEdited) setLoss(formatLossInput(data.prefs.lossRate));
  }, [data.prefs.lossRate, lossEdited]);
  const [pack, setPack] = useState(String(data.prefs.packSize));
  const [packMode, setPackMode] = useState<"auto" | "fixed">(data.prefs.packMode === "fixed" ? "fixed" : "auto");
  const [packSizes, setPackSizes] = useState<Record<string, number>>(() => ({ ...(data.prefs.packSizes ?? {}) }));
  const [mode, setMode] = useState<"pack" | "net">("pack");
  const [patQuery, setPatQuery] = useState("");
  const [showAllPats, setShowAllPats] = useState(false);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [pickedTier, setPickedTier] = useState<number | null | "auto">("auto");
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [receive, setReceive] = useState(false);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [kept, setKept] = useState(0);
  const placingOrder = useRef(false);
  const prefsRef = useRef(data.prefs);
  prefsRef.current = data.prefs;
  // 在途订单：从缺口里扣掉“已在路上”的，避免重复买；开关只影响这台设备的显示
  const { orders, live, transit, transitTotal, subtract, pickSubtract } = useTransit();
  // 从总览的“在途订单”卡片进来（?orders=1）：滚到订单区
  const wantOrders = route.query.get("orders") === "1";
  useEffect(() => {
    if (!wantOrders || !data.ready) return;
    const t = window.setTimeout(() => document.querySelector("[data-orders-section]")?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" }), 150);
    return () => window.clearTimeout(t);
  }, [wantOrders, data.ready]);
  useEffect(() => {
    if (!kept) return;
    const t = window.setTimeout(() => setKept(0), 8000);
    return () => window.clearTimeout(t);
  }, [kept]);

  const effectiveLossRate = lossEdited ? Math.max(0, Number(loss) || 0) / 100 : Math.max(0, data.prefs.lossRate);
  const selectedSeller = useMemo(() => currentSeller(data.prefs), [data.prefs]);
  const fixedPackOptions = useMemo(() => availableDefaultPackSizes(selectedSeller), [selectedSeller]);
  const requestedPack = Math.max(1, Math.round(Number(pack)) || 0);
  const fixedPack = fixedPackOptions.includes(requestedPack) ? requestedPack : (fixedPackOptions[0] ?? 1200);
  const validPackSizes = useMemo(() => Object.fromEntries(Object.entries(packSizes).flatMap(([code, size]) => {
    const rounded = Math.max(1, Math.round(size));
    return availablePackSizes(code, selectedSeller).includes(rounded) ? [[code, rounded]] : [];
  })), [packSizes, selectedSeller]);
  const prefs = useMemo(() => ({ ...data.prefs, lossRate: effectiveLossRate, packSize: fixedPack, packMode }), [data.prefs, effectiveLossRate, fixedPack, packMode]);
  // 1200 颗装单价：链接上的 p1200 优先（旧链接继续有效）；没有就用偏好里记住的单价，
  // 这样采购页、采购清单、补货预告三处的金额一致
  const p1200Param = route.query.get("p1200");
  const p1200 = p1200Param != null ? normalizePrice1200(p1200Param) : price1200Of(data.prefs);
  // 当前卖家：行成本、整单成本、运费、方案都按它的报价算，和采购方案页一致（默认卖家的数字不变）
  const seller = useMemo(() => withPrice1200(selectedSeller, p1200), [selectedSeller, p1200]);
  const inventoryReady = !!data.prefs.inventoryStartedAt || data.txns.some((t) => !t.deleted);
  const stock = useMemo(() => stockByCode(data.txns), [data.txns]);
  const fastMovers = useMemo(() => analyzeFastMovers(data.patterns, data.txns, stock), [data.patterns, data.txns, stock]);
  const demand = useMemo(() => demandByCode(data.patterns, (p) => isActive(p) && (!onlyVerified || !!p.verifiedAt) && !excluded.has(p.id)), [data.patterns, onlyVerified, excluded]);
  const need = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [code, n] of Object.entries(demand)) out[code] = applyLoss(n, prefs.lossRate);
    return out;
  }, [demand, prefs.lossRate]);
  // 自动搭配时这里是该色号最小的一包（1200 颗）；固定规格 / 逐色覆盖时是用户设的数
  const packOf = (code: string) => packSizeFor(code, { ...prefs, packSizes: validPackSizes }, seller);
  // 与采购方案页统一口径：库存尚未录入时无法判断“拼完剩不足 200 颗”，只按纯净缺口算
  const effectiveIncludeLow = includeLow && inventoryReady;
  // 把在途数量当作“已经到手”的库存来算缺口；表格里“库存”仍显示真实库存
  const stockPlus = useMemo(() => stockWithTransit(stock, transit, subtract), [stock, transit, subtract]);
  const buildRows = (stockMap: Record<string, number>) => shoppingList(stockMap, demand, { ...prefs, packSizes: validPackSizes }, effectiveIncludeLow, seller).map((row): ShoppingRow => {
    const real = { ...row, stock: stock[row.code] ?? 0 };
    if (mode === "net") {
      const { packLines: _packs, ...plain } = real;
      return row.shortfall > 0 ? { ...plain, buy: effectiveIncludeLow ? row.effectiveNeed : row.shortfall } : plain;
    }
    return real;
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => buildRows(stockPlus), [stockPlus, stock, demand, prefs, effectiveIncludeLow, mode, validPackSizes, seller]);
  // 在途订单实际抵掉了多少缺口（按“不扣在途”的清单算，开关开不开数字都一样）
  const transitCovered = useMemo(() => {
    if (!transitTotal) return 0;
    const gap: Record<string, number> = {};
    for (const r of shoppingList(stock, demand, prefs, effectiveIncludeLow, seller)) if (r.shortfall > 0) gap[r.code] = r.shortfall;
    return subtractTransit(gap, transit).coveredTotal;
  }, [transitTotal, transit, stock, demand, prefs, effectiveIncludeLow, seller]);
  const qtyOf = (code: string, buy: number) => edits[code] ?? buy;
  // 少量缺口用手上的相近色代替：只是不在这张清单里买，不改任何图纸；采用记录存在本机
  const [accepted, setAccepted] = useState<Record<string, string>>(() => loadAccepted());
  const subPlan = useMemo(() => {
    if (applied) return { suggestions: [] as SubstituteSuggestion[], packsSaved: 0, beadsSaved: 0 };
    const spare: Record<string, number> = {};
    for (const [code, have] of Object.entries(stock)) {
      // 替代色可用余量必须扣掉自身安全底线，避免拆东墙补西墙把替代色用到低于 200 颗
      const reserve = effectiveIncludeLow ? (prefs.minStock[code] ?? prefs.lowStock) : 0;
      const avail = have - (need[code] ?? 0) - reserve;
      if (avail > 0) spare[code] = avail;
    }
    const shortfalls = rows.filter((r) => r.reason === "shortfall" || r.reason === "shortfall+floor").map((r) => ({ code: r.code, shortfall: r.shortfall, pack: packOf(r.code) }));
    return planSubstitutes({ shortfalls, spare, locked: accepted });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied, stock, need, rows, accepted, validPackSizes, prefs.packSize, prefs.packMode, prefs.lowStock, prefs.minStock, effectiveIncludeLow, seller]);
  const subOf = useMemo(() => validAccepted(subPlan), [subPlan]);
  const effectiveStock = useMemo(
    () => (inventoryReady || (subtract && transitTotal > 0) ? stockPlus : {}),
    [inventoryReady, subtract, transitTotal, stockPlus]
  );
  // 跨色精确 DP 阶梯套餐凑档（与采购方案页共用 buildScopeTierBundle）；
  // 清单自身实时凑档尊重用户已接受的相近色替代与逐色包装覆盖。
  const bundle = useMemo(() => {
    if (mode !== "pack" || packMode !== "auto") {
      return optimizeTierBundle([], seller, { horizonMonths: bundleHorizon, thinRates: fastMovers.thin });
    }
    const excludeCodes = new Set<string>([...Object.keys(subOf), ...Object.keys(validPackSizes)]);
    return buildScopeTierBundle({
      demand,
      stock: effectiveStock,
      lossRate: prefs.lossRate,
      includeLowStock: effectiveIncludeLow,
      floor: prefs.lowStock,
      minStock: prefs.minStock,
      fastMovers,
      seller,
      horizonMonths: bundleHorizon,
      excludeCodes
    }).bundle;
  }, [mode, packMode, subOf, validPackSizes, demand, effectiveStock, prefs.lossRate, effectiveIncludeLow, prefs.lowStock, prefs.minStock, fastMovers, seller, bundleHorizon]);

  const hasManualEdits = Object.keys(edits).length > 0;
  const activeBundle = useMemo(() => {
    if (!bundle.enabled || applied || hasManualEdits || mode !== "pack" || packMode !== "auto" || pickedTier === null) return null;
    if (pickedTier === "auto") return bundle.recommended;
    return bundle.options.find((o) => o.packs4000 === pickedTier) ?? bundle.recommended;
  }, [bundle, applied, hasManualEdits, mode, packMode, pickedTier]);

  const activeBundleByCode = useMemo(
    () => new Map<string, BundleAllocationItem>((activeBundle?.items ?? []).map((it) => [it.code, it])),
    [activeBundle]
  );

  // 单一真相源：把凑档方案 / 已应用的外部方案（含囤货色） / 手动保留的囤货色统一合成表格展示行
  const displayRows: DisplayShoppingRow[] = useMemo(() => {
    const existing = new Set(rows.map((r) => r.code));
    const makeStockupRow = (code: string, qty: number, lines?: PackLine[], bundleItem?: BundleAllocationItem): DisplayShoppingRow => {
      const needQty = demand[code] ?? 0;
      const needLoss = need[code] ?? 0;
      const realStock = stock[code] ?? 0;
      return {
        code,
        need: needQty,
        needWithLoss: needLoss,
        stock: realStock,
        shortfall: 0,
        afterPlan: Math.max(0, stockPlus[code] ?? 0) - needLoss,
        floorGap: 0,
        effectiveNeed: 0,
        buy: qty,
        reason: "low",
        ...(lines ? { packLines: lines } : {}),
        ...(bundleItem ? { bundleItem } : {}),
        isStockupOnly: true
      };
    };

    if (applied) {
      const mapped: DisplayShoppingRow[] = [...rows];
      for (const item of applied.items) {
        if (existing.has(item.code) || !(item.totalBeads > 0)) continue;
        mapped.push(makeStockupRow(item.code, item.totalBeads, item.lines));
        existing.add(item.code);
      }
      return mapped;
    }

    if (activeBundle) {
      const mapped: DisplayShoppingRow[] = rows.map((r) => {
        if (validPackSizes[r.code] != null) return r;
        const alloc = activeBundleByCode.get(r.code);
        if (!alloc) return r;
        const packLines = packLinesOfAlloc(alloc, activeBundle.avgPack4000Price, bundle.smallPackPrice);
        return { ...r, buy: alloc.beads, packLines, bundleItem: alloc };
      });
      for (const alloc of activeBundle.items) {
        if (existing.has(alloc.code) || alloc.beads <= 0) continue;
        const packLines = packLinesOfAlloc(alloc, activeBundle.avgPack4000Price, bundle.smallPackPrice);
        mapped.push(makeStockupRow(alloc.code, alloc.beads, packLines, alloc));
        existing.add(alloc.code);
      }
      return mapped;
    }

    // 手动改量时保留 edits 里已存在的囤货色号，防止编辑任意一行后囤货行突然消失
    const mapped: DisplayShoppingRow[] = [...rows];
    for (const [code, qty] of Object.entries(edits)) {
      if (existing.has(code) || !(qty > 0)) continue;
      mapped.push(makeStockupRow(code, qty));
      existing.add(code);
    }
    return mapped;
  }, [applied, activeBundle, activeBundleByCode, rows, validPackSizes, bundle.smallPackPrice, demand, need, stock, stockPlus, edits]);

  const liveRows = displayRows.filter((r) => !subOf[r.code]);
  const setSub = (next: Record<string, string>) => { setAccepted(next); saveAccepted(next); };
  const acceptSub = (s: SubstituteSuggestion) => setSub({ ...accepted, [s.code]: s.to });
  const acceptAllSubs = () => setSub({ ...accepted, ...Object.fromEntries(subPlan.suggestions.map((s) => [s.code, s.to])) });
  const undoSub = (code: string) => { const next = { ...accepted }; delete next[code]; setSub(next); };
  const items = liveRows.map((r) => ({ code: r.code, qty: qtyOf(r.code, r.buy) })).filter((r) => r.qty > 0);
  const net = totalOf(demand);
  const withLoss = totalOf(need);
  const colorCount = Object.keys(demand).filter((code) => (demand[code] ?? 0) > 0).length;
  // 应用方案后，套装价不能按“每色单买”重算；只有用户改过数量才回退到逐色报价。
  const planItems = applied?.items.filter((item) => item.totalBeads > 0) ?? [];
  const planUnchanged = !!applied && (!applied.sellerId || applied.sellerId === seller.id) && planItems.every((item) => (edits[item.code] ?? 0) === item.totalBeads);
  const planCodes = new Set(planItems.map((item) => item.code));
  const planItemByCode = useMemo(() => new Map<string, PurchasePlanItem>((applied?.items ?? []).map((item) => [item.code, item] as const)), [applied]);
  const explicitPackFor = (code: string) => seller.builtin && mode === "pack" && !planUnchanged &&
    (packMode === "fixed" || validPackSizes[code] != null) ? packOf(code) : undefined;
  const extraCost = planUnchanged ? estimateCostForRows(items.filter((item) => !planCodes.has(item.code)), p1200, seller) : null;
  const overrideItems = useMemo(
    () => (activeBundle ? items.filter((it) => validPackSizes[it.code] != null) : []),
    [activeBundle, items, validPackSizes]
  );
  const overrideCost = useMemo(
    () => (overrideItems.length && !seller.builtin ? estimateCostForRows(overrideItems, p1200, seller) : null),
    [overrideItems, p1200, seller]
  );
  // cost.cost 是商品金额（不含运费）；运费按卖家的门槛另算，grand 才是要付的总数
  const activeBundleLines: PackLine[] = useMemo(() => {
    if (!activeBundle) return [];
    const bigLines: PackLine[] =
      activeBundle.packs4000 > 0
        ? [{ id: "p4000", beads: bundle.bigBeads, price: activeBundle.avgPack4000Price, n: activeBundle.packs4000 }]
        : [];
    const smallLines: PackLine[] = [];
    for (const it of activeBundle.items) {
      if (it.smallLines?.length) {
        for (const s of it.smallLines) smallLines.push({ id: s.id, beads: s.beads, price: s.price, n: s.n });
      } else if (it.packsSmall > 0) {
        smallLines.push({ id: "p1200", beads: it.smallBeadsPerPack, price: bundle.smallPackPrice, n: it.packsSmall });
      }
    }
    return mergePackLines(bigLines, smallLines);
  }, [activeBundle, bundle.bigBeads, bundle.smallPackPrice]);
  const fallbackEst = !planUnchanged && !activeBundle
    ? estimateCostForRows(items.filter((it) => explicitPackFor(it.code) == null), p1200, seller)
    : null;
  const cost = planUnchanged && applied && extraCost
    ? { cost: Math.round(((applied.goodsCost ?? applied.totalCost) + extraCost.cost) * 100) / 100, beads: applied.totalBeads + extraCost.beads, lines: mergePackLines(planPackLines(applied), extraCost.lines), tierLabel: applied.tierSummary?.tierLabel }
    : activeBundle
      ? {
          cost: Math.round((activeBundle.totalCost + (overrideCost?.cost ?? 0)) * 100) / 100,
          beads: activeBundle.totalBeads + (overrideCost?.beads ?? 0),
          lines: overrideCost ? mergePackLines(activeBundleLines, overrideCost.lines) : activeBundleLines,
          tierLabel: activeBundle.packs4000 > 0 ? activeBundle.tierLabel : undefined
        }
      : fallbackEst!;
  // 套装方案下，逐行成本只显示“补充包”部分；套装价已经计入顶部方案成本。
  const showPackCol = mode === "pack" && !planUnchanged;
  // 逐行包装与分摊成本严格取自与顶部整单报价同一份结果，避免“行显示 1×4000、顶按 4×1200 报价”的两张皮
  const rowCost = (code: string, qty: number) => {
    const explicitPack = explicitPackFor(code);
    if (explicitPack != null) {
      // 单价在整单包数确定后分摊；这里先保留用户指定的规格。
      return { cost: 0, lines: [{ id: `p${explicitPack}`, beads: explicitPack, price: 0, n: Math.ceil(qty / explicitPack) }] };
    }
    if (planUnchanged) {
      const item = planItemByCode.get(code);
      if (item) return { cost: item.singlesCost, lines: item.lines ?? [] };
      const extraRow = extraCost?.byCode[code];
      if (extraRow) return extraRow;
    }
    if (activeBundle) {
      if (validPackSizes[code] != null && overrideCost?.byCode[code]) return overrideCost.byCode[code];
      const alloc = activeBundleByCode.get(code);
      if (alloc && qty === alloc.beads) {
        return { cost: alloc.estCost, lines: packLinesOfAlloc(alloc, activeBundle.avgPack4000Price, bundle.smallPackPrice) };
      }
    }
    const fromWhole = fallbackEst?.byCode[code];
    if (fromWhole) return fromWhole;
    return optimizePacks(qty, code, p1200, { seller });
  };
  // 当前卖家没有可用的包、又不在方案里的色号：成本算不出来，要提醒，不能当 ¥0
  const unfulfilled = mode === "net"
    ? []
    : items.filter((it) => !planCodes.has(it.code) || !planUnchanged).filter((it) => !rowCost(it.code, it.qty).lines.length).map((it) => it.code);
  const rowByCode = new Map(liveRows.map((row) => [row.code, row] as const));
  // 发给客服的一句话下单文案：严格与表格当前展示的实际下单规格同源。
  // 固定规格和逐色覆盖已在清单数量中向上取整，不能再拿卖家报价包装重算。
  const customerServiceRowForItem = (it: { code: string; qty: number }) => {
    const row = { ...it, lines: [] };
    if (mode === "net") return row;
    if (packMode === "fixed" || validPackSizes[it.code] != null) return withCustomerServicePackSize(row, packOf(it.code));
    const lines = rowCost(it.code, it.qty).lines;
    // 卖家无适用规格时按手填数量或真实缺口询价。
    const qty = lines.length ? it.qty : edits[it.code] ?? rowByCode.get(it.code)?.effectiveNeed ?? it.qty;
    return { code: it.code, qty, lines };
  };
  // 已应用方案直接复用采购方案页的逐色转换，套装余缺和在途数量在两页同源。
  const csRows = planUnchanged && applied
    ? [
        ...customerServiceRowsFromPlan(applied),
        ...items.filter((it) => !planItemByCode.has(it.code)).map(customerServiceRowForItem)
      ]
    : items.map(customerServiceRowForItem);
  const csSummary = formatCustomerServiceText(csRows, {
    setOfferName: planUnchanged && applied?.setOffer ? applied.setOffer.name : undefined,
    fallbackLabel: mode === "net" ? "按颗数" : undefined
  });
  // 固定规格或逐色指定时，按客服文案的实际包数计整单阶梯价。
  const manualQuote = seller.builtin && mode === "pack" && !planUnchanged &&
    (packMode === "fixed" || items.some((it) => validPackSizes[it.code] != null))
    ? quoteManualPacks({
        seller,
        packs4000: csSummary.groups.find((g) => g.beads === 4000)?.totalPacks ?? 0,
        packs1200: csSummary.groups.find((g) => g.beads === 1200)?.totalPacks ?? 0
      })
    : null;
  const priceKnown = !manualQuote || manualQuote.goodsCost != null;
  const ship = shipNote(seller, manualQuote ? manualQuote.goodsCost ?? 0 : cost.cost);
  const grand = ship.total;
  const pendingPrice = manualQuote && !priceKnown
    ? `4000 颗装共 ${manualQuote.packs4000} 包，当前包数没有套餐报价${manualQuote.nextOrderable4000 ? `，可凑到 ${manualQuote.nextOrderable4000.packs4000} 包` : ""}。` : "";
  // 客服文案和两个在途入口共用这份实际下单明细。套装内色号保留套装+补充包总颗数。
  const orderItems = orderItemsFromCustomerServiceRows(csRows);
  const total = orderItems.reduce((sum, item) => sum + item.qty, 0);
  const orderQty = new Map(orderItems.map((item) => [item.code, item.qty]));
  const purchasedBeads = planUnchanged && applied?.setOffer ? cost.beads : total;
  const surplus = liveRows.reduce((sum, row) => sum + Math.max(0, (orderQty.get(row.code) ?? 0) - row.effectiveNeed), 0);
  const actualLinesByCode = new Map(csRows.map((row) => [row.code, row.lines] as const));
  const displayedRowAmount = (code: string, quoted: number) => {
    if (!manualQuote) return quoted;
    const lines = actualLinesByCode.get(code) ?? [];
    if (lines.some((line) => line.beads === 4000) && !priceKnown) return null;
    const bigUnit = manualQuote.packs4000 ? (manualQuote.cost4000 ?? 0) / manualQuote.packs4000 : 0;
    const smallUnit = manualQuote.packs1200 ? manualQuote.cost1200 / manualQuote.packs1200 : 0;
    return lines.reduce((sum, line) => sum + line.n * (line.beads === 4000 ? bigUnit : smallUnit), 0);
  };
  const csSubtitle = planUnchanged && applied
    ? applied.name
    : manualQuote ? manualQuote.tierLabel : activeBundle && activeBundle.packs4000 > 0
      ? activeBundle.tierLabel
      : undefined;
  const subPending = subPlan.suggestions.filter((s) => !s.locked);
  const subSummary = (() => {
    const done = subPlan.suggestions.length - subPending.length;
    if (!subPending.length) return `已用手上的相近色代替 ${done} 个色号，它们不再出现在采购清单里。`;
    const pendingCodes = new Set(subPending.map((s) => s.code));
    // 用接受待选替代后重算的整单到手价计算真实差额，避免混用套餐前后口径
    const afterGoods = (() => {
      if (manualQuote) return 0;
      if (activeBundle && mode === "pack" && packMode === "auto") {
        const nextExclude = new Set<string>([...Object.keys(subOf), ...Object.keys(validPackSizes), ...pendingCodes]);
        const nextBundle = buildScopeTierBundle({
          demand,
          stock: effectiveStock,
          lossRate: prefs.lossRate,
          includeLowStock: effectiveIncludeLow,
          floor: prefs.lowStock,
          minStock: prefs.minStock,
          fastMovers,
          seller,
          horizonMonths: bundleHorizon,
          excludeCodes: nextExclude
        }).bundle;
        const pick = pickedTier === "auto" ? nextBundle.recommended : nextBundle.options.find((o) => o.packs4000 === pickedTier) ?? nextBundle.recommended;
        const ovCost = estimateCostForRows(overrideItems.filter((it) => !pendingCodes.has(it.code)), p1200, seller).cost;
        return (pick?.totalCost ?? 0) + ovCost;
      }
      return estimateCostForRows(items.filter((it) => !pendingCodes.has(it.code)), p1200, seller).cost;
    })();
    const afterGrand = shipNote(seller, afterGoods).total;
    const money = manualQuote ? 0 : Math.max(0, grand - afterGrand);
    // 少买的包数和上面的金额同源：用这些行自己的取整结果（自动搭配时是真实的 4000 / 1200 包数）
    const rowByCode = new Map(displayRows.map((r) => [r.code, r] as const));
    const packs = subPending.reduce((n, s) => { const row = rowByCode.get(s.code); return n + (row ? packCountOfRow(row, { ...prefs, packSizes: validPackSizes }, seller) : s.packs); }, 0);
    const beads = subPending.reduce((n, s) => n + s.shortfall, 0);
    const saving = mode === "net" ? `少买 ${fmt(beads)} 颗` : `少买 ${packs} 包`;
    return `${subPending.length} 个色号只缺一点，用手上的相近色代替可以${saving}${money > 0.005 ? `，约省 ${formatMoney(money)}` : ""}${done ? `（另有 ${done} 个已采用）` : ""}。`;
  })();
  const unverifiedCount = useMemo(() => active.filter((p) => (!onlyVerified || p.verifiedAt != null) && !excluded.has(p.id) && p.verifiedAt == null).length, [active, onlyVerified, excluded]);
  const printedGaps = scoped.flatMap(p => {
    if (!p.statedTotal || excluded.has(p.id)) return [];
    const gap = p.statedTotal - totalOf(p.counts);
    return gap > 0 ? [{ pattern: p, gap }] : [];
  });
  const verifiedCount = useMemo(() => active.filter((p) => p.verifiedAt != null).length, [active]);
  const patMatches = useMemo(() => {
    const q = patQuery.trim().toLowerCase();
    return q ? active.filter((p) => p.name.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q))) : active;
  }, [active, patQuery]);
  const visiblePats = showAllPats || patMatches.length <= 12 ? patMatches : patMatches.slice(0, 12);
  // 分系列买 vs 一次买齐：同一色号在两个系列都出现时，分开买会各取整一次
  const splitHint = useMemo(() => {
    if (applied || tagsInPlan.length < 2 || Object.keys(stock).length) return null;
    const base = scoped.filter((p) => !manual.has(p.id));
    const costFor = (d: Record<string, number>) => estimateCostForRows(Object.entries(d).map(([code, n]) => ({ code, qty: applyLoss(n, prefs.lossRate) })), p1200, seller).cost;
    // 按“主标签”分组，保证每张图纸只算一次（多标签的图纸不会被重复计入）
    const groups = new Map<string, typeof base>();
    for (const p of base) {
      const key = p.tags[0] || "未分组";
      groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    const separate = [...groups.values()].reduce((sum, ps) => sum + costFor(demandByCode(ps)), 0);
    const together = costFor(demand);
    return separate > together + 0.01 ? { separate, together, extra: separate - together } : null;
  }, [applied, tagsInPlan, scoped, manual, prefs, stock, demand, p1200, seller]);

  // ?plan= 从采购方案页带入：与采购方案页共用 buildScopeTierBundle（不受本地逐色包装覆盖或替代排除影响），
  // 保证相同筛选与备货周期下重建出完全一致的档位和逐色分配。
  const planId = route.query.get("plan");
  const planScope = useMemo(() => {
    if (!planId) return null;
    return buildScopeTierBundle({
      demand,
      stock: effectiveStock,
      lossRate: prefs.lossRate,
      includeLowStock: effectiveIncludeLow,
      floor: prefs.lowStock,
      minStock: prefs.minStock,
      fastMovers,
      seller,
      horizonMonths: bundleHorizon
    });
  }, [planId, demand, effectiveStock, prefs.lossRate, effectiveIncludeLow, prefs.lowStock, prefs.minStock, fastMovers, seller, bundleHorizon]);
  const plans = useMemo(() => {
    if (!planId || !planScope) return [];
    const { planNeed, bundle: planBundle } = planScope;
    if (planId === "plan-app-current") return [planAppCurrent(planNeed, demand, p1200, seller)];
    const basePlans = buildPurchasePlans(planNeed, demand, p1200, "balanced", seller);
    if (planBundle.enabled) {
      for (const opt of planBundle.options) {
        basePlans.push(
          planFromBundleOption(opt, planNeed, demand, seller, {
            id: `plan-tier-${opt.packs4000}`,
            name: `性价比凑档（${opt.tierLabel}）`,
            note: opt.isRecommended ? planBundle.reason : `${opt.tierLabel} · 约 ¥${opt.yuanPerThousand.toFixed(2)}/千颗`
          })
        );
      }
    }
    return basePlans;
  }, [planId, planScope, demand, p1200, seller]);
  // 每个 planId 只应用一次：之后 plans 因勾选图纸等重算，不能覆盖用户手动改过的数量
  const appliedPlanId = useRef<string | null>(null);
  useEffect(() => {
    if (planCleared) { appliedPlanId.current = null; return; }
    if (!planId || !data.ready || appliedPlanId.current === planId) return;
    const plan = plans.find((p) => p.id === planId);
    appliedPlanId.current = planId;
    if (!plan) {
      toast("未找到对应的采购方案，已按当前清单重算");
      return;
    }
    setEdits(applyPlanToEdits(plan));
    setApplied(plan);
    setMode("pack");
  }, [planId, plans, planCleared, data.ready]);
  const resetEdits = () => { setEdits({}); setApplied(null); setPlanCleared(true); };
  // 改损耗率/默认包装只会重算“没手动改过”的行；手动填的数量是绝对值，可以原样保留。
  // 已应用的采购方案是按旧损耗算的整体，不再成立，仍然清除。
  const keepManualEdits = () => {
    if (applied) { resetEdits(); return; }
    setKept(Object.keys(edits).length);
  };

  // 买回来后：库存变了而从清单里消失的行，留 900ms 打上“已买到”再收起
  const [ghosts, setGhosts] = useState<Array<{ row: DisplayShoppingRow; at: number }>>([]);
  const [say, setSay] = useState("");
  const seen = useRef<{ rows: DisplayShoppingRow[]; stock: Record<string, number> }>({ rows: displayRows, stock });
  useEffect(() => {
    if (receive) return; // 入库抽屉开着时冻结清单，关掉后再播“已买到”
    const before = seen.current;
    seen.current = { rows: displayRows, stock };
    if (prefersReducedMotion()) return;
    const now = new Set(displayRows.map((r) => r.code));
    const gone = before.rows.map((r, at) => ({ row: r, at })).filter(({ row }) => !now.has(row.code) && (stock[row.code] ?? 0) > (before.stock[row.code] ?? 0));
    if (!gone.length) return;
    setGhosts(gone);
    setSay(`${gone.length} 个色号已买到，从清单里移除`);
    const t = window.setTimeout(() => setGhosts([]), 1000);
    return () => window.clearTimeout(t);
  }, [displayRows, stock, receive]);
  const view: Array<{ row: DisplayShoppingRow; done: boolean }> = (receive ? seen.current.rows : displayRows).map((row) => ({ row, done: false }));
  for (const g of ghosts) view.splice(Math.min(g.at, view.length), 0, { row: g.row, done: true });

  const toggle = (id: string) => setManual((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pickTag = (t: string) => { setOnlyTag(t); setManual(new Set()); setEdits({}); setApplied(null); setPlanCleared(true); };
  const toggleVerified = (on: boolean) => { setOnlyVerified(on); setManual(new Set()); setEdits({}); setApplied(null); setPlanCleared(true); };
  const handleReceived = (received: Array<{ code: string; qty: number }>, displayed: Array<{ code: string; qty: number }>) => {
    const next = reconcileAppliedAfterReceipt(applied, edits, received, displayed);
    setEdits(next.edits);
    setApplied(next.applied);
    if (next.clearedPlan) setPlanCleared(true);
  };
  const placeOrder = async () => {
    if (!orderItems.length || placingOrder.current) return;
    placingOrder.current = true;
    const prevApplied = applied;
    const prevEdits = edits;
    const prevPlanCleared = planCleared;
    try {
      const { id, refreshed } = await recordPlacedOrderDetail({ items: orderItems, planId: applied?.id, cost: priceKnown ? grand : undefined, seller: seller.builtin ? undefined : seller.name, sellerId: seller.id });
      if (id && (prevApplied || Object.keys(prevEdits).length)) {
        const next = reconcileAppliedAfterReceipt(prevApplied, prevEdits, orderItems);
        setEdits(next.edits);
        setApplied(next.applied);
        if (next.clearedPlan) setPlanCleared(true);
      }
      if (!id) {
        toast("没有可登记的色号");
      } else if (refreshed) {
        // 命中 1 小时内相同清单去重刷新：不提供取消订单的“撤销”，避免误删原有在途订单
        toast("已刷新现有在途订单");
      } else {
        toast("已记为在途订单", {
          label: "撤销",
          run: () => {
            void cancelOne(id, true);
            if (prevApplied || Object.keys(prevEdits).length) {
              setApplied(prevApplied);
              setEdits(prevEdits);
              setPlanCleared(prevPlanCleared);
            }
          }
        });
      }
    } catch { toast("记为在途订单失败，请重试"); }
    finally { placingOrder.current = false; }
  };
  const copy = async () => {
    const text = manualQuote ? [csSummary.text, priceKnown ? `合计 ${formatMoney(grand)}` : pendingPrice].join("\n") : buildCompleteCopyText({
      // 固定规格、逐色覆盖或手改零头时以客服实际会收到的整包数量为准。
      items: orderItems,
      applied,
      planUnchanged,
      activeBundle,
      overrideItems: activeBundle ? orderItems.filter((item) => !activeBundleByCode.has(item.code)) : [],
      seller,
      price1200: p1200,
      grand,
      shipping: ship.shipping
    });
    const ok = await copyText(text);
    if (!ok) { toast("复制失败，请手动选择文字"); return; }
    toast("已复制采购文本", { label: "记为在途订单", run: () => { void placeOrder(); } });
  };
  const toggleRow = (code: string) => setOpenRows((cur) => { const n = new Set(cur); if (n.has(code)) n.delete(code); else n.add(code); return n; });
  const editRowQty = (code: string, nextQty: number) => {
    setEdits((cur) => {
      // 从套餐模式首次手动微调时，先保留当前全部可见行（含囤货色）数量，再改目标行，避免囤货行突然消失
      const base = Object.keys(cur).length || !activeBundle ? cur : Object.fromEntries(liveRows.map((x) => [x.code, x.buy]));
      return { ...base, [code]: nextQty };
    });
  };
  const csv = () => {
    const out: Array<Record<string, string | number>> = liveRows.map((r) => {
      const qty = qtyOf(r.code, r.buy);
      const est = rowCost(r.code, qty);
      const amount = displayedRowAmount(r.code, est.cost);
      return { code: r.code, name: colorOf(r.code)?.nameZh ?? "", need: r.needWithLoss, stock: r.stock, shortfall: r.shortfall, buy: orderQty.get(r.code) ?? 0, cost: amount?.toFixed(2) ?? "待询价", packs: packLinesText(actualLinesByCode.get(r.code)) };
    });
    // 阶梯套餐（行价按均价分摊）、换了卖家或有运费时，末尾补运费和真实整单合计行，保证对账无歧义
    const tierLabel = manualQuote ? manualQuote.tierLabel : cost.tierLabel;
    if (manualQuote || tierLabel || !seller.builtin || ship.shipping > 0) {
      const blank = { name: "", need: "", stock: "", shortfall: "", buy: "", packs: "" };
      if (ship.shipping > 0) out.push({ code: "运费", ...blank, cost: ship.shipping.toFixed(2) });
      const sumNote = [
        !seller.builtin ? `按「${seller.name}」报价` : "",
        pendingPrice || (tierLabel ? `${tierLabel}（行价为均价分摊，以合计为准）` : "")
      ].filter(Boolean).join(" · ");
      out.push({ code: "合计", ...blank, name: sumNote, buy: total, cost: priceKnown ? grand.toFixed(2) : "待询价" });
    }
    downloadText("采购清单.csv", countsToCsv(out, [["code", "色号"], ["name", "颜色"], ["need", "需要(含损耗)"], ["stock", "库存"], ["shortfall", "缺口"], ["buy", "建议购买"], ["cost", "预计成本(元)"], ["packs", "包装"]]), "text/csv;charset=utf-8");
  };
  const saveDefaults = async () => {
    await putRecords("prefs", [{ ...data.prefs, lossRate: prefs.lossRate, packSize: prefs.packSize, packMode, packSizes: validPackSizes, updatedAt: Date.now() }]);
    toast("已存为默认损耗率、包装规格和逐色包装");
  };

  return (
    <div className="shop">
      <div className="page-head">
        <div><h1>采购清单</h1><p>按计划拼 / 制作中的图纸算出缺口，再按真实报价估算成本。</p></div>
      </div>

      {!inventoryReady ? (
        <div className="notice" role="note">
          <span><b>库存还没录入</b>：下面按净需求列出，“缺”不代表真的缺货。</span>
          <span className="spacer" />
          <a className="btn btn-sm" href="#/inventory">去录入现有豆子</a>
        </div>
      ) : null}

      {applied ? (
        <div className="notice shop-plan-note" role="status">
          <span><b>已应用方案：{applied.name}</b> · 预计 {formatMoney(applied.totalCost)} · {formatPlanPacks(applied)}</span>
          <span className="spacer" />
          <button type="button" className="btn btn-sm btn-ghost" onClick={resetEdits}>清除方案</button>
        </div>
      ) : null}

      <section className="panel shop-hero pegboard" aria-label="采购汇总">
        <div className="shop-hero-main">
          <div className="label">清单合计（{mode === "net" ? "净需求" : "整包"}）</div>
          <div className="big"><DiffNumber value={total} /> <span className="meta">颗 · {orderItems.length} 色</span></div>
          <div className="shop-kpis">
            <span>净需求 <b className="num">{fmt(net)}</b> 颗 · {colorCount} 色</span>
            <span>含损耗 <b className="num">{fmt(withLoss)}</b> 颗</span>
            {mode === "pack" ? <span>整包多出 <b className="num">{fmt(surplus)}</b> 颗</span> : null}
            {mode === "pack" && csSummary.totalPacks > 0 ? <span data-shop-packs-total={csSummary.totalPacks}>共 <b className="num">{csSummary.totalPacks}</b> 包 · {csSummary.groups.map((g) => `${g.totalPacks}×${g.beads}`).join(" + ")}</span> : null}
            <span data-shop-quote>{planUnchanged ? "方案成本" : activeBundle ? "整单套餐价" : "预计成本"}{ship.shipping > 0 ? "（含运费）" : ""} <b className="num">{priceKnown ? formatMoney(grand) : "待询价"}</b>{priceKnown && purchasedBeads > 0 && mode === "pack" ? <span className="meta">（¥{((grand / purchasedBeads) * 1000).toFixed(2)}/千颗）</span> : null}</span>
          </div>
          {pendingPrice ? <p className="meta" role="status">{pendingPrice}</p> : null}
          {!seller.builtin || ship.text ? (
            <p className="meta shop-seller" data-shop-seller data-shop-ship={ship.shipping > 0 ? ship.shipping : undefined}>
              {!seller.builtin ? <>按「{seller.name}」的报价，商品 {formatMoney(cost.cost)}。</> : null}{ship.text ? <>{ship.text}。</> : null}
              {!seller.builtin ? <> <a href="#/purchase">换卖家</a></> : null}
            </p>
          ) : null}
        </div>
        <span className="spacer" />
        <div className="row shop-actions">
          <a className="btn" href={onlyVerified ? "#/purchase?verified=1" : "#/purchase"}><Icon name="sparkle" />对比采购方案</a>
          <button type="button" className="btn" disabled={!items.length} onClick={() => void copy()}><Icon name="copy" />复制采购文本</button>
          <button type="button" className="btn" disabled={!items.length} onClick={() => void placeOrder()} data-shop-place-order><Icon name="cart" />记为在途订单</button>
          <button type="button" className="btn" disabled={!liveRows.length} onClick={csv}><Icon name="download" />导出 CSV</button>
          <button type="button" className="btn btn-iron" disabled={!items.length} onClick={() => setReceive(true)}><Icon name="check" />买回来了 → 入库</button>
        </div>
      </section>

      <TransitNote transitTotal={transitTotal} covered={transitCovered} subtract={subtract} onToggle={pickSubtract} />

      <FastMoversBar result={fastMovers} onOpenCode={setOpenCode} compact />

      <OrdersSection />

      {printedGaps.length > 0 && <div className="notice" role="note">
        <span>以下图纸的已录入用量低于图上标注。采购清单按已录入的色号计算。</span>
        {printedGaps.map(({ pattern, gap }) => <a key={pattern.id} href={`#/pattern/${pattern.id}`}>{pattern.name}（每份差 {fmt(gap)} 颗）</a>)}
      </div>}
      {unverifiedCount ? (
        <div className="notice" role="note">
          <span><b>{unverifiedCount} 张</b>计入的图纸尚未核对，数量与成本可能偏差。</span>
          <span className="spacer" />
          <a className="btn btn-sm" href="#/gallery?verify=unverified">去图库核对</a>
        </div>
      ) : null}

      <div className="shop-opts">
        <section className="panel panel-pad">
          <span className="label">计入哪些图纸</span>
          {tagsInPlan.length ? (
            <div className="shop-tags" role="group" aria-label="只算某个合集">
              <button type="button" className="chip shop-tag" aria-pressed={!onlyTag} onClick={() => pickTag("")}>全部</button>
              {tagsInPlan.map((t) => <button type="button" key={t} className="chip shop-tag" aria-pressed={onlyTag === t} onClick={() => pickTag(t)}>只算{t}</button>)}
            </div>
          ) : null}
          {splitHint ? <p className="meta shop-split">分系列各买各的约 <b className="num">{formatMoney(splitHint.separate)}</b>；一次买齐约 <b className="num">{formatMoney(splitHint.together)}</b>，省 <span className="num">{formatMoney(splitHint.extra)}</span>（同一色号只取整一次）。</p> : null}
          {active.length ? (
            <>
              <div className="row shop-pat-tools" style={{ marginTop: 6 }}>
                <input className="input" type="search" placeholder={`搜索 ${active.length} 张图纸`} value={patQuery} onChange={(e) => setPatQuery(e.target.value)} aria-label="搜索图纸" />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setManual(new Set())}>全选</button>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setManual(new Set(active.map((p) => p.id)))}>全不选</button>
              </div>
              <div className="shop-pats">
                {visiblePats.map((p) => {
                  const offByVerify = onlyVerified && p.verifiedAt == null;
                  return (
                    <label key={p.id} className={offByVerify ? "is-off" : undefined}>
                      <input type="checkbox" checked={!offByVerify && !excluded.has(p.id)} disabled={offByVerify} onChange={() => toggle(p.id)} />
                      <span className="n">{p.name}</span>
                      {p.verifiedAt == null ? <span className="chip chip-amber pt-unverified">未核对</span> : null}
                      <span className="meta num">×{Math.max(1, p.copies || 1)} 份</span>
                    </label>
                  );
                })}
              </div>
              {patMatches.length > 12 ? <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowAllPats((v) => !v)}>{showAllPats ? "收起" : `展开全部 ${patMatches.length} 张`}</button> : null}
              {!patMatches.length ? <p className="meta">没有匹配的图纸。</p> : null}
            </>
          ) : <p className="meta" style={{ marginTop: 6 }}>没有“计划拼 / 制作中”的图纸。到图库把图纸标成计划拼，这里就会算出缺口。</p>}
        </section>
        <section className="panel panel-pad stack">
          <div className="seg" role="group" aria-label="买法">
            <button type="button" aria-pressed={mode === "pack"} onClick={() => { setMode("pack"); setEdits({}); setApplied(null); setPlanCleared(true); }}>按整包买</button>
            <button type="button" aria-pressed={mode === "net"} onClick={() => { setMode("net"); setEdits({}); setApplied(null); setPlanCleared(true); }}>按净需求买</button>
          </div>
          <div className="shop-ctl">
            <label className="field"><span>损耗率（%）</span><input className="input num" type="number" inputMode="decimal" min={0} value={loss} onChange={(e) => { setLossEdited(true); setLoss(e.target.value); keepManualEdits(); }} /></label>
          </div>
          <div className="shop-ctl shop-packctl">
            <label className="field"><span>包装规格</span>
              <select className="select" aria-label="包装规格方式" data-shop-pack-mode value={packMode} onChange={(e) => { const next = e.target.value === "fixed" ? "fixed" : "auto"; setPackMode(next); if (next === "fixed") setPack(String(fixedPack)); keepManualEdits(); }} disabled={mode === "net"}>
                <option value="auto">按当前卖家在售包装自动搭配</option>
                <option value="fixed">固定规格</option>
              </select>
            </label>
            {packMode === "fixed" ? <label className="field"><span>默认包装规格（颗/包）</span><select className="select" value={String(fixedPack)} onChange={(e) => { setPack(e.target.value); keepManualEdits(); }} disabled={mode === "net"} data-shop-pack-size>{fixedPackOptions.map((n) => <option key={n} value={n}>{fmt(n)} 颗</option>)}</select></label> : null}
          </div>
          {kept > 0 && !applied ? <p className="meta shop-kept" role="status">已保留你手动改过的 {kept} 个数量</p> : null}
          <p className="meta">{mode === "pack" ? (packMode === "auto" ? "按当前卖家实际在售包装向上凑整包；默认报价的 4000 颗包仅限 A–M 系列，其余使用 1200 颗包。" : "按当前卖家可售的固定规格向上取整，多出的整包会显示在顶部。") : "按实际缺口买，不按整包取整；成本仍按下单时的整包报价估算。"}</p>
          <label className="row" style={{ minHeight: 28 }}><input className="shop-check" type="checkbox" checked={includeLow} onChange={(e) => { setIncludeLow(e.target.checked); if (applied) resetEdits(); }} />拼完计划后剩不足 {fmt(prefs.lowStock || 200)} 颗也一起补货（1200 颗包）</label>
          <label className="row" style={{ minHeight: 28 }}><input className="shop-check" type="checkbox" checked={onlyVerified} onChange={(e) => toggleVerified(e.target.checked)} disabled={!verifiedCount} />只算已核对（{verifiedCount} 张）</label>
          <div className="row"><button className="btn btn-sm" onClick={saveDefaults}>存为默认</button></div>
          {cost.lines.filter((l) => l.minPacks && l.n > 0 && l.n < l.minPacks).map((l) => <p className="meta" key={l.id}>{l.beads} 颗包只有 {l.n} 包；需满 {l.minPacks} 包才能备注色号。</p>)}
          {unfulfilled.length ? <p className="meta shop-unfulfilled" data-shop-unfulfilled>「{seller.name}」没有可用的包，下面这些色号买不了：{unfulfilled.slice(0, 8).join("、")}{unfulfilled.length > 8 ? " 等" : ""}。可以到采购方案页换卖家。</p> : null}
        </section>
      </div>

      {subPlan.suggestions.length ? <SubstitutePanel suggestions={subPlan.suggestions} summary={subSummary} onAccept={acceptSub} onAcceptAll={acceptAllSubs} /> : null}

      {mode === "pack" && packMode === "auto" && !applied && bundle.enabled ? (
        <BundleTierPanel
          result={bundle}
          consumptionBasis={fastMovers.basis}
          hasFixedRows={items.some((it) => validPackSizes[it.code] != null)}
          selectedPacks={hasManualEdits ? null : (activeBundle?.packs4000 ?? null)}
          onSelect={(p) => { setEdits({}); setPickedTier(p); }}
          horizon={bundleHorizon}
          onHorizonChange={setBundleHorizon}
        />
      ) : null}

      {csSummary.text ? (
        <CustomerServiceBox summary={csSummary} subtitle={csSubtitle} />
      ) : null}

      {view.length ? (
        <section className="panel">
          <div className="table-wrap shop-wrap">
            <table className="table shop-table">
              <thead><tr><th>色号</th><th className="r">需要(含损耗)</th><th className="r">库存</th><th className="r">缺口</th><th className="r">建议购买</th>{showPackCol ? <th className="r">包装(颗/包)</th> : null}<th className="r">{planUnchanged && applied?.setOffer ? "补充包成本" : activeBundle && activeBundle.packs4000 > 0 ? "分摊成本" : "预计成本"}</th><th>原因</th></tr></thead>
              <tbody>
                {view.map(({ row: r, done }) => {
                  if (done) return (
                    <tr key={r.code} className="shop-done">
                      <td><span className="bead-code"><Bead code={r.code} /><span className="code">{r.code}</span></span></td>
                      <td colSpan={showPackCol ? 7 : 6}><span className="shop-done-tag"><Icon name="check" size={16} />已买到，已入库</span></td>
                    </tr>
                  );
                  const qty = qtyOf(r.code, r.buy);
                  const item = planUnchanged ? planItemByCode.get(r.code) : undefined;
                  const est = rowCost(r.code, qty);
                  const actualLines = actualLinesByCode.get(r.code) ?? [];
                  const amount = displayedRowAmount(r.code, est.cost);
                  const itemPacks = item ? (item.lines?.length ? formatPackLines(item.lines) : formatPacks(item.packs)) : "";
                  const costTitle = item ? (item.setCovered ? `套装覆盖 1200 颗；补充包 ${itemPacks}` : `补充包 ${itemPacks}`) : packLinesText(actualLines);
                  const open = openRows.has(r.code);
                  const subTo = subOf[r.code];
                  const fastRow = fastMovers.byCode[r.code];
                  const codeFloor = prefs.minStock[r.code] ?? prefs.lowStock;
                  const role = r.bundleItem?.role;
                  return (
                    <tr key={r.code} className={subTo ? "shop-row shop-subbed" : "shop-row"} data-open={open}>
                      <td className="shop-c-code"><span className="bead-code"><Bead code={r.code} /><span className="code">{r.code}</span>{fastRow?.isFast ? <span className="chip chip-amber" title={fastRow.reason}>消耗快</span> : null}</span><button type="button" className="btn btn-sm btn-ghost shop-more" aria-expanded={open} aria-label={`${r.code} 库存和包装规格`} onClick={() => toggleRow(r.code)}>{open ? "收起" : "更多"}</button></td>
                      <td className="r shop-c-need" data-label="需要(含损耗)">{r.needWithLoss ? fmt(r.needWithLoss) : "—"}</td>
                      <td className="r shop-c-stock" data-label="库存">{fmt(r.stock)}{subtract && transit[r.code] ? <span className="shop-transit-tag" data-transit-row={r.code}><br />+在途 {fmt(transit[r.code])}</span> : null}{r.shortfall === 0 && r.afterPlan >= 0 && r.afterPlan < codeFloor && !r.isStockupOnly ? <span className="shop-rem-note num">拼完剩 {fmt(r.afterPlan)} 颗</span> : null}</td>
                      <td className="r shop-c-short" data-zero={!r.shortfall} style={{ color: r.shortfall ? "var(--iron-ink)" : undefined }}>{r.shortfall ? fmt(r.shortfall) : "—"}</td>
                      <td className="r shop-c-buy">{subTo ? (
                        <span className="shop-subnote" data-substitute-note><Bead code={subTo} size={18} /><span>用 {subTo} 代替，不买</span><button type="button" className="btn btn-sm btn-ghost" data-substitute-undo aria-label={`${r.code} 撤销代替，恢复购买`} onClick={() => undoSub(r.code)}>撤销</button></span>
                      ) : <input className="input num shop-buy" type="number" inputMode="numeric" min={0} aria-label={`${r.code} 建议购买`} value={qty} onChange={(e) => editRowQty(r.code, Math.max(0, Math.round(Number(e.target.value)) || 0))} />}{!subTo && actualLines.length > 0 ? <span className="meta shop-packtext" data-shop-packs={r.code}>{packLinesText(actualLines)}</span> : null}</td>
                      {showPackCol ? <td className="r shop-c-pack" data-label="包装规格"><select className="select shop-pack" aria-label={`${r.code} 包装规格`} value={validPackSizes[r.code] != null ? String(validPackSizes[r.code]) : ""} onChange={(e) => { const raw = e.target.value; setPackSizes((cur) => { const next = { ...cur }; if (raw === "") delete next[r.code]; else next[r.code] = Number(raw); return next; }); setEdits({}); }}><option value="">默认（{fmt(packOf(r.code))} 颗）</option>{availablePackSizes(r.code, seller).map((n) => <option key={n} value={n}>{fmt(n)} 颗</option>)}</select></td> : null}
                      <td className="r shop-c-cost num" title={costTitle}>{subTo ? "—" : !item && qty > 0 && !est.lines.length ? <span className="chip chip-amber" data-shop-unfulfilled-row={r.code}>买不了</span> : amount == null ? "待询价" : formatMoney(amount)}</td>
                      <td className="shop-c-why" data-label="原因" data-reason={r.isStockupOnly ? "stockup" : r.reason}>
                        <span className="shop-why-stack">
                          {r.isStockupOnly ? (
                            <span className="chip chip-leaf">高消耗凑档</span>
                          ) : r.reason === "shortfall" ? (
                            <span className="chip chip-iron">{inventoryReady ? "缺货" : "未入库"}</span>
                          ) : r.reason === "shortfall+floor" ? (
                            <span className="chip chip-iron">缺货+补底线</span>
                          ) : (
                            <span className="chip chip-amber">剩不足 {fmt(codeFloor)}</span>
                          )}
                          {!r.isStockupOnly && role === "upgraded" ? <span className="chip chip-leaf">凑档4000</span> : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : active.length && onlyVerified && scoped.length === 0 ? (
        <div className="panel empty pegboard">
          <h3>没有已核对的图纸</h3>
          <p>先把图库里的图纸标为“已核对”，或关掉“只算已核对”。</p>
          <a className="btn" href="#/gallery?verify=unverified">去图库核对</a>
        </div>
      ) : active.length ? (
        <div className="panel empty shop-ok"><span style={{ color: "var(--leaf)" }}><Icon name="check" size={28} /></span><h3>{subtract && transitCovered > 0 ? "库存加在途订单够做全部计划" : "库存够做全部计划"}</h3><p>{subtract && transitCovered > 0 ? `已在路上 ${fmt(transitCovered)} 颗，到货入库后就能开工。` : excluded.size ? "已勾选的图纸都够用。" : "没有需要补的色号，可以直接开工。"}</p></div>
      ) : (
        <div className="panel empty pegboard"><h3>还没有要做的图纸</h3><p>把图纸标为“计划拼”，这里会列出要买什么。</p><a className="btn" href="#/gallery">去图库</a></div>
      )}

      <div className="sr-only" role="status" aria-live="polite">{say}</div>
      {openCode ? <CodeSheet code={openCode} onClose={() => setOpenCode(null)} /> : null}
      {receive ? <ReceiveSheet items={items} openOrders={orders.filter((o) => isOpen(statusOf(o, live))).length} onClose={() => setReceive(false)} remaining={Math.max(0, liveRows.length)} onDone={handleReceived} /> : null}
    </div>
  );
}

const receiveRows = (list: Array<{ code: string; qty: number }>) => list.map((i) => ({ ...i, on: true, q: String(i.qty), amt: "" }));

function ReceiveSheet({ items, openOrders, onClose, onDone, remaining }: { items: Array<{ code: string; qty: number }>; openOrders: number; onClose: () => void; onDone: (received: Array<{ code: string; qty: number }>, displayed: Array<{ code: string; qty: number }>) => void; remaining: number }) {
  // 按当前清单入库；已下单的货请到“在途订单”里按订单入库，数量会对上订单
  const initialItems = useRef(items);
  const [rows, setRows] = useState(() => receiveRows(items));
  const [total, setTotal] = useState("");
  const [note, setNote] = useState("");
  const { prefs: sheetPrefs, txns: sheetTxns } = useData();
  const [pickedSeller, setPickedSeller] = useState<string | null>(null);
  const sellerId = pickedSeller ?? defaultSellerId(sheetPrefs, sheetTxns);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Array<{ code: string; qty: number }> | null>(null);
  const chosen = rows.filter((r) => r.on).map((r) => ({ code: r.code, qty: Math.round(Number(r.q)) || 0, amount: parseFen(r.amt) !== undefined ? Number(r.amt) : undefined })).filter((r) => r.qty > 0);
  const sum = chosen.reduce((a, r) => a + r.qty, 0);
  const alloc = allocatePrices(chosen.map((r) => ({ qty: r.qty, fen: parseFen(r.amount) })), parseFen(total));
  const doneBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (result) doneBtn.current?.focus(); }, [result]);

  if (result) {
    const beads = result.reduce((a, r) => a + r.qty, 0);
    return (
      <Sheet title="已入库" onClose={onClose} footer={<button ref={doneBtn} className="btn btn-iron" onClick={onClose}>完成</button>}>
        <div className="shop-sum" role="status">
          <span className="shop-sum-ic"><Icon name="check" size={28} /></span>
          <h3>入库 {result.length} 色 · {fmt(beads)} 颗</h3>
          <p className="meta">{remaining ? `采购清单还剩 ${remaining} 个色号没买齐。` : "采购清单已清空，可以开工了。"} 操作可以在底部提示里撤销。</p>
          <div className="shop-chips" style={{ justifyContent: "center" }}>
            {result.map((r) => <span className="shop-chip" key={r.code}><Bead code={r.code} size={16} /><span className="code">{r.code}</span><span className="sk-pos">+{fmt(r.qty)}</span></span>)}
          </div>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet title="买回来了 → 入库" onClose={onClose} footer={
      <>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn btn-iron" disabled={!chosen.length || busy} onClick={async () => { setBusy(true); try { await commitPurchase(chosen, { note, totalPrice: parseFen(total) !== undefined ? Number(total) : undefined, sellerId: sellerId || undefined }); onDone(chosen.map(({ code, qty }) => ({ code, qty })), initialItems.current); setResult(chosen); } finally { setBusy(false); } }}>
          入库 {chosen.length} 色 · {fmt(sum)} 颗
        </button>
      </>
    }>
      <div className="stack">
        {openOrders ? <div className="notice" role="note" data-receive-orders-hint>有 {openOrders} 张在途订单。如果这批货是按订单买的，请关掉这里，在“在途订单”里点“到货入库”，数量会直接对上订单。</div> : null}
        <p className="meta">按实际收到的数量修改；没到货的色号取消勾选。</p>
        <div className="sk-rows">
          {rows.map((r, i) => (
            <div className="sk-tick-row sk-row-p" key={r.code} data-receive-row={r.code}>
              <input type="checkbox" checked={r.on} aria-label={`${r.code} 已到货`} onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />
              <span className="bead-code sk-c-bead"><Bead code={r.code} /><span className="code">{r.code}</span><span className="meta">{colorOf(r.code)?.nameZh}</span></span>
              <input className="input num sk-c-qty" type="number" inputMode="numeric" min={0} aria-label={`${r.code} 数量`} value={r.q} disabled={!r.on} onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)))} />
              <input className="input num sk-c-amt" type="number" inputMode="decimal" min={0} step="0.01" aria-label={`${r.code} 这一行的金额（元，选填）`} placeholder="金额 元" data-row-amount value={r.amt} disabled={!r.on} onChange={(e) => setRows((cur) => cur.map((x, j) => (j === i ? { ...x, amt: e.target.value } : x)))} />
            </div>
          ))}
        </div>
        <div className="grid-2" style={{ gap: 12 }}>
          <label className="field"><span>订单总价（元，选填）</span><input className="input num" type="number" inputMode="decimal" min={0} step="0.01" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="没填金额的行按颗数分" data-receive-total /></label>
          <label className="field"><span>备注（选填）</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：淘宝订单" /></label>
        </div>
        <SellerPick value={sellerId} onChange={setPickedSeller} label="从哪个卖家买的（选填）" />
        <PriceNote alloc={alloc} beads={sum} />
      </div>
    </Sheet>
  );
}
