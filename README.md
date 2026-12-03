# Pixel Beads Designer (拼豆图纸工坊)

[![CI](https://github.com/harveyxiacn/Image2PinDouDesign/actions/workflows/ci.yml/badge.svg)](https://github.com/harveyxiacn/Image2PinDouDesign/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.12-339933?logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](tsconfig.json)

Turn any image into a **perler / fuse-bead (拼豆) pattern chart** — entirely in the browser. Upload a photo, pick a board size, and get a griddled chart with the matched bead **color codes**, a **per-color bead count**, and exports — no server, no upload of your images anywhere.

> **Live demo:** [pindou.fanni-panda.com](https://pindou.fanni-panda.com/) · **Stack:** React 18 · TypeScript · Vite 7 · Web Worker · PWA · 100% client-side

---

## 中文导航摘要

欢迎使用 **Pixel Beads Designer（拼豆图纸工坊）**！本仓库采用 Monorepo 组织，包含两个配合使用的开源模块：

1. **拼豆图纸工坊（根目录）**：100% 纯浏览器端运行的图片转拼豆图纸工具，支持离线 PWA、本地/WASM 智能抠图、原图水印擦除、CIEDE2000 精准配色、像素级交互编辑、图纸体检与整包用量估算、按板制作打卡与高清 PNG / 矢量 SVG / 分板 PDF / CSV 导出。
2. **拼豆仓（[`pindou-hub/`](pindou-hub/README.md)）**：本地 + 家庭局域网的拼豆图纸识别（离线 OCR）、豆盒库存台账、采购比价方案、完工作品集与多设备同步中心（Node.js + SQLite + Web + Capacitor Android）。

| 快速导航 | 说明 | 链接 |
| --- | --- | --- |
| 最新特性（v1.0.0） | 291 色可视化选色器、矢量 SVG、跨品牌色卡、CIEDE2000 加速 | [查看详情](#v100-核心新增与升级) |
| 拼豆仓协同入口 | 伴侣应用 `pindou-hub` 及 `VITE_HUB_LINK=1` 库存联动 | [查看详情](#拼豆仓pindou-hub入口说明) |
| 工程亮点（English） | CIEDE2000、Web Worker、像素网格恢复与细节采样原理 | [Why this is interesting](#why-this-is-interesting-engineering) |
| 本地运行与构建 | 安装、测试、跳过模型下载（`BG_ASSETS_SKIP=1`）与静态部署 | [Run it](#run-it) |
| 开源协作文档 | 贡献指南、安全与隐私策略、版本变更日志、MIT 协议 | [`CONTRIBUTING.md`](CONTRIBUTING.md) · [`SECURITY.md`](SECURITY.md) · [`CHANGELOG.md`](CHANGELOG.md) · [`LICENSE`](LICENSE) |

---

## v1.0.0 核心新增与升级

- **291 色可视化选色器**（`src/components/ColorPickerPopover.tsx`）：在图纸编辑器画笔工具旁新增可视化色板弹出选择器，支持输入色号或中文颜色名实时搜索，并按「已用颜色 / 全部 / A~M 色系」标签页快速筛选。
- **矢量 SVG 图纸导出**（`src/domain/exporters.ts`）：在预览与导出栏点击「导出矢量 SVG」即可直接下载纯矢量图纸（`designToSvg` / `downloadSvg`），无浏览器弹窗拦截，自带四边行列坐标、5 格辅助线、物理分板粗线与色号统计图例，任意倍率放大打印均清晰锐利。
- **跨品牌色卡引擎**（`src/domain/paletteBrands.ts`）：内置 **MARD（291 色）**、**Coco / 漫漫**、**Artkal S/C**、**Perler** 与 **Hama** 常用标准色卡定义，提供基于 CIEDE2000 的跨品牌等效色号查询（`findBrandEquivalent`）与整图批量映射（`mapMatrixToBrand`）。
- **CIEDE2000 大图转换加速**（`src/domain/color.ts`）：`findNearestPaletteColor` 引入按色板实例隔离的 RGB 查找缓存（`WeakMap`）与 ΔE\*76 Top-24 候选粗筛，再使用完整 CIEDE2000 公式精排，在保持蓝/紫等敏感色区 100% 感知准确度的同时显著提升大图转换速度。
- **编辑态常驻色号与高清 PNG 图纸**：编辑格子时格内色号常驻显示且支持一键放大至可读尺寸；PNG 图纸与矢量 SVG 均内置 5 / 10 格黑色引导线、分板粗线、四边坐标及用量统计图例。

### 拼豆仓（`pindou-hub`）入口说明

- **独立伴侣应用**：位于仓库 [`pindou-hub/`](pindou-hub/) 目录，复用根目录 `src/domain/` 的核心配色与拼豆引擎。支持在家庭局域网内运行（默认端口 `8787`），提供图纸截图离线 OCR 识别、豆盒流水库存、卖家比价采购、在途订单、完工记录与 Web / Android 双向同步，详见 [`pindou-hub/README.md`](pindou-hub/README.md)。
- **工坊库存 CSV 联动**：在构建或启动根目录 Web 工坊时设置环境变量 `VITE_HUB_LINK=1`，色卡管理对话框将显示 **「从拼豆仓导入库存」** 按钮，可直接读取 `pindou-hub` 导出的库存 CSV，替换当前库存并自动开启「只用我手头有的颜色」（公开线上演示版默认关闭该入口，全程仅本地文件读取、不联网）。

---

## Why this is interesting (engineering)

The hard part of a bead-pattern tool isn't the UI — it's **mapping millions of arbitrary pixels onto a small fixed palette in a way that looks right to the human eye, fast, in a browser tab.**

- **Hand-implemented CIEDE2000 perceptual color difference** (`src/domain/color.ts`). Naïve RGB/Lab Euclidean distance (ΔE\*76) is visibly wrong in blues and saturated colors, so the final pixel→bead mapping uses the full CIEDE2000 formula (kL=kC=kH=1), following the Sharma, Wu & Dalal (2005) reference. It is **unit-tested against the canonical reference vectors** (`src/test/domain.test.ts`), not just eyeballed.
- **Accelerated full-fidelity CIEDE2000 matching.** Every cell lookup combines a per-palette RGB cache with a ΔE\*76 Top-24 candidate prefilter before final CIEDE2000 ranking — keeping perceptual accuracy intact (including blue/purple boundary cases such as D15 vs C9) while accelerating large-image conversions.
- **Off-main-thread conversion.** The pixelize → match → count pipeline runs in a **Web Worker** (`src/worker/conversion.worker.ts`) so the UI never blocks on large images.
- **Smart in-browser background removal.** Uniform, two-tone, and gradient borders use a fast edge-connected Lab color key (`src/domain/matting.ts`) that preserves fine details; complex scenes fall back to self-hosted `@imgly/background-removal` (WASM).
- **Pixel-art grid recovery.** Repeated edge periods are detected before resampling, so an enlarged 23×31 sprite returns to its real logical grid. Staggered sampling avoids missing regular pixel boundaries; smart sizing supports logical grids up to 156 pins per side.
- **Character detail sampling.** Flat illustrations use dominant-color / dark-outline sampling; the detail preset also balances color frequency with Lab diversity, preserving small distinctive eye or emblem colors. Photos can still use area-filtered scaling.
- **Saliency-aware palette limiting.** High-contrast rare colors such as eyes and highlights reserve a small part of the color budget instead of losing every tie to large background/body regions.
- **Real & multi-brand palettes.** Default color codes come from the MARD 291-color bead chart (`src/domain/palette.ts`), with cross-brand CIEDE2000 mapping for Coco, Artkal S/C, Perler, and Hama (`src/domain/paletteBrands.ts`); the stats table tells you exactly how many of each to buy.

Everything runs **client-side** — images never leave the device, and the built output is a static bundle you can host anywhere.

---

## Features

- Upload one or many images; crop / scale with automatic saliency focus or manual focal-point control, with per-task conversion progress and cancel.
- Explicit **pixelate → match** pipeline: edge-aware pixelation avoids blended halo colors at hard edges, the pre-match pixel grid can be compared with the original, and bead clean-up merges isolated near-identical beads (plus optional rare-color merging) to cut stray colors.
- **Board picker by pin count**: choose a single-board size (29 / 50 / 52 / 104 / custom 10–104 pins) and tile it N × M boards (auto-fit to the image ratio); split lines and printed pages follow the chosen pins.
- Proportional compact/standard/detail/large options (long-edge targets 40/72/104/156); smart non-pixel output defaults to at most 104 on the long edge. Fixed boards and custom width × height (1–208 per side) remain available; prints/PDF paginate per physical board.
- Independent settings for each uploaded/cropped image; duplicate an image to compare different sizes without replacing another chart's manual edits.
- Automatic subject framing, pixel-art/photo sampling selection, high-contrast outline recommendations, and perceptual color matching to the bead palette.
- **Palette kits & visual picker**: the MARD retail kits (24 / 48 / 72 / 96 / 120 / 144 / 168 / 192 / 216 / 221 / 265 colors) plus all 291 codes, paired with a searchable 291-color visual picker popover; patterns only use colors from the chosen kit (optionally intersected with your inventory).
- Post-generation pattern workbench: brush / eraser with drag strokes (1, 2×2, 3×3, optional left-right symmetry), paint bucket, marquee select with copy / cut / paste / fill / clear, replace one color everywhere, color picker, undo/redo up to 30 steps (Ctrl+Z / Ctrl+Shift+Z), reset, mirror horizontally — plus full keyboard grid navigation (arrows + Enter/Space/Delete, tool shortcuts V/B/G/I/E/M).
- Build assistant: work board by board, focus one color, tap or drag to mark cells complete, see remaining bead counts per board, and resume progress from local storage.
- Finished-size estimate (2.6 mm / 5 mm beads) and a fused / loose bead look preview.
- Save up to six private local pattern drafts; export / import pattern files (`.pindou.json`) and the bead inventory (CSV) to back up or move between devices — still no account or upload.
- Inventory-aware substitution: swap colors you are short of for close colors you own (strict / medium / loose CIEDE2000 thresholds) with connected-component preservation, previewed before applying.
- Color codes stay visible in the cells while editing (toggle above the canvas, one-click zoom until they are readable); PNG sheets and **vector SVG exports** feature black lines every 5 / 10 cells and at board edges, row/column numbers on all four sides, and a legend with per-code counts and a total.
- Optional link to 拼豆仓 (pindou-hub): built with `VITE_HUB_LINK=1`, the palette dialog gains “从拼豆仓导入库存”, which reads the stock CSV exported by pindou-hub, replaces the registered inventory and turns on “only colors I own”. It is a local file read (no server); the public build leaves it off.
- Per-image and whole-**project** color/count aggregation, filterable by project or local draft, with inventory shortfall and purchase-list CSV export.
- Adjustments: brightness/contrast, color simplification, dithering (Floyd-Steinberg or Bayer ordered), and non-destructive outer H7 black outlining.
- **Smart background removal** in the crop dialog: plain, two-tone and gradient backgrounds are removed locally (Lab color distance, adaptive tolerance, shadow and fringe clean-up, thin enclosed gaps removed while eyes / white clothing are kept) with no model download; busy photo backgrounds use the on-device matting model, and fall back to the local method when the model cannot load. Strength presets (保守 / 标准 / 强力), before/after preview, tap-to-remove / tap-to-keep corrections with undo.
- **Watermark / clutter eraser** in the same crop dialog (step 3): brush over a watermark, caption or unwanted object and the covered area is inpainted from its surroundings before conversion; before/after toggle, brush-size control, per-stroke undo and full reset. Only the generated copy changes — the uploaded original is untouched.
- **Pattern health check** (用豆 tab): flags near-duplicate colors (CIEDE2000 ≤ 4), rare colors (≤ 3 beads with a close common alternative) and isolated single beads, scores the pattern 0–100, and applies only the fixes you tick — merging colors or clearing stray beads as one undoable step.
- **Build & pack estimate** (用豆 tab): estimated build time from bead count, colors and boards; how many 500 / 1200 / 4000-bead packs to buy per color with minimum overage; total beads to purchase and board count.
- **Keyboard, mouse and touch operation**: paste an image with Ctrl+V; tool keys V / B / G / I / E / M, `+` `-` `0` zoom, `C` toggles cell codes, `?` opens the shortcut list; Ctrl+wheel zooms at the cursor (50–400%), middle-button or view-mode drag pans; two-finger pinch and pan on touch screens. Regenerating a pattern keeps hand edits on the undo stack.
- Installable **PWA** (works offline once loaded) that prompts you to refresh when a new version is available; the on-device matting model (`@imgly/background-removal` 1.7.0, `isnet_fp16`) is fetched once at install time by `scripts/copy-bg-assets.mjs` (pinned URL, SHA-256-checked, about 100 MB into the git-ignored `public/bg-model/`), the app makes no third-party requests at run time, and after its first use the files are cached so the feature also works offline. If that download is skipped or fails, the app falls back to the library's default online location. Check the library's `LICENSE.md` (copied to `bg-model/LICENSE.md`) for redistribution terms. Local background removal never needs the model.

### 角色原图生成精细图纸

1. 上传清晰的角色原图；合照或复杂背景先使用“裁剪 / 智能去背景”添加独立角色图纸。
2. 选择“精细角色”，再按制作量选择“标准 / 精细 / 超精细”。需要指定尺寸时选择“自定义”，例如 57×60；每格对应一颗豆。
3. 通过“复制为另一尺寸”保留多个方案。设置只影响当前图片；改变当前图的生成参数会重新生成当前图，请先保存需要保留的手工修改为草稿。
4. 放大检查眼睛、细线和背景边缘，必要时逐格修正；下载高清色号 PNG、矢量 SVG 或分板 PDF。

此流程分析原图的颜色、边缘和像素周期，不是角色语义识别或 AI 重绘。增大格数不能补出原图没有的细节；压缩、模糊或复杂背景仍可能需要手动清理。带网格、文字和水印的已有图纸截图不在本轮识别范围内。参考示例使用的色号格式/色卡版本也不保证与本项目逐项一致。

## Tech

| Area | Choice |
|---|---|
| UI | React 18 + TypeScript 5.9 |
| Build / dev | Vite 7, `vite-plugin-pwa` |
| Heavy compute | Web Worker (`conversion.worker.ts`) |
| Background removal | Local Lab engine (`matting.ts`) + `@imgly/background-removal` (WASM, self-hosted) |
| Color science | Hand-written sRGB→Lab + accelerated CIEDE2000 (`src/domain/color.ts`) |
| Exporters | High-res PNG, Vector SVG (`designToSvg`), Printable Board PDF, CSV, `.pindou.json` |
| Tests | Vitest 4 + Testing Library (`src/test/`) |

## Run it

```bash
# 1. Install dependencies (set BG_ASSETS_SKIP=1 to skip the ~100 MB matting model download)
npm install

# 2. Local development
npm run dev       # http://localhost:5173
# Or enable the optional pindou-hub inventory CSV import button:
# VITE_HUB_LINK=1 npm run dev

# 3. Test & build
npm test          # Vitest (color-science + domain + UI tests)
npm run build     # tsc -b && vite build → dist/
npm run preview   # serve the built bundle
```

Requires Node.js `^20.19.0` or `>=22.12.0` for the Web Studio (`>=22.13.0` if also running `pindou-hub`). See [`CONTRIBUTING.md`](CONTRIBUTING.md) for full dual-project commands including `pindou-hub`.

## Deploy

The build is a **static bundle** — host `dist/` on any static server or CDN. Example nginx configs (genericized) are in `deploy/`:

- `deploy/nginx-image2pindou.conf` — a static site server block with SPA fallback to `index.html`, behind Cloudflare.
- `deploy/nginx-example-tls.conf` — a reusable TLS snippet for a wildcard Cloudflare Origin certificate.

Replace `example.com` / `<your-server-ip>` with your own domain and origin before use.

For atomic VPS releases, run `deploy/promote-release.sh <uploaded-release-dir> [site-dir]` on the server. The script retains prior hashed assets before switching directories, so users with an older PWA tab do not hit missing dynamic chunks during an update.

## Project layout

```text
src/
  domain/        pure logic: color (CIEDE2000), conversion, focus, recommendations,
                 project stats, palette, paletteBrands, boards, dithering, matting, exporters (PNG/SVG/PDF/CSV)
  worker/        conversion.worker.ts — runs the pipeline off the main thread
  components/    Upload / Crop / Settings / Palette / ColorPickerPopover / Preview / Stats panels
  test/          vitest: domain, algorithms, matting, exporters, and UI tests
pindou-hub/      companion local + LAN bead inventory, OCR pattern recognition & sync app
deploy/          example nginx configs (static + TLS) & atomic release script
docs/DEVLOG.md   dev log: iteration history, deploy records, env & commands (Chinese)
docs/ITERATIONS.md  iteration specs with acceptance criteria (Chinese)
```

## Contributing & Security

- Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for development setup, test commands, and Conventional Commits PR guidelines.
- Read [`SECURITY.md`](SECURITY.md) for our client-side privacy guarantees, `pindou-hub` LAN security boundary (do not expose port `8787` to the public internet), and vulnerability reporting instructions.

## License

Licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Image2PinDouDesign Contributors`).

Bead color-chart data is reference material attributed to its source in `src/domain/palette.ts`; demo/sample images are not redistributed in this repo.
