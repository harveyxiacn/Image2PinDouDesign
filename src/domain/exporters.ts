import { countMatrixColors } from "./conversion";
import { USAGE_COLUMNS, USAGE_WITH_BRAND } from "./csv";
import { findBrandEquivalent, getBeadBrand, type BeadBrandId } from "./paletteBrands";
import { renderDesignToDataUrl } from "./rendering";
import type { BeadDesign, PaletteColor } from "./types";

export function countsToCsv(
  counts: Record<string, number>,
  palette: PaletteColor[],
  targetBrandId: BeadBrandId = "mard"
): string {
  const byCode = new Map(palette.map((color) => [color.code, color]));
  const includeBrand = targetBrandId !== "mard";
  const targetBrand = includeBrand ? getBeadBrand(targetBrandId) : null;
  const rows = Object.entries(counts)
    .sort(([leftCode, leftCount], [rightCode, rightCount]) => {
      if (rightCount !== leftCount) {
        return rightCount - leftCount;
      }
      return leftCode.localeCompare(rightCode);
    })
    .map(([code, count]) => {
      const color = byCode.get(code);
      const base = [
        csvCell(code),
        csvCell(color?.nameZh ?? code),
        csvCell(color?.hex ?? ""),
        String(count)
      ];
      if (!includeBrand || !targetBrand) {
        return base.join(",");
      }
      const match = color ? findBrandEquivalent(color, targetBrandId) : null;
      return [
        ...base,
        csvCell(targetBrand.name),
        csvCell(match?.targetCode ?? ""),
        csvCell(match?.targetName ?? ""),
        csvCell(match?.targetHex ?? ""),
        match ? String(match.deltaE) : ""
      ].join(",");
    });

  const header = (includeBrand ? USAGE_WITH_BRAND : USAGE_COLUMNS).join(",");
  return [header, ...rows].join("\n");
}

// bom 默认：CSV 加一个 BOM（Excel 不乱码），JSON 不加；文本自带 BOM 时不重复添加。
export function downloadTextFile(
  fileName: string,
  text: string,
  mimeType = "text/csv;charset=utf-8",
  options: { bom?: boolean } = {}
): void {
  downloadBlob(fileName, new Blob([withSingleBom(text, options.bom ?? !mimeType.startsWith("application/json"))], { type: mimeType }));
}

export function withSingleBom(text: string, bom: boolean): string {
  const body = text.replace(/^\uFEFF+/, "");
  return bom ? `\uFEFF${body}` : body;
}

export function downloadDataUrl(fileName: string, dataUrl: string): void {
  triggerDownload(fileName, dataUrl);
}

export function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  triggerDownload(fileName, url);
  // Safari 需要下载动作开始后再释放 Object URL，立即释放可能得到空文件。
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function triggerDownload(fileName: string, url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
}

export function csvCell(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replaceAll("\"", "\"\"")}"`;
  }
  return value;
}

// 分板页：导出按物理板尺寸切成的一页（一板一页）。
export type BoardPage = {
  design: BeadDesign;
  // 第几板（1 起）
  pageIndex: number;
  // 共几板
  totalPages: number;
  // 本板在整图里的全局坐标范围（1 起、含端点）
  xStart: number;
  xEnd: number;
  yStart: number;
  yEnd: number;
};

// 把整幅图纸按所选板型切成多页，每页对应一块物理板。
// 边缘板可能不满一板，按实际边界截断；boardWidth/boardHeight 缺省或非法时回退 52。
export function tileDesignForBoards(
  design: BeadDesign,
  boardWidth?: number,
  boardHeight?: number
): BoardPage[] {
  const tileWidth = sanitizeTileDimension(boardWidth, 52);
  const tileHeight = sanitizeTileDimension(boardHeight, 52);
  const totalWidth = Math.max(1, design.boardWidth);
  const totalHeight = Math.max(1, design.boardHeight);
  const cols = Math.max(1, Math.ceil(totalWidth / tileWidth));
  const rows = Math.max(1, Math.ceil(totalHeight / tileHeight));
  const totalPages = cols * rows;
  const pages: BoardPage[] = [];

  let pageIndex = 0;
  for (let row = 0; row < rows; row += 1) {
    const yStart = row * tileHeight;
    const yEnd = Math.min(totalHeight, yStart + tileHeight);
    for (let col = 0; col < cols; col += 1) {
      const xStart = col * tileWidth;
      const xEnd = Math.min(totalWidth, xStart + tileWidth);
      const chunk: Array<Array<string | null>> = [];
      for (let y = yStart; y < yEnd; y += 1) {
        const rowCells: Array<string | null> = [];
        for (let x = xStart; x < xEnd; x += 1) {
          rowCells.push(design.matrix[y]?.[x] ?? null);
        }
        chunk.push(rowCells);
      }

      pageIndex += 1;
      pages.push({
        design: {
          id: `${design.id}-p${pageIndex}`,
          fileName: design.fileName,
          boardWidth: xEnd - xStart,
          boardHeight: yEnd - yStart,
          matrix: chunk,
          colorCounts: countMatrixColors(chunk),
          settings: design.settings
        },
        pageIndex,
        totalPages,
        xStart: xStart + 1,
        xEnd,
        yStart: yStart + 1,
        yEnd
      });
    }
  }

  return pages;
}

// 打印/PDF 导出的分页参数：传入 boardWidth/boardHeight 后按板分页，缺省保持单页。
export type PrintableSheetOptions = {
  boardWidth?: number;
  boardHeight?: number;
  // 分块分隔线间隔（每块 52 针时传 52），缺省取板宽。
  boardLineEvery?: number;
};

// 可打印图纸：开一个独立窗口，内含带坐标/分块编号的高清网格图 + 色号图例表，
// 用户通过浏览器「打印 → 另存为 PDF」即可。无需引入 PDF 依赖，且图例文字可选中、缩放清晰。
// 传入板型尺寸时按"每页一板"分页，页眉标注第几板/共几板与全局坐标范围；不传则保持单页整图。
export function openPrintableSheet(
  design: BeadDesign,
  palette: PaletteColor[],
  options: PrintableSheetOptions = {}
): boolean {
  const win = window.open("", "_blank");
  if (!win) {
    return false;
  }

  const pages = options.boardWidth || options.boardHeight
    ? tileDesignForBoards(design, options.boardWidth, options.boardHeight)
    : null;

  const title = `${escapeHtml(stripExtension(design.fileName))} · ${design.boardWidth}×${design.boardHeight} 拼豆图纸`;
  const byCode = new Map(palette.map((color) => [color.code, color]));
  const total = Object.values(design.colorCounts).reduce((sum, count) => sum + count, 0);
  const legendRows = Object.entries(design.colorCounts)
    .sort(([leftCode, leftCount], [rightCode, rightCount]) =>
      rightCount !== leftCount ? rightCount - leftCount : leftCode.localeCompare(rightCode))
    .map(([code, count]) => {
      const color = byCode.get(code);
      return `<tr>
        <td><span class="sw" style="background:${escapeHtml(color?.hex ?? "#ddd")}"></span>${escapeHtml(color?.nameZh ?? code)}</td>
        <td>${escapeHtml(code)}</td>
        <td class="mono">${escapeHtml(color?.hex ?? "-")}</td>
        <td class="num">${count}</td>
      </tr>`;
    })
    .join("");

  const chartMarkup = pages
    ? pages.map((page) => {
      const chart = renderDesignToDataUrl(page.design, palette, {
        cellSize: 22,
        showLabels: true,
        boardLineEvery: options.boardLineEvery ?? sanitizeTileDimension(options.boardWidth, 52),
        showCoordinates: true
      });
      const pageCounts = Object.entries(page.design.colorCounts)
        .sort(([lc, ln], [rc, rn]) => (rn !== ln ? rn - ln : lc.localeCompare(rc)));
      const pageTotal = pageCounts.reduce((s, [, n]) => s + n, 0);
      const pageChips = pageCounts.map(([code, n]) => {
        const c = byCode.get(code);
        return `<span class="chip"><span class="sw" style="background:${escapeHtml(c?.hex ?? "#ddd")}"></span><b>${escapeHtml(code)}</b> × ${n}</span>`;
      }).join("");
      return `<div class="page">
  <h2>第 ${page.pageIndex} / ${page.totalPages} 板 · 坐标 X ${page.xStart}–${page.xEnd} Y ${page.yStart}–${page.yEnd} · 本板 ${pageTotal} 颗（${pageCounts.length} 色）</h2>
  <img class="chart" src="${chart}" alt="第 ${page.pageIndex} 板图纸" />
  <div class="board-counts">${pageChips}</div>
</div>`;
    }).join("")
    : (() => {
      const chart = renderDesignToDataUrl(design, palette, {
        cellSize: 22,
        showLabels: true,
        boardLineEvery: 52,
        showCoordinates: true
      });
      return `<div class="page">
  <img class="chart" src="${chart}" alt="拼豆图纸" />
</div>`;
    })();

  win.document.write(`<!doctype html><html lang="zh"><head><meta charset="utf-8" />
<title>${title}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: ui-sans-serif, system-ui, "Microsoft YaHei", sans-serif; color: #0f172a; margin: 24px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  h2 { font-size: 14px; margin: 18px 0 8px; }
  .meta { color: #64748b; font-size: 12px; margin-bottom: 16px; }
  .chart { width: 100%; max-width: 760px; image-rendering: pixelated; border: 1px solid #e2e8f0; }
  table { border-collapse: collapse; width: 100%; margin-top: 18px; font-size: 12px; }
  th, td { border: 1px solid #e2e8f0; padding: 5px 8px; text-align: left; }
  th { background: #f1f5f9; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, monospace; }
  .sw { display: inline-block; width: 12px; height: 12px; border-radius: 3px; margin-right: 6px; vertical-align: -1px; border: 1px solid rgba(0,0,0,.12); }
  .board-counts { display: flex; flex-wrap: wrap; gap: 6px 10px; margin-top: 10px; font-size: 11px; }
  .board-counts .chip { display: inline-flex; align-items: center; padding: 2px 6px; border: 1px solid #e2e8f0; border-radius: 4px; background: #f8fafc; }
  .page { page-break-after: always; break-after: page; }
  .page:last-child { page-break-after: auto; break-after: auto; }
  @media print { body { margin: 0; } .chart { border: none; } }
</style></head>
<body>
  <h1>${title}</h1>
  <div class="meta">MARD 色卡 · 共 ${total} 颗豆 · ${Object.keys(design.colorCounts).length} 种颜色${pages ? ` · ${pages.length} 板` : ""}</div>
  ${chartMarkup}
  <table>
    <thead><tr><th>颜色</th><th>色号</th><th>HEX</th><th class="num">数量</th></tr></thead>
    <tbody>${legendRows}</tbody>
  </table>
  <script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 150); });<\/script>
</body></html>`);
  win.document.close();
  return true;
}

function sanitizeTileDimension(value: number | undefined, fallback: number): number {
  if (!value || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

function svgTextColor(hex: string): string {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
  const g = Number.parseInt(clean.slice(2, 4), 16) || 0;
  const b = Number.parseInt(clean.slice(4, 6), 16) || 0;
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#0f172a" : "#ffffff";
}

/** 导出纯矢量 SVG 拼豆图纸（无弹窗拦截、任意倍率清晰打印，含坐标、分板粗线与色号统计图例）。 */
export function designToSvg(
  design: BeadDesign,
  palette: PaletteColor[],
  options: { cellSize?: number; showLabels?: boolean; boardLineEvery?: number } = {}
): string {
  const cell = options.cellSize ?? 22;
  const showLabels = options.showLabels ?? true;
  const boardEvery = options.boardLineEvery ?? (design.settings?.boardTilePins ?? 52);
  const byCode = new Map(palette.map((c) => [c.code, c]));
  const margin = 32;
  const gridW = design.boardWidth * cell;
  const gridH = design.boardHeight * cell;
  const entries = Object.entries(design.colorCounts)
    .sort(([lc, ln], [rc, rn]) => (rn !== ln ? rn - ln : lc.localeCompare(rc)));
  const totalBeads = entries.reduce((sum, [, n]) => sum + n, 0);
  const colsPerRow = Math.max(2, Math.min(6, Math.floor((gridW + margin * 2 - 24) / 120)));
  const legendRows = Math.ceil(entries.length / colsPerRow);
  const legendHeight = 44 + legendRows * 24 + 16;
  const width = gridW + margin * 2;
  const height = gridH + margin * 2 + legendHeight;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<style>text{font-family:ui-sans-serif,system-ui,"Microsoft YaHei",sans-serif;}</style>`
  ];

  // 格子填充与色号文字
  for (let y = 0; y < design.boardHeight; y += 1) {
    for (let x = 0; x < design.boardWidth; x += 1) {
      const code = design.matrix[y]?.[x];
      const px = margin + x * cell;
      const py = margin + y * cell;
      if (!code) continue;
      const color = byCode.get(code);
      const fill = color?.hex ?? "#cbd5e1";
      parts.push(`<rect x="${px}" y="${py}" width="${cell}" height="${cell}" fill="${escapeHtml(fill)}"/>`);
      if (showLabels) {
        const fontSize = code.length > 3 ? Math.round(cell * 0.34) : Math.round(cell * 0.4);
        parts.push(
          `<text x="${px + cell / 2}" y="${py + cell / 2 + fontSize * 0.35}" font-size="${fontSize}" text-anchor="middle" fill="${svgTextColor(fill)}" font-weight="600">${escapeHtml(code)}</text>`
        );
      }
    }
  }

  // 细网格线 + 5 格线 + 分板粗线
  for (let x = 0; x <= design.boardWidth; x += 1) {
    const px = margin + x * cell;
    const isBoard = x === 0 || x === design.boardWidth || (boardEvery > 0 && x % boardEvery === 0);
    const isFive = x % 5 === 0;
    const stroke = isBoard ? "#0f172a" : isFive ? "#475569" : "#cbd5e1";
    const sw = isBoard ? 2 : isFive ? 1 : 0.5;
    parts.push(`<line x1="${px}" y1="${margin}" x2="${px}" y2="${margin + gridH}" stroke="${stroke}" stroke-width="${sw}"/>`);
  }
  for (let y = 0; y <= design.boardHeight; y += 1) {
    const py = margin + y * cell;
    const isBoard = y === 0 || y === design.boardHeight || (boardEvery > 0 && y % boardEvery === 0);
    const isFive = y % 5 === 0;
    const stroke = isBoard ? "#0f172a" : isFive ? "#475569" : "#cbd5e1";
    const sw = isBoard ? 2 : isFive ? 1 : 0.5;
    parts.push(`<line x1="${margin}" y1="${py}" x2="${margin + gridW}" y2="${py}" stroke="${stroke}" stroke-width="${sw}"/>`);
  }

  // 四边坐标编号（每 5 格 + 首尾）
  for (let x = 1; x <= design.boardWidth; x += 1) {
    if (x === 1 || x === design.boardWidth || x % 5 === 0) {
      const cx = margin + (x - 0.5) * cell;
      parts.push(`<text x="${cx}" y="${margin - 10}" font-size="10" text-anchor="middle" fill="#475569">${x}</text>`);
      parts.push(`<text x="${cx}" y="${margin + gridH + 16}" font-size="10" text-anchor="middle" fill="#475569">${x}</text>`);
    }
  }
  for (let y = 1; y <= design.boardHeight; y += 1) {
    if (y === 1 || y === design.boardHeight || y % 5 === 0) {
      const cy = margin + (y - 0.5) * cell + 3;
      parts.push(`<text x="${margin - 8}" y="${cy}" font-size="10" text-anchor="end" fill="#475569">${y}</text>`);
      parts.push(`<text x="${margin + gridW + 8}" y="${cy}" font-size="10" text-anchor="start" fill="#475569">${y}</text>`);
    }
  }

  // 底部图例
  const legendTop = margin * 2 + gridH;
  parts.push(`<text x="${margin}" y="${legendTop + 18}" font-size="13" font-weight="700" fill="#0f172a">${escapeHtml(stripExtension(design.fileName))} · ${design.boardWidth}×${design.boardHeight} · 共 ${totalBeads} 颗（${entries.length} 色）</text>`);
  const itemW = Math.floor((width - margin * 2) / colsPerRow);
  entries.forEach(([code, count], idx) => {
    const col = idx % colsPerRow;
    const row = Math.floor(idx / colsPerRow);
    const ix = margin + col * itemW;
    const iy = legendTop + 34 + row * 24;
    const color = byCode.get(code);
    parts.push(`<rect x="${ix}" y="${iy}" width="14" height="14" rx="2" fill="${escapeHtml(color?.hex ?? "#cbd5e1")}" stroke="#94a3b8" stroke-width="0.6"/>`);
    parts.push(`<text x="${ix + 20}" y="${iy + 11}" font-size="11" fill="#1e293b">${escapeHtml(code)} × ${count}</text>`);
  });

  parts.push("</svg>");
  return parts.join("\n");
}

export function downloadSvg(design: BeadDesign, palette: PaletteColor[]): void {
  const svg = designToSvg(design, palette);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${stripExtension(design.fileName)}-pindou.svg`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}
