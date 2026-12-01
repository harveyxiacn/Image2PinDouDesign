## 变更说明

请简述本次 PR 解决的问题、实现的功能或优化点（关联 Issue 如 `Closes #123`）。

## 变更类型

- [ ] `feat`：新功能
- [ ] `fix`：缺陷修复
- [ ] `docs`：文档或模板更新
- [ ] `refactor` / `perf`：代码重构或性能优化
- [ ] `test` / `ci`：测试或工作流调整
- [ ] `chore`：工程配置或维护

## 影响范围

- [ ] 根目录 Web Studio（`src/`）
- [ ] 拼豆仓（`pindou-hub/`）
- [ ] 文档 / CI / 仓库配置

## 测试与验证清单

请在提交前确认以下命令已在本地通过：

- [ ] 根目录：`npm test` 通过
- [ ] 根目录：`npx tsc -b && npx vite build` 通过
- [ ] 拼豆仓（若涉及 `src/domain/` 或 `pindou-hub/`）：`npm run build`、`node --test server/store.test.mjs` 及相关 Vitest 用例通过
- [ ] 确认未提交第三方参考图、私有数据（`pindou-hub/data/`）或本地工具缓存

## 截图 / 补充说明（可选）

若涉及界面或导出样式变化，请附上对比截图或说明。
