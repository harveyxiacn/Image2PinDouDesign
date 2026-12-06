import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  acquireBodyScrollLock,
  clearRouteScrollMemory,
  getBodyScrollLockCount,
  getSavedRouteScroll,
  recordRouteScroll,
  releaseBodyScrollLock,
  shouldRestoreScroll
} from "../components/ui";
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT, themeColorFor } from "../components/stock/theme";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const webSrc = path.resolve(testDir, "..");
const webRoot = path.resolve(webSrc, "..");
const read = (rel: string) => fs.readFileSync(path.resolve(webRoot, rel), "utf8");

describe("Sheet body scroll lock reference counting", () => {
  it("keeps body hidden across nested sheets and restores original overflow when all close", () => {
    const mockDoc = { body: { style: { overflow: "auto" } } } as unknown as Document;
    expect(getBodyScrollLockCount()).toBe(0);

    acquireBodyScrollLock(mockDoc);
    expect(getBodyScrollLockCount()).toBe(1);
    expect(mockDoc.body.style.overflow).toBe("hidden");

    acquireBodyScrollLock(mockDoc);
    expect(getBodyScrollLockCount()).toBe(2);
    expect(mockDoc.body.style.overflow).toBe("hidden");

    releaseBodyScrollLock(mockDoc);
    expect(getBodyScrollLockCount()).toBe(1);
    expect(mockDoc.body.style.overflow).toBe("hidden");

    releaseBodyScrollLock(mockDoc);
    expect(getBodyScrollLockCount()).toBe(0);
    expect(mockDoc.body.style.overflow).toBe("auto");

    // 多余的释放不会变成负数
    releaseBodyScrollLock(mockDoc);
    expect(getBodyScrollLockCount()).toBe(0);
  });
});

describe("Route scroll position memory", () => {
  it("remembers list routes and resets detail/action routes to top", () => {
    clearRouteScrollMemory();
    expect(shouldRestoreScroll("/gallery")).toBe(true);
    expect(shouldRestoreScroll("/inventory")).toBe(true);
    expect(shouldRestoreScroll("/")).toBe(true);
    expect(shouldRestoreScroll("/pattern/p123")).toBe(false);
    expect(shouldRestoreScroll("/build/p123")).toBe(false);
    expect(shouldRestoreScroll("/print/p123")).toBe(false);
    expect(shouldRestoreScroll("/add")).toBe(false);
    expect(shouldRestoreScroll("/verify")).toBe(false);

    recordRouteScroll("/gallery", 640);
    recordRouteScroll("/pattern/p123", 300);
    expect(getSavedRouteScroll("/gallery")).toBe(640);
    expect(getSavedRouteScroll("/pattern/p123")).toBeUndefined();
    clearRouteScrollMemory();
  });
});

describe("Theme color synchronization", () => {
  it("matches styles.css paper tokens for light and dark themes", () => {
    expect(THEME_COLOR_LIGHT).toBe("#f4f0e6");
    expect(THEME_COLOR_DARK).toBe("#171512");
    expect(themeColorFor("light", true)).toBe("#f4f0e6");
    expect(themeColorFor("dark", false)).toBe("#171512");
    expect(themeColorFor("system", false)).toBe("#f4f0e6");
    expect(themeColorFor("system", true)).toBe("#171512");

    const html = read("index.html");
    expect(html).toContain('content="#f4f0e6"');
    expect(html).toContain('content="#171512"');
    expect(html).not.toContain("#181614");
  });
});

describe("UI/UX regression guards (P0 / P1 / P2)", () => {
  it("keeps Gallery bulk bar grid-wrapped and scopes .page-head rules", () => {
    const galleryCss = read("src/pages/Gallery.css");
    const galleryTsx = read("src/pages/Gallery.tsx");
    expect(galleryTsx).toContain('className="ga-page"');
    expect(galleryCss).toContain(".ga-page .page-head");
    expect(galleryCss).not.toMatch(/^\s*\.page-head\s/m);
    expect(galleryCss).toContain("grid-template-columns: repeat(3, minmax(0, 1fr))");
    expect(galleryCss).not.toContain(".ga-bulk-acts { width: 100%; flex-wrap: nowrap; }");
    expect(galleryCss).toContain("box-shadow: none;");
  });

  it("moves .dash-onboard into Dashboard.css and fixes dead selector in Shopping.css", () => {
    const dashCss = read("src/pages/Dashboard.css");
    const shopCss = read("src/pages/Shopping.css");
    expect(dashCss).toContain(".dash-onboard");
    expect(shopCss).not.toContain(".dash-onboard");
    expect(shopCss).toContain(".shop-packctl .select");
    expect(shopCss).not.toContain(".shop-packctl select.input");
    expect(shopCss).toContain('data-reason="low"');
  });

  it("removes undefined CSS tokens and prevents BeadBox badge overlap", () => {
    const stockCss = read("src/components/stock/stock.css");
    const stocktakeTsx = read("src/components/stock/BatchStocktake.tsx");
    const recolorCss = read("src/components/pattern/StockRecolor.css");
    expect(stockCss).not.toMatch(/var\(--(?:line|bg-soft)\b/);
    expect(stocktakeTsx).not.toMatch(/var\(--(?:line|bg-soft)\b/);
    expect(recolorCss).not.toMatch(/var\(--(?:line|bg-soft)\b/);
    expect(stockCss).not.toMatch(/\.sk-mark\s*\{[^}]*position:\s*absolute/);
    expect(stocktakeTsx).toContain("<Bead ");
    expect(stockCss).toContain("position: sticky");
  });

  it("replaces all 9 window.confirm usages across target pages/components with ConfirmSheet", () => {
    const targets = [
      "src/pages/PatternDetail.tsx",
      "src/pages/History.tsx",
      "src/pages/Settings.tsx",
      "src/components/pattern/MatrixEditor.tsx",
      "src/components/pattern/RecognizePanel.tsx"
    ];
    for (const rel of targets) {
      const code = read(rel);
      expect(code, `${rel} should not call window.confirm`).not.toContain("window.confirm");
      expect(code, `${rel} should use ConfirmSheet`).toContain("ConfirmSheet");
    }
  });

  it("decouples copy action from silent order creation in Shopping and Purchase", () => {
    const shopTsx = read("src/pages/Shopping.tsx");
    const purchaseTsx = read("src/pages/Purchase.tsx");
    const shopCopy = shopTsx.slice(shopTsx.indexOf("const copy = async"), shopTsx.indexOf("const toggleRow"));
    expect(shopCopy).not.toContain("await recordPlacedOrder");
    expect(shopCopy).toContain("记为在途订单");
    expect(shopTsx).toContain("data-shop-place-order");

    const purchaseCopy = purchaseTsx.slice(purchaseTsx.indexOf("const copyPlan = async"), purchaseTsx.indexOf("const featured"));
    expect(purchaseCopy).not.toContain("await recordPlacedOrder");
    expect(purchaseCopy).toContain("记为在途订单");
  });

  it("aligns visual tokens, focus-visible, Sheet z-index, and removes emoji/heavy shadows", () => {
    const stylesCss = read("src/styles.css");
    const shellMoreCss = read("src/shell-more.css");
    const purchaseCss = read("src/pages/Purchase.css");
    const perspectiveTsx = read("src/components/pattern/PerspectiveModal.tsx");
    const batchCss = read("src/components/pattern/batch.css");
    const buildTsx = read("src/pages/Build.tsx");
    const ordersTsx = read("src/components/orders/OrdersSection.tsx");
    const cardTsx = read("src/components/pattern/PatternCard.tsx");

    expect(stylesCss).toContain("scrollbar-gutter: stable;");
    expect(stylesCss).toContain(":focus-visible { outline: 2px solid var(--iron); outline-offset: 2px; }");
    expect(stylesCss).toContain(".sheet-head {");
    expect(stylesCss).toMatch(/\.sheet-head\s*\{[^}]*z-index:\s*5;/);
    expect(stylesCss).toMatch(/\.sheet-foot\s*\{[^}]*z-index:\s*5;/);
    expect(stylesCss).toContain("color-mix(in srgb, var(--iron)");
    expect(stylesCss).toContain(".textarea { font-size: 16px; }");
    expect(stylesCss).toContain(".seg button { min-height: 40px; }");
    expect(stylesCss).toContain(".chip-ink");
    expect(stylesCss).toContain("left: 12px; right: 12px;");
    expect(stylesCss).toContain("max-width: min(520px, 100%)");

    expect(shellMoreCss).not.toContain("prefers-reduced-motion: no-preference");
    expect(shellMoreCss).not.toContain(".btn.btn-sm");

    expect(purchaseCss).not.toMatch(/\.purchase-reco\s*\{[^}]*var\(--iron/);
    expect(perspectiveTsx).not.toContain("#2563eb");
    expect(perspectiveTsx).not.toContain("#1d4ed8");
    expect(batchCss).not.toContain("box-shadow:");
    expect(buildTsx).not.toContain("🔊");
    expect(buildTsx).toContain('name="volume"');
    expect(ordersTsx).toContain("chip-leaf");
    expect(ordersTsx).not.toContain("chip-iron");
    expect(cardTsx).toContain("chip-ink");
  });
});
