# 贡献指南（Contributing Guide）

感谢你对 **Pixel Beads Designer（拼豆图纸工坊）** 与 **拼豆仓（pindou-hub）** 的关注与支持！本文档说明如何在本地搭建开发环境、运行测试与构建，以及提交 Pull Request 的规范。

---

## 1. 开发环境准备

### 基础依赖

- **Node.js**：
  - 根目录 Web 工坊（`image2pindou-design`）：`^20.19.0 || >=22.12.0`
  - 拼豆仓（`pindou-hub`）：`>=22.13.0`（使用了内置 `node:sqlite`）
  - **推荐统一使用 Node.js 22 LTS（>=22.13.0）**，与 GitHub Actions CI 环境保持一致。
- **npm**：随 Node.js 22 附带。
- **可选（仅 Android 构建）**：JDK 21 与 Android SDK（用于 `pindou-hub` 的 Capacitor 8 调试包）。

### 安装依赖

```bash
# 1. 安装根目录 Web 工坊依赖
# 默认 postinstall 会下载约 100 MB 的自托管抠图模型到 public/bg-model/
# 如果仅开发转换逻辑或希望快速安装，可设置 BG_ASSETS_SKIP=1 跳过模型下载：
BG_ASSETS_SKIP=1 npm ci   # 或 npm install

# 2. 安装拼豆仓（pindou-hub）依赖
# postinstall 会自动复制离线 OCR 资源到 pindou-hub/web/public/ocr/
cd pindou-hub
npm ci                    # 或 npm install
```

> **Windows PowerShell 提示**：跳过模型下载可执行 `$env:BG_ASSETS_SKIP="1"; npm install`。

---

## 2. 项目目录结构

```text
Image2PinDouDesign/
├── src/                         # 拼豆图纸工坊（纯客户端 Web + PWA）
│   ├── domain/                  # 纯函数核心引擎：CIEDE2000、像素化、色卡/品牌映射、导出、抠图等
│   ├── worker/                  # Web Worker（离主线程图像转换管线）
│   ├── components/              # React UI 组件（画布、裁剪抠图、291 色可视化选色器、统计表等）
│   └── test/                    # Vitest 单元测试与组件测试
├── scripts/                     # 构建辅助脚本（copy-bg-assets.mjs）与浏览器冒烟脚本
├── deploy/                      # 静态托管 Nginx 示例配置与原子发布脚本
├── docs/                        # 设计文档、开发日志（DEVLOG.md）与迭代规格
├── pindou-hub/                  # 拼豆仓（本地 + 局域网协同伴侣应用，复用 ../src/domain）
│   ├── server/                  # Node HTTP 服务与 SQLite 存储（hub.mjs / store.mjs）
│   ├── web/src/                 # React 前端（图纸识别、图库、豆盒库存、采购方案、数据洞察）
│   ├── scripts/                 # OCR 资源复制、浏览器冒烟与 Android 构建脚本
│   └── data/                    # 运行时生成的本地数据（hub.db / blobs / config.json，已 gitignore）
└── .github/                     # CI 工作流与 Issue/PR 模板
```

---

## 3. 运行、测试与构建命令

### 3.1 根目录：拼豆图纸工坊（Web Studio）

```bash
# 启动开发服务器（http://localhost:5173）
npm run dev

# 开启可选的“从拼豆仓导入库存”入口进行本地调试
VITE_HUB_LINK=1 npm run dev

# 运行全量单元测试（Vitest）
npm test

# TypeScript 类型检查 + 生产构建（输出到 dist/）
npx tsc -b && npx vite build
# 或使用完整构建（包含 prebuild 模型检查；可用 BG_ASSETS_SKIP=1 跳过下载）：
BG_ASSETS_SKIP=1 npm run build

# 本地预览生产构建产物
npm run preview
```

### 3.2 子项目：拼豆仓（`pindou-hub/`）

```bash
cd pindou-hub

# 启动后端 Hub 服务（默认监听 0.0.0.0:8787）与前端开发服务器（5174）
npm start
npm run dev

# 类型检查与前端构建（输出到 pindou-hub/dist/）
npm run build

# 运行服务端测试（node:test）
npm run test:server
# 或单独运行存储层测试：
node --test server/store.test.mjs

# 运行前端全量测试（Vitest）
npm test
# 或运行核心回归子集：
npx vitest run --config web/vite.config.ts \
  src/test/hub-upgrades.test.ts \
  src/test/inventory.test.ts \
  src/test/build.test.ts \
  src/test/pricing.test.ts \
  src/test/purchase.test.ts
```

---

## 4. 代码提交规范（Conventional Commits）

本项目遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 规范，提交信息格式为：

```text
<type>(<scope>): <subject>
```

常用 `type` 说明：

- `feat`：新增功能或交互能力（例如 `feat(exporters): add vector SVG sheet export`）
- `fix`：缺陷修复（例如 `fix(color): preserve CIEDE2000 winner under Top-K prefilter`）
- `docs`：文档、注释、README、CHANGELOG 更新
- `refactor`：重构代码（不改变外部行为）
- `perf`：性能优化（如缓存、算法加速）
- `test`：补充或修正单元测试 / 集成测试
- `ci`：CI/CD 工作流或脚本调整
- `chore`：构建配置、依赖维护、`.gitignore` 等工程杂项

建议作用域（`scope`，可选）：`web`、`domain`、`exporters`、`palette`、`pindou-hub`、`server`、`ci`、`docs`。

---

## 5. Pull Request（PR）指南

1. **Fork 与分支**：从 `main` 分支拉取特性分支（如 `feat/svg-export` 或 `fix/hub-sync`）。
2. **保持改动聚焦**：一次 PR 只解决一个明确问题或交付一个独立功能；如同时修改 `src/domain/`，请确认是否影响到 `pindou-hub` 对 `@engine` 的复用。
3. **禁止提交私有与生成物**：切勿提交第三方参考图（`testimage/`、`docs/samples/`、`pindou-hub/拼豆图/`）、本地数据库（`pindou-hub/data/`）、抠图模型缓存（`public/bg-model/`）或 IDE/Agent 本地目录。
4. **提交前自检**：
   - 根目录运行 `npm test`、`npx tsc -b` 与 `npx vite build` 均通过；
   - 若涉及 `src/domain/` 或 `pindou-hub/`，请在 `pindou-hub/` 下同步运行 `npm run build`、`npm run test:server` 与相关 Vitest 用例。
5. **填写 PR 模板**：清晰描述改动动机、实现要点、测试结果以及（若涉及 UI）截图或说明。
