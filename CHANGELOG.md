# 更新日志（Changelog）

本文件按照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 规范记录 **Pixel Beads Designer（拼豆图纸工坊）** 与 **拼豆仓（pindou-hub）** 的重要版本与迭代演进，版本号遵循 [语义化版本（SemVer）](https://semver.org/lang/zh-CN/)。

---

## [Unreleased] - 2026-12-05

### Added（新增）

- **拼豆仓「缺色用库存代替」（`web/src/lib/shortageSwap.ts` + `components/pattern/ShortageSwap.tsx`）**：图纸某个颜色库存不够时，在「用量与库存」旁提示可用的相近色（只列「几乎一样 / 很接近 / 相近」，且扣掉其他计划图纸和本图自身用量后仍够用）；压箱底、富余多的颜色优先，帮你消化存货。可选「只换缺的部分」（按整块区域从小到大换，每块仍是一个颜色）或「全部换」，采用前看换色前后对比，多个缺色之间不会重复占用同一份库存。采用后图纸转为未核对并记下理由，可「恢复原色」；已完成 / 已扣库存 / 正在拼的图纸不允许直接换。

- **图纸卡片一键去背景**：每张有原图的图纸卡片新增「去背景」按钮，不用打开裁剪对话框；和裁剪对话框共用同一条处理流程（`buildDerivedImage`），结果作为新图纸加入、原图保留，卡片上显示进度，可「恢复原图」。
- **拼豆仓入库记录卖家**：库存流水新增可选 `sellerId`（旧版本忽略，服务端原样存取）。到货入库自动带上订单的卖家；单色入库和采购清单「买回来了」可选卖家，默认上次用的卖家，从不猜测。色号详情显示「最便宜：某卖家 ¥x/千颗」，成本面板新增「按卖家」花费与均价表（含「未记录卖家」一行）。

### Changed（优化与变更）

- **编辑大图更快**：编辑后只重画改动的格子（`src/domain/canvasLayers.ts`），208×208 图纸每次编辑主线程耗时约 63–172 ms → 10–15 ms；与整图重画逐像素一致。顺带修复拖动经过同色格子后格内色号被抹掉的问题。
- **智能分析卡默认收起**：只显示一行摘要和「一键采用 / 查看建议」，手机上设置标签不再被顶到第二屏。
- **转换提示不再顶动预览**：生成中和出错提示改为浮在预览上方；出错时给出下一步建议。用豆统计为空时按口径说明怎么做。
- **拼豆仓 390px 版面**：图库标题按钮同一行、「未核对」移到缩略图角上；补货明细、方案对比表、作品统计、总览数字、打印选项更紧凑；数字用等宽数字；触屏小按钮至少 40px；窄屏下库存格子的「缺 N」不再压住色号。

## [Unreleased] - 2026-12-04

### Added（新增）

- **草稿存入 IndexedDB（`src/domain/draftStorage.ts` + `drafts.ts` 的 `DraftPersister`）**：草稿矩阵按游程编码保存，6 张 208×208 草稿约 1.3 MB → 0.14 MB；编辑防抖 500 ms、页面隐藏时立即写入；旧 localStorage 草稿自动迁移，IndexedDB 不可用时沿用 localStorage。
- **肤色 / 高光保护（`src/domain/saliency.ts`）**：限色时，小面积肤色和高光若会被大色块吞掉，在不增加颜色数的前提下替换一个最冗余的颜色；4 张测试图 36 种组合中 32 种结果不变。
- **AI 抠图结果清理（`src/domain/mask.ts`）**：去掉零星噪点、远离主体的小块和主体内的小洞，半透明边缘不改。
- **「用豆」颜色占比条（`src/components/ColorShareBar.tsx`）**：显示「N 色 · 前 5 色占 X%」和按豆子颜色着色的占比条，可用键盘聚焦查看每段。
- **拼豆仓单色数据（`web/src/lib/colorStats.ts`）**：色号详情新增库存走势小图、月均用量、按现在用法还够用多少天、平均 / 最近单价；记录太少时直接说明。
- **拼豆仓「压箱底的颜色」**：数据洞察列出库存 ≥ 200 颗、90 天没用也没买、没有计划用到的颜色，按估值排序，点开即看详情。

### Changed（优化与变更）

- 次要按钮加描边、移动端色卡选择 / 滑块 / 裁剪步骤切换触控区 44px、预览底部说明不再别扭换行。

## [Unreleased 前一批] - 2026-12-03

### Added（新增）

- **原图擦除 / 去水印（`src/domain/sourceCleanup.ts` + `src/components/SourceCleanupPanel.tsx`）**：裁剪对话框新增「3. 擦除水印」步骤，涂抹水印、文字或杂物后按四周颜色修复；支持画笔粗细、原图 / 擦除后对比、逐笔撤销与全部还原，只修改本次生成的副本。
- **图纸体检（`src/domain/patternHealth.ts` + `src/components/PatternHealthCard.tsx`）**：在「用豆」页检测近似色（CIEDE2000 ≤ 4）、零散色（≤ 3 颗且有相近常用色）与孤豆，给出 0–100 健康分，并可按勾选项合并/清理，整步可撤销。
- **制作与整包估算（`src/domain/patternEstimate.ts` + `src/components/PatternEstimateCard.tsx`）**：按颗数、颜色数与分板数估算拼装工时；按 500 / 1200 / 4000 颗整包为每个色号选择最少溢出的购买方案，汇总购买量、溢出颗数与所需拼豆板。
- **拼豆仓成本与库存估值（`pindou-hub`）**：`patternCost.ts` 新增 `costStats`，按色号移动加权入库均价计算库存估值、累计采购、每千颗均价、已完成作品平均材料成本与最值钱色号；「数据洞察」新增「成本与库存估值」面板，无价格时提示补填而不是显示 0。

### Fixed（修复）

- **拼豆仓识别面板 Hooks 顺序（React #310）**：`RecognizePanel` 的 `nonLegendCodes` `useMemo` 原先位于「未选图」提前 return 之后，选图后 hook 数量变化会导致整页崩溃；已移到所有 hook 区域并加注释说明。
- **冒烟覆盖**：工坊冒烟新增擦除水印拖笔与图纸体检 / 制作估算检查；拼豆仓冒烟新增成本面板检查。

---

## [1.0.0] - 2026-12-01

首个正式开源交付版本，涵盖纯客户端「拼豆图纸工坊」与局域网伴侣应用「拼豆仓（pindou-hub）」，并完善开源工程与 CI 基础设施。

### Added（新增）

- **291 色可视化选色器（`src/components/ColorPickerPopover.tsx`）**：画布编辑态新增可视化色板弹出选择器，支持关键词搜索（色号 / 中文名）及按「已用 / 全部 / A~M 色系」标签页快速筛选。
- **矢量 SVG 图纸导出（`src/domain/exporters.ts`）**：支持一键导出纯矢量 SVG 拼豆图纸（`designToSvg` / `downloadSvg`），含四边坐标、5 格辅助线、分板粗线及色号统计图例，无弹窗拦截且支持任意倍率清晰打印。
- **跨品牌色卡对照引擎（`src/domain/paletteBrands.ts`）**：支持 MARD（291 色）、Coco / 漫漫、Artkal S/C、Perler、Hama 之间的跨品牌定义与基于 CIEDE2000 的等效色号匹配（`findBrandEquivalent` / `mapMatrixToBrand`）。
- **开源工程与 CI 基础设施**：
  - 新增 MIT `LICENSE`、`CONTRIBUTING.md`、`SECURITY.md` 与 `CHANGELOG.md`。
  - 完善 `.github/workflows/ci.yml`（Node 22 并行运行 `web-studio` 与 `pindou-hub` 的构建与测试）以及 Issue / PR 模板。
  - 完善 `.gitignore`，隔离本地工具缓存（`.claude/`、`.vscode/`、`analysis/`、`pindou-hub/node-compile-cache/` 等）与数据库备份（`pindou-hub/data/hub.db.bak-*`）。
- **编辑态常驻色号与高清 PNG 图纸导出**：编辑格子时支持常驻显示并自动放大至清晰可读；PNG 导出包含 5/10 格黑线、分板边界、四边坐标与用量图例。
- **拼豆仓可选库存联动入口**：通过构建变量 `VITE_HUB_LINK=1` 开启“从拼豆仓导入库存”，支持读取 `pindou-hub` 导出的库存 CSV。

### Changed（优化与变更）

- **CIEDE2000 大图转换加速（`src/domain/color.ts`）**：`findNearestPaletteColor` 引入按色板隔离的 RGB 缓存与 ΔE\*76 Top-24 候选粗筛，再执行完整 CIEDE2000 精排，在保持感知匹配精度一致的前提下显著提升大图转换速度。
- **按库存替换连通域保护（`src/domain/inventoryFit.ts`）**：缺色替换时优先处理较小独立连通块，避免拆散主体大片同色区域。
- **平滑过滤尊重可用色号范围（`src/domain/conversion.ts`）**：中值平滑阶段严格限制在 `allowedColorCodes` 允许色卡集合内。

---

## [0.9.0] - 2026-11-16（开源前主要迭代里程碑）

### Added（新增）

- **自托管抠图模型与本地去背景引擎**：
  - 安装脚本 `scripts/copy-bg-assets.mjs` 拉取固定版本 `@imgly/background-removal-data@1.7.0`（校验 SHA-256）至 `public/bg-model/`，运行时零第三方请求，支持 PWA 离线缓存。
  - 新增本地 Lab 色彩空间抠图引擎（`src/domain/matting.ts`），支持纯色/双色/渐变背景快速去除、保守/标准/强力档位与点选擦除/保留修正。
- **键盘、鼠标与触控全交互（`src/domain/viewGestures.ts`）**：支持 `Ctrl+V` 粘贴图片、单键工具切换（`V/B/G/I/E/M`）、`Ctrl+滚轮` 光标居中缩放（50%–400%）、双指缩放平移与重新生成时手工修改入撤销栈。
- **拼豆仓（`pindou-hub`）增强**：
  - 完善图例 OCR 离线识别与信任度分级、复核格子编辑器（画笔/橡皮/取色/拖动补格/撤销重做）。
  - 新增入库计价（整数「分」分摊）、补货预告、卖家资料与在途订单管理、完工记录与作品集、分板打印与按库存换色。
  - 新增同步数据库 `epoch` 校验、高水位游标恢复、分块上传与浏览器还原演练脚本（`scripts/run-restore-drill.ps1`）。

### Security（安全加固）

- **Hub 服务端安全边界加固（`pindou-hub/server/hub.mjs`）**：为 `/api/local-token` 增加本机回环 IP 与 `Host`/`Origin` 校验以防范 DNS Rebinding 与跨站读取；加入静态资源路径穿越防护、流式请求体上限控制及配对失败限流（连续 5 次失败锁定 1 分钟）。

---

## [0.8.0] - 2026-11-03（工作台重构与官方色卡校对）

### Added（新增）

- **三栏工作台与欢迎页架构**：新增 `WelcomeScreen`、`DesignGallery`、`BoardPicker` 与分标签页检查器（尺寸 / 颜色 / 效果 / 用豆），支持整窗文件拖拽投放与移动端底部导航。
- **官方 MARD 零售套装与 291 色校对**：对照 `mard_color_sheet` 校对 221 标准色与 70 扩展色（共 291 色），提供 24 至 265 色官方零售套装与全部 291 色。
- **完整图纸编辑器与按板制作助手**：新增油漆桶、矩形框选（复制/剪切/粘贴/填充/清空）、对称画笔/橡皮、整图换色、按板打卡制作进度持久化与 `.pindou.json` / 库存 CSV 导入导出。
- **PWA 更新提示**：`vite-plugin-pwa` 切换为 `prompt` 模式，发现新版本时提示用户刷新。

---

## [0.7.0] - 2026-09-07（早期核心能力演进）

### Added（新增）

- **核心转换引擎**：手写 sRGB → CIE Lab → CIEDE2000（Sharma, Wu & Dalal 2005）色差公式与基准向量单元测试；Web Worker 离主线程转换管线。
- **智能裁剪与算法优化**：焦点检测与黄金分割裁剪窗口、像素画基础周期/半周期网格恢复、边缘感知像素化（`sampleEdgeAware`）、孤豆清理、显著度感知限色及 Floyd-Steinberg / Bayer 有序抖动。
- **精细角色图纸生成**：支持多档比例尺寸（最高 156 针，自定义最高 208 针）、独立图片配置与多方案副本比较。
