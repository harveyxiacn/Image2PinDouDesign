import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, PageSkeleton, Sheet, ToastHost, useRoute } from "./components/ui";
import { useData } from "./lib/db";
import { useSyncState } from "./lib/sync";
import { isActive } from "./lib/inventory";
import { globalKey, groupsForRoute } from "./lib/shortcuts";
import "./shell-more.css";
import "./components/build/shell.css";

const Dashboard = lazy(() => import("./pages/Dashboard"));
const AddPattern = lazy(() => import("./pages/AddPattern"));
const Gallery = lazy(() => import("./pages/Gallery"));
const PatternDetail = lazy(() => import("./pages/PatternDetail"));
const Inventory = lazy(() => import("./pages/Inventory"));
const Shopping = lazy(() => import("./pages/Shopping"));
const Purchase = lazy(() => import("./pages/Purchase"));
const Insights = lazy(() => import("./pages/Insights"));
const Works = lazy(() => import("./pages/Works"));
const Queue = lazy(() => import("./pages/Queue"));
const Build = lazy(() => import("./pages/Build"));
const PrintPattern = lazy(() => import("./pages/PrintPattern"));
const History = lazy(() => import("./pages/History"));
const Verify = lazy(() => import("./pages/Verify"));
const Settings = lazy(() => import("./pages/Settings"));

type NavItem = { href: string; label: string; icon: string; match: (p: string) => boolean };
const NAV: NavItem[] = [
  { href: "#/", label: "总览", icon: "home", match: (p) => p === "/" || p === "" },
  { href: "#/gallery", label: "图库", icon: "gallery", match: (p) => p.startsWith("/gallery") || p.startsWith("/pattern") },
  { href: "#/inventory", label: "豆盒库存", icon: "box", match: (p) => p.startsWith("/inventory") },
  { href: "#/shopping", label: "采购清单", icon: "cart", match: (p) => p.startsWith("/shopping") },
  { href: "#/queue", label: "接下来拼", icon: "wand", match: (p) => p.startsWith("/queue") },
  { href: "#/purchase", label: "采购方案", icon: "sparkle", match: (p) => p.startsWith("/purchase") },
  { href: "#/insights", label: "数据洞察", icon: "chart", match: (p) => p.startsWith("/insights") },
  { href: "#/works", label: "作品集", icon: "check", match: (p) => p.startsWith("/works") },
  { href: "#/history", label: "记录", icon: "history", match: (p) => p.startsWith("/history") },
  { href: "#/settings", label: "同步与设置", icon: "sync", match: (p) => p.startsWith("/settings") }
];

/** 手机底栏「更多」收纳的页面（采购清单已提升至底栏一级入口）。 */
const MORE: { href: string; desc: string }[] = [
  { href: "#/queue", desc: "挑好接下来想拼的图纸，看够不够拼、要不要补货" },
  { href: "#/purchase", desc: "对比不同买法，看哪种更省" },
  { href: "#/insights", desc: "用量、花费与库存趋势" },
  { href: "#/works", desc: "做完的作品、照片和完成日期" },
  { href: "#/history", desc: "入库、消耗、盘点的流水" },
  { href: "#/settings", desc: "连接电脑 Hub、备份与偏好" }
];
const moreItem = (href: string) => NAV.find((n) => n.href === href)!;
const moreMatch = (p: string) => MORE.some((m) => moreItem(m.href).match(p));

function SyncLine() {
  const sync = useSyncState();
  const label = sync.phase === "unpaired" ? "仅本机" : sync.phase === "syncing" ? "同步中" : sync.phase === "error" ? "同步失败" : sync.phase === "offline" ? "离线" : "已同步";
  return (
    <div className="more-sync" role="status">
      <span className={`sync-dot ${sync.phase}`} />
      <span>{label}{sync.hubName ? ` · ${sync.hubName}` : ""}{sync.message && sync.phase !== "idle" && sync.phase !== "unpaired" ? ` · ${sync.message}` : ""}</span>
    </div>
  );
}

/** 页面模块加载/渲染失败时只替换主区域：侧栏与导航保留；换路由（resetKey 变化）即复位。不自动刷新，避免丢未保存的编辑。 */
const isChunkError = (e: unknown) => /dynamically imported module|importing a module script|loading chunk|loading css chunk|preload css/i.test(String((e as { message?: string } | null)?.message ?? e));
class RouteErrorBoundary extends Component<{ resetKey: string; children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error: error ?? new Error("unknown") }; }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    const stale = isChunkError(this.state.error);
    return (
      <div className="page-enter" role="alert" style={{ maxWidth: 520, margin: "12vh auto", padding: "0 20px", textAlign: "center" }}>
        <h1 tabIndex={-1} style={{ fontSize: 20, margin: "0 0 10px" }}>{stale ? "这个页面没能加载" : "这个页面出错了"}</h1>
        <p className="meta" style={{ margin: "0 0 18px", lineHeight: 1.7 }}>
          {stale ? "页面文件未能载入，应用可能刚刚更新。" : "页面遇到了问题。"}
          可以切换到其他页面，或刷新后重试。
        </p>
        <button type="button" className="btn btn-iron" onClick={() => location.reload()}>刷新页面</button>
      </div>
    );
  }
}

function Page() {
  const route = useRoute();
  const [head, id] = route.parts;
  switch (head) {
    case undefined: return <Dashboard />;
    case "add": return <AddPattern />;
    case "gallery": return <Gallery />;
    case "pattern": return <PatternDetail id={id ?? ""} />;
    case "inventory": return <Inventory />;
    case "shopping": return <Shopping />;
    case "purchase": return <Purchase />;
    case "insights": return <Insights />;
    case "works": return <Works />;
    case "queue": return <Queue />;
    case "history": return <History />;
    case "build": return <Build id={id ?? ""} />;
    case "verify": return <Verify />;
    case "print": return <PrintPattern id={id ?? ""} />;
    case "settings": return <Settings />;
    default: return <Dashboard />;
  }
}

const TITLES: Record<string, string> = {
  "": "总览", add: "添加图纸", gallery: "图库", pattern: "图纸详情", inventory: "豆盒库存",
  shopping: "采购清单", purchase: "采购方案", insights: "数据洞察", works: "作品集", queue: "接下来拼", history: "记录", build: "拼装模式", print: "打印分板图纸", verify: "快速核对", settings: "同步与设置"
};

/** 路由切换：更新标签页标题，并把焦点移到新页面的 h1（键盘/读屏用户知道已到新页面）。首次载入不抢焦点。 */
function useRouteFocus(path: string, head: string | undefined) {
  const first = useRef(true);
  useEffect(() => {
    document.title = `${TITLES[head ?? ""] ?? "拼豆仓"} · 拼豆仓`;
    if (first.current) { first.current = false; return; }
    let tries = 0;
    const focusHeading = () => {
      const h1 = document.querySelector<HTMLElement>("#main h1");
      if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); return; }
      if (tries++ < 20) window.setTimeout(focusHeading, 50); // 懒加载页面还没渲染完
    };
    focusHeading();
  }, [path, head]);
}

/** 桌面快捷键：/ 搜索，? 帮助，g 然后字母 跳页（判断逻辑见 lib/shortcuts.ts）。弹层打开时不响应。 */
function focusSearch(): boolean {
  const el = Array.from(document.querySelectorAll<HTMLInputElement>('#main [data-quick-search], #main input[type="search"]')).find((x) => x.offsetParent !== null && !x.disabled);
  if (!el) return false;
  el.focus();
  el.select?.();
  return true;
}
function useGlobalKeys(openHelp: () => void) {
  const pending = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const helpRef = useRef(openHelp);
  helpRef.current = openHelp;
  useEffect(() => {
    // 捕获阶段：先于各页面自己的键盘处理，处理过的键会 preventDefault，页面的 defaultPrevented 判断就会跳过
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) { pending.current = false; return; }
      const r = globalKey(e, e.target as HTMLElement | null, pending.current);
      pending.current = r.pendingG;
      window.clearTimeout(timer.current);
      if (r.pendingG) timer.current = window.setTimeout(() => { pending.current = false; }, 1200);
      const a = r.action;
      if (!a) return;
      e.preventDefault();
      if (a.type === "help") helpRef.current();
      else if (a.type === "goto") { location.hash = a.href; }
      else if (a.type === "focusSearch" && !focusSearch()) {
        // 当前页没有搜索框：去图库，等页面出来再聚焦
        location.hash = "#/gallery";
        let tries = 0;
        const wait = () => { if (focusSearch()) return; if (tries++ < 30) window.setTimeout(wait, 80); };
        window.setTimeout(wait, 200);
      }
    };
    const onOpen = () => helpRef.current();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pindou:shortcuts", onOpen);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("pindou:shortcuts", onOpen); window.clearTimeout(timer.current); };
  }, []);
}

function ShortcutHelp({ head, onClose }: { head: string | undefined; onClose: () => void }) {
  return (
    <Sheet title="键盘快捷键" onClose={onClose}>
      <div className="kb" data-shortcut-help>
        <p className="meta">在输入框里打字时快捷键不会触发。手机上不需要快捷键：单指点按 / 拖动，双指缩放。</p>
        {groupsForRoute(head).map((g) => (
          <section key={g.id} className="kb-group" data-shortcut-group={g.id}>
            <h4>{g.title}</h4>
            <dl>
              {g.rows.map((r) => (
                <div className="kb-row" key={r.keys.join("|")}>
                  <dt>{r.keys.map((k, i) => <span key={k}>{i ? <i aria-hidden="true"> / </i> : null}<kbd>{k}</kbd></span>)}</dt>
                  <dd>{r.desc}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Sheet>
  );
}

function SyncBadge() {
  const sync = useSyncState();
  const label = sync.phase === "unpaired" ? "仅本机" : sync.phase === "syncing" ? "同步中" : sync.phase === "error" ? "同步失败" : sync.phase === "offline" ? "离线" : "已同步";
  return (
    <a className="nav-link" href="#/settings" title={sync.message} style={{ height: "auto", minHeight: 40, padding: "6px 10px" }}>
      <span className={`sync-dot ${sync.phase}`} />
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0, lineHeight: 1.25 }}>
        <span style={{ whiteSpace: "nowrap" }}>{label}</span>
        {sync.hubName ? <span className="meta" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sync.hubName}</span> : null}
      </span>
    </a>
  );
}

export default function App() {
  const route = useRoute();
  const data = useData();
  const planned = data.patterns.filter(isActive).length;
  const path = route.path;
  useRouteFocus(path, route.parts[0]);
  const [more, setMore] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => { setMore(false); }, [path]);
  useGlobalKeys(() => setHelp(true));
  return (
    <div className="shell" data-fullscreen={route.parts[0] === "build" ? "true" : undefined}>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>跳到主要内容</a>
      <nav className="rail" aria-label="主导航">
        <div className="brand">
          <svg width="28" height="28" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="var(--ink)" /><circle cx="32" cy="32" r="20" fill="var(--iron)" /><circle cx="32" cy="32" r="8" fill="var(--ink)" /></svg>
          <div>拼豆仓<small>图纸 · 豆盒 · 采购</small></div>
        </div>
        <a className="btn btn-iron rail-add" href="#/add"><Icon name="plus" />添加图纸</a>
        <div className="rail-nav">
          {NAV.map((item) => (
            <a key={item.href} className="nav-link" href={item.href} aria-current={item.match(path) ? "page" : undefined}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {item.href === "#/gallery" && planned ? <span className="count num">{planned} 计划</span> : null}
            </a>
          ))}
        </div>
        <div className="rail-foot">
          <button type="button" className="nav-link kb-open" onClick={() => setHelp(true)} title="键盘快捷键（?）" aria-keyshortcuts="?" data-shortcut-open>
            <kbd>?</kbd><span>键盘快捷键</span>
          </button>
          <SyncBadge />
        </div>
      </nav>

      <main className="main" id="main" tabIndex={-1} style={{ outline: "none" }}>
        {data.ready ? (
          <RouteErrorBoundary resetKey={path}>
            <Suspense fallback={<PageSkeleton />}>
              <div className="page-enter" key={route.parts[0] ?? "home"}><Page /></div>
            </Suspense>
          </RouteErrorBoundary>
        ) : <PageSkeleton />}
      </main>

      <nav className="tabbar" aria-label="主导航">
        <a href="#/" aria-current={NAV[0].match(path) ? "page" : undefined}><Icon name="home" />总览</a>
        <a href="#/gallery" aria-current={NAV[1].match(path) ? "page" : undefined}><Icon name="gallery" />图库</a>
        <a href="#/add" className="tab-add" aria-label="添加图纸" aria-current={path.startsWith("/add") ? "page" : undefined}><span className="plus"><Icon name="plus" /></span></a>
        <a href="#/inventory" aria-current={NAV[2].match(path) ? "page" : undefined}><Icon name="box" />库存</a>
        <a href="#/shopping" aria-current={NAV[3].match(path) ? "page" : undefined}><Icon name="cart" />采购</a>
        <button type="button" className="tab-more" aria-haspopup="dialog" aria-current={moreMatch(path) ? "page" : undefined} onClick={() => setMore(true)}><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="18.5" cy="12" r="1.7" /></svg>更多</button>
      </nav>
      {more ? (
        <Sheet title="更多" onClose={() => setMore(false)} footer={<SyncLine />}>
          <ul className="more-list">
            {MORE.map((m) => {
              const item = moreItem(m.href);
              return (
                <li key={m.href}>
                  <a className="more-row" href={m.href} aria-current={item.match(path) ? "page" : undefined}>
                    <Icon name={item.icon} />
                    <span className="more-text"><b>{item.label}</b><small>{m.desc}</small></span>
                    <Icon name="chevron" size={16} />
                  </a>
                </li>
              );
            })}
          </ul>
        </Sheet>
      ) : null}
      {help ? <ShortcutHelp head={route.parts[0]} onClose={() => setHelp(false)} /> : null}
      <ToastHost />
    </div>
  );
}
