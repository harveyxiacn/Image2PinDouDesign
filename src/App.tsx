import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { CropDialog, type CropFractions } from "./components/CropDialog";
import type { MattingSettings } from "./components/BackgroundMattingPanel";
import { DesignGallery } from "./components/DesignGallery";
import { DesignPreview } from "./components/DesignPreview";
import { Dialog } from "./components/Dialog";
import { ShortcutHelp } from "./components/ShortcutHelp";
import { firstImageIndex, pastedImageName, resolveShortcut, shouldHandlePasteImage } from "./domain/viewGestures";
import { DropOverlay } from "./components/DropOverlay";
import { INSPECTOR_TABS, Inspector, type InspectorTab } from "./components/Inspector";
import { PalettePanel } from "./components/PalettePanel";
import { ColorSettings, EffectSettings, RecommendDiffList, RecommendationCard, SizeSettings, type UiSettings } from "./components/SettingsPanel";
import { InventoryFitCard, type FitTolerance } from "./components/InventoryFitCard";
import { PatternEstimateCard, ProjectEstimate } from "./components/PatternEstimateCard";
import { PatternHealthCard } from "./components/PatternHealthCard";
import { SmartAdvisorCard } from "./components/SmartAdvisorCard";
import { fitDesignToInventory } from "./domain/inventoryFit";
import { adviseForSource } from "./domain/smartAdvisor";
import { StatsTable } from "./components/StatsTable";
import { ToastRegion, useToasts } from "./components/Toasts";
import { UploadPanel } from "./components/UploadPanel";
import { UpdateBanner } from "./components/UpdateBanner";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { IconCrop, IconDroplet, IconEdit, IconGrid, IconPlus, IconRotateCcw, IconSettings, IconSliders } from "./components/icons";
import { removeBackgroundSmart, type RemovalProgress } from "./domain/backgroundRemoval";
import { translateEdits } from "./domain/matting";
import { DEFAULT_SETTINGS, resolveBoardSize, resolveTilePins, toConversionSettings } from "./domain/settings";
import { getDesignSizeOptions, getSmartSizeDescription, type DesignSizeOption } from "./domain/designSizing";
import { autoCropToContent, cropPixelSource, rectFromFractions } from "./domain/crop";
import { applyCleanupStrokes, type CleanupStroke } from "./domain/sourceCleanup";
import { countsToCsv, downloadBlob, downloadSvg, downloadTextFile, openPrintableSheet } from "./domain/exporters";
import { applyConversionMessage, cancelConversionTask, createConversionCoordinator, type ConversionCoordinatorState, type ConversionTaskProgress } from "./domain/conversionCoordinator";
import { loadDesignDrafts, DraftPersister, DRAFTS_STORAGE_KEY, MAX_LOCAL_DRAFTS } from "./domain/drafts";
import { imageFileToPixelSource, pixelSourceToDataUrl } from "./domain/image";
import { computeCropRect, type FocusPoint } from "./domain/focus";
import { aggregateCounts, countDesignsBySource, type StatsSourceFilter } from "./domain/projectStats";
import { analyzeSource, applyStylePreset, recommendSettings, type RecommendedSettings, type StylePresetId } from "./domain/recommend";
import { computeShortfall, loadOwnedInventory, ownedToAllowedCodes, persistOwnedInventory, setOwnedCount, type OwnedInventory } from "./domain/shortfall";
import { sanitizeBoardPins } from "./domain/boards";
import { MARD_PALETTE } from "./domain/palette";
import type { BeadBrandId } from "./domain/paletteBrands";
import { PALETTE_KITS, getPaletteKit, loadPaletteKitId, paletteForKit, persistPaletteKitId, resolveAllowedCodes } from "./domain/paletteKits";
import { getHighResolutionCellSize, renderDesignToBlob } from "./domain/rendering";
import type { BeadDesign, PixelSource } from "./domain/types";
import { applyCellPatch, designWithMatrix, mirrorDesignHorizontally, replaceDesignCell, replaceDesignCells, type CellPatch } from "./domain/workbench";
import { replaceInventoryFromHub } from "./domain/hubInventory";
import { PROJECT_FILE_EXTENSION, buildProjectFile, inventoryToCsv, parseInventoryCsv, parseProjectFile } from "./domain/projectFile";
import type { ConversionRequest, ConversionResponse } from "./worker/conversion.worker";

type UploadedImage = {
  id: string;
  fileName: string;
  source: PixelSource;
  previewUrl: string;
  settings: UiSettings;
};

const VALID_COLOR_CODES = new Set(MARD_PALETTE.map((color) => color.code));
const ChartRecognition = lazy(() => import("./components/ChartRecognition"));
// 局域网构建开启库存导入和豆仓操作提示。公开版只提供通用的用量复制。
const HUB_LINK_ENABLED = import.meta.env.VITE_HUB_LINK === "1";
const STATS_SOURCE_LABELS: Record<StatsSourceFilter, string> = {
  all: "全部图纸",
  projects: "正式项目",
  drafts: "本机草稿"
};

type EditHistory = {
  past: BeadDesign[];
  future: BeadDesign[];
};

const MAX_EDIT_HISTORY = 30;
// 聚焦时会自己处理 Ctrl+Z 的文本类 input 类型。
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set(["text", "number", "search", "email", "url", "tel", "password"]);

export default function App() {
  const [uploadSettings, setUploadSettings] = useState<UiSettings>(DEFAULT_SETTINGS);
  const [images, setImages] = useState<UploadedImage[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isConverting, setIsConverting] = useState(false);
  const [designs, setDesigns] = useState<BeadDesign[]>(() => loadDesignDrafts(VALID_COLOR_CODES));
  const [error, setError] = useState<string | null>(null);
  const [inventory, setInventory] = useState<OwnedInventory>(() => loadOwnedInventory(VALID_COLOR_CODES));
  const [paletteKitId, setPaletteKitId] = useState<string>(() => loadPaletteKitId());
  const [cropImageId, setCropImageId] = useState<string | null>(null);
  const [cropBusy, setCropBusy] = useState(false);
  const [cropProgress, setCropProgress] = useState<RemovalProgress | null>(null);
  // 图纸栏一键去背景：正在处理的图片 id、进度，以及“抠图结果 → 原图”的对应（用于恢复原图）。
  const [bgBusyId, setBgBusyId] = useState<string | null>(null);
  const [bgProgress, setBgProgress] = useState<RemovalProgress | null>(null);
  const [bgOrigins, setBgOrigins] = useState<Record<string, string>>({});
  const [isExportingPng, setIsExportingPng] = useState(false);
  const [editHistories, setEditHistories] = useState<Record<string, EditHistory>>({});
  const [conversionProgress, setConversionProgress] = useState<Record<string, ConversionTaskProgress>>({});
  const [sourceFilter, setSourceFilter] = useState<StatsSourceFilter>("all");
  const [compareBrandId, setCompareBrandId] = useState<BeadBrandId>("mard");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("size");
  const [mobileNavTarget, setMobileNavTarget] = useState<"stage" | InspectorTab>("stage");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [recognitionOpen, setRecognitionOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [fitTolerance, setFitTolerance] = useState<FitTolerance>(8);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const inventoryInputRef = useRef<HTMLInputElement | null>(null);
  const hubInventoryInputRef = useRef<HTMLInputElement | null>(null);
  const { toasts, notify, dismiss } = useToasts();

  const workerRef = useRef<Worker | null>(null);
  const generationRef = useRef(0);
  // 当前转换代次的协调器状态；取消按钮经由它登记已放弃的任务 id。
  const conversionCoordinatorRef = useRef<ConversionCoordinatorState | null>(null);
  const generatedDesignsRef = useRef(new Map<string, BeadDesign>());
  const localDraftsRef = useRef<BeadDesign[]>(designs);
  const localDraftIdsRef = useRef(new Set(designs.map((design) => design.id)));
  const savedCopyIdsRef = useRef(new Map<string, string>());
  // 草稿持久化：IndexedDB 可用时防抖写入，否则与旧版一样同步写 localStorage。
  const draftPersisterRef = useRef<DraftPersister | null>(null);
  if (draftPersisterRef.current === null) draftPersisterRef.current = new DraftPersister();
  const draftPersister = draftPersisterRef.current;
  const convertedInputsRef = useRef(new Map<string, { source: PixelSource; key: string }>());

  const activeDesign = designs.find((design) => design.id === activeId)
    ?? (images.some((image) => image.id === activeId) ? undefined : designs[0]);
  const activeImage = images.find((image) => image.id === activeId)
    ?? images.find((image) => image.id === activeDesign?.id);
  const settings = activeImage?.settings ?? uploadSettings;
  const setSettings = (update: UiSettings | ((current: UiSettings) => UiSettings)) => {
    const apply = (current: UiSettings) => typeof update === "function" ? update(current) : update;
    if (activeImage) {
      setImages((current) => current.map((image) => image.id === activeImage.id
        ? { ...image, settings: apply(image.settings) } : image));
    } else {
      setUploadSettings(apply);
    }
  };

  useEffect(() => {
    persistOwnedInventory(inventory);
  }, [inventory]);

  useEffect(() => {
    persistPaletteKitId(paletteKitId);
  }, [paletteKitId]);

  // 草稿存储升级：启动后从 IndexedDB 读取（并把旧 localStorage 草稿迁移进去），
  // 页面隐藏/关闭时冲刷未写入的编辑。IndexedDB 不可用时整段为空操作。
  useEffect(() => {
    if (!draftPersister.available) return undefined;
    let cancelled = false;
    void draftPersister.load(VALID_COLOR_CODES).then((loaded) => {
      if (cancelled) return;
      const knownIds = localDraftIdsRef.current;
      const extras = loaded.filter((draft) => !knownIds.has(draft.id))
        .slice(0, Math.max(0, MAX_LOCAL_DRAFTS - localDraftsRef.current.length));
      if (extras.length === 0) return;
      const oldIds = knownIds;
      localDraftsRef.current = [...localDraftsRef.current, ...extras];
      localDraftIdsRef.current = new Set(localDraftsRef.current.map((draft) => draft.id));
      setDesigns((current) => [
        ...current.filter((design) => oldIds.has(design.id)),
        ...extras,
        ...current.filter((design) => !oldIds.has(design.id))
      ]);
      // 启动前已有编辑排队时，保证最终写入的是合并后的完整集合。
      draftPersister.schedule(localDraftsRef.current);
    });
    const flush = () => draftPersister.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [draftPersister]);

  const boardSize = resolveBoardSize(settings);
  // v2 库存：限制模式开启时取 owned>0 的色号集合；引用随 inventory 变化，保持转换 effect 依赖稳定。
  // 可用色号 = 所选色卡套装 ∩ 库存（库存模式开启时）；套装为全部 291 色且不限库存时为 null。
  const activeKit = getPaletteKit(paletteKitId);
  const kitPalette = useMemo(() => paletteForKit(activeKit), [activeKit]);
  const allowedCodes = resolveAllowedCodes(activeKit, inventory.restrictEnabled ? ownedToAllowedCodes(inventory) : null);
  const allowedCodesKey = allowedCodes === null ? null : allowedCodes.join(",");
  const allowedCodesArray = useMemo(() => allowedCodesKey === null ? null : allowedCodesKey.split(",").filter(Boolean), [allowedCodesKey]);

  const recommendationImage = activeImage;

  // 一键推荐：分析当前正在编辑的图片，避免裁剪/去背后仍沿用首张原图的判断。
  const recommendationAnalysis = useMemo(
    () => (recommendationImage ? analyzeSource(recommendationImage.source) : null),
    [recommendationImage?.source]
  );
  const recommendation = useMemo(
    () => (recommendationAnalysis ? recommendSettings(recommendationAnalysis) : null),
    [recommendationAnalysis]
  );
  const sizeOptions = useMemo(() => recommendationImage
    ? getDesignSizeOptions(recommendationImage.source, settings.autoFrame, settings.ignoreWhiteBg) : undefined,
  [recommendationImage?.source, settings.autoFrame, settings.ignoreWhiteBg]);
  // 紧贴主体后的宽高比：用最大的尺寸档位反推，和图纸实际比例一致。
  const subjectAspectRatio = useMemo(() => {
    const reference = sizeOptions?.[sizeOptions.length - 1];
    return reference ? reference.width / reference.height : recommendationAnalysis?.aspectRatio ?? null;
  }, [recommendationAnalysis?.aspectRatio, sizeOptions]);
  const smartSizeHint = useMemo(() => settings.boardPreset === "smart" && recommendationImage
    ? getSmartSizeDescription(recommendationImage.source, settings.autoFrame, settings.ignoreWhiteBg) : null,
  [recommendationImage?.source, settings.boardPreset, settings.autoFrame, settings.ignoreWhiteBg]);

  // 单个常驻 Worker，把整张图的转换搬离主线程；组件卸载时回收。
  useEffect(() => {
    if (typeof Worker === "undefined") {
      return;
    }
    const worker = new Worker(new URL("./worker/conversion.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  // 输入（图片 / 影响转换的设置）变化时，防抖后把每张图派给 Worker 转换。
  // 用 generation 令牌丢弃过期结果，避免快速调参时的竞态。showLabels 只影响渲染、不在依赖内。
  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) {
      return;
    }
    if (images.length === 0) {
      generationRef.current += 1;
      conversionCoordinatorRef.current = null;
      setConversionProgress({});
      setDesigns((current) => current.filter((design) => localDraftIdsRef.current.has(design.id)));
      setEditHistories({});
      generatedDesignsRef.current.clear();
      convertedInputsRef.current.clear();
      setIsConverting(false);
      return;
    }

    const pendingImages = images.map((image) => {
      const conversionSettings = toConversionSettings(image.settings, allowedCodesArray);
      return { image, conversionSettings, key: JSON.stringify(conversionSettings) };
    }).filter(({ image, key }) => {
      const previous = convertedInputsRef.current.get(image.id);
      return previous?.source !== image.source || previous.key !== key;
    });
    if (pendingImages.length === 0) {
      setIsConverting(false);
      setConversionProgress({});
      return;
    }
    const generation = (generationRef.current += 1);
    conversionCoordinatorRef.current = null;
    let coordinator = createConversionCoordinator(
      generation,
      pendingImages.map(({ image }) => ({ id: image.id, fileName: image.fileName }))
    );
    conversionCoordinatorRef.current = coordinator;
    setConversionProgress(coordinator.progress);
    let lastError: string | null = coordinator.error;
    setIsConverting(true);

    const handleMessage = (event: MessageEvent<ConversionResponse>) => {
      if (event.data.generation !== generation) return;
      coordinator = conversionCoordinatorRef.current ?? coordinator;
      const previousResults = coordinator.results;
      coordinator = applyConversionMessage(coordinator, event.data);
      conversionCoordinatorRef.current = coordinator;
      // 过期代次消息会被 applyConversionMessage 原样丢弃，无需单独判断。
      setConversionProgress(coordinator.progress);
      if (coordinator.error !== lastError) {
        lastError = coordinator.error;
        setError(coordinator.error);
      }
      if (coordinator.pending === 0) {
        setIsConverting(false);
      }
      // 新到达的 design：记录 generatedDesignsRef、清理编辑历史，并按 images 顺序映射到 designs。
      if (coordinator.results !== previousResults) {
        for (const id of Object.keys(coordinator.results)) {
          if (Object.prototype.hasOwnProperty.call(previousResults, id)) {
            continue;
          }
          const design = coordinator.results[id];
          const input = pendingImages.find(({ image }) => image.id === id);
          if (input) convertedInputsRef.current.set(id, { source: input.image.source, key: input.key });
          generatedDesignsRef.current.set(id, design);
          // 手动改过的图纸被重新生成覆盖前，把改过的版本留在撤销栈里：Ctrl+Z 能找回。
          const handEdited = designsLatestRef.current.find((candidate) => candidate.id === id);
          setEditHistories((current) => {
            if (!current[id]) return current;
            const next = { ...current };
            if (handEdited && current[id].past.length > 0) {
              next[id] = { past: [handEdited], future: [] };
            } else {
              delete next[id];
            }
            return next;
          });
          if (handEdited && editHistoriesLatestRef.current[id]?.past.length) {
            notify(`「${design.fileName}」已按新设置重新生成，手动修改已被替换；按 Ctrl+Z 可找回`);
          }
        }
        setDesigns((current) => {
          const byId = new Map(current.map((design) => [design.id, design]));
          for (const [id, design] of Object.entries(coordinator.results)) {
            if (!Object.prototype.hasOwnProperty.call(previousResults, id)) byId.set(id, design);
          }
          return [...current.filter((design) => localDraftIdsRef.current.has(design.id)),
            ...images.map((image) => byId.get(image.id)).filter((design): design is BeadDesign => Boolean(design))];
        });
      }
    };

    worker.addEventListener("message", handleMessage);

    const timer = window.setTimeout(() => {
      for (const { image, conversionSettings } of pendingImages) {
        const request: ConversionRequest = {
          generation,
          id: image.id,
          fileName: image.fileName,
          source: image.source,
          settings: conversionSettings
        };
        worker.postMessage(request);
      }
    }, 160);

    return () => {
      window.clearTimeout(timer);
      worker.removeEventListener("message", handleMessage);
      conversionCoordinatorRef.current = null;
    };
  }, [allowedCodesArray, images]);

  const activeOriginalUrl = activeDesign
    ? images.find((image) => image.id === activeDesign.id)?.previewUrl
    : undefined;
  const projectTotals = useMemo(
    () => aggregateCounts(designs, localDraftIdsRef.current, sourceFilter),
    [designs, sourceFilter]
  );
  const filteredDesignCount = useMemo(
    () => countDesignsBySource(designs, localDraftIdsRef.current, sourceFilter),
    [designs, sourceFilter]
  );
  const totalBeads = Object.values(projectTotals).reduce((sum, count) => sum + count, 0);
  const hasInput = images.length > 0 || designs.length > 0;
  const flowStep = !hasInput ? 0 : !activeDesign ? (isConverting ? 2 : 1) : 3;
  const currentDesignCodes = useMemo(() => {
    return activeDesign ? new Set(Object.keys(activeDesign.colorCounts)) : new Set<string>();
  }, [activeDesign]);
  const designsLatestRef = useRef(designs);
  designsLatestRef.current = designs;
  const editHistoriesLatestRef = useRef(editHistories);
  editHistoriesLatestRef.current = editHistories;
  const activeHistory = activeDesign ? editHistories[activeDesign.id] : undefined;
  const activeGeneratedDesign = activeDesign ? generatedDesignsRef.current.get(activeDesign.id) : undefined;

  const persistDraftMutation = (nextDesign: BeadDesign) => {
    if (!localDraftIdsRef.current.has(nextDesign.id)) return;
    localDraftsRef.current = localDraftsRef.current.map((draft) => draft.id === nextDesign.id ? nextDesign : draft);
    draftPersister.schedule(localDraftsRef.current);
  };

  const commitActiveDesign = (nextDesign: BeadDesign) => {
    if (!activeDesign || nextDesign === activeDesign) {
      return;
    }
    setEditHistories((current) => {
      const history = current[activeDesign.id] ?? { past: [], future: [] };
      return {
        ...current,
        [activeDesign.id]: {
          past: [...history.past.slice(-(MAX_EDIT_HISTORY - 1)), activeDesign],
          future: []
        }
      };
    });
    persistDraftMutation(nextDesign);
    setDesigns((current) => current.map((design) => design.id === activeDesign.id ? nextDesign : design));
  };

  const editActiveCell = (x: number, y: number, code: string | null) => {
    if (!activeDesign) return;
    commitActiveDesign(replaceDesignCell(activeDesign, x, y, code));
  };

  const editActiveCells = (cells: Array<{ x: number; y: number }>, code: string | null) => {
    if (!activeDesign) return;
    commitActiveDesign(replaceDesignCells(activeDesign, cells, code));
  };

  const patchActiveDesign = (changes: CellPatch[]) => {
    if (!activeDesign) return;
    commitActiveDesign(applyCellPatch(activeDesign, changes));
  };

  const mirrorActiveDesign = () => {
    if (!activeDesign) return;
    commitActiveDesign(mirrorDesignHorizontally(activeDesign));
  };

  const undoActiveEdit = () => {
    if (!activeDesign || !activeHistory || activeHistory.past.length === 0) return;
    const previous = activeHistory.past[activeHistory.past.length - 1];
    setEditHistories((current) => ({
      ...current,
      [activeDesign.id]: {
        past: activeHistory.past.slice(0, -1),
        future: [activeDesign, ...activeHistory.future].slice(0, MAX_EDIT_HISTORY)
      }
    }));
    persistDraftMutation(previous);
    setDesigns((current) => current.map((design) => design.id === activeDesign.id ? previous : design));
  };

  const redoActiveEdit = () => {
    if (!activeDesign || !activeHistory || activeHistory.future.length === 0) return;
    const nextDesign = activeHistory.future[0];
    setEditHistories((current) => ({
      ...current,
      [activeDesign.id]: {
        past: [...activeHistory.past, activeDesign].slice(-MAX_EDIT_HISTORY),
        future: activeHistory.future.slice(1)
      }
    }));
    persistDraftMutation(nextDesign);
    setDesigns((current) => current.map((design) => design.id === activeDesign.id ? nextDesign : design));
  };

  const cancelConversion = (id: string) => {
    // 先在本端登记，保证即使 worker 还在执行同步转换，
    // 结果到达后也会被丢弃；同时通知 worker 跳过尚未开始的同代任务。
    const coordinator = conversionCoordinatorRef.current;
    if (coordinator) {
      conversionCoordinatorRef.current = cancelConversionTask(coordinator, id);
    }
    workerRef.current?.postMessage({ type: "cancel", generation: generationRef.current, id });
    setConversionProgress((current) => removeProgressEntry(current, id));
  };

  // Ctrl+Z / Ctrl+Shift+Z（或 Ctrl+Y）撤销/重做；聚焦输入框、下拉框或可编辑区时不触发。
  const undoRedoRef = useRef({ undo: undoActiveEdit, redo: redoActiveEdit });
  undoRedoRef.current = { undo: undoActiveEdit, redo: redoActiveEdit };

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      // 只有会吃掉 Ctrl+Z 的文本类输入才放行；复选框/滑块/按钮等聚焦时仍应能撤销。
      const isEditable = target instanceof HTMLElement && (
        target.isContentEditable ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        (target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type))
      );
      if (isEditable || !(event.ctrlKey || event.metaKey)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          undoRedoRef.current.redo();
        } else {
          undoRedoRef.current.undo();
        }
      } else if (key === "y") {
        event.preventDefault();
        undoRedoRef.current.redo();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const resetActiveDesign = () => {
    if (activeGeneratedDesign) {
      commitActiveDesign(activeGeneratedDesign);
    }
  };

  const saveActiveDraft = (): boolean => {
    if (!activeDesign) return false;
    const existingDraftId = localDraftIdsRef.current.has(activeDesign.id)
      ? activeDesign.id
      : savedCopyIdsRef.current.get(activeDesign.id);
    const draftId = existingDraftId ?? `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const snapshot: BeadDesign = {
      ...activeDesign,
      id: draftId,
      fileName: localDraftIdsRef.current.has(activeDesign.id)
        ? activeDesign.fileName
        : `${stripExtension(activeDesign.fileName)}-本机草稿`
    };
    const withoutCurrent = localDraftsRef.current.filter((draft) => draft.id !== draftId);
    if (withoutCurrent.length >= MAX_LOCAL_DRAFTS) {
      // 草稿已满：保存新草稿会挤掉最旧的一份，先让用户确认。
      const oldest = withoutCurrent[MAX_LOCAL_DRAFTS - 1];
      if (!window.confirm(`本机草稿已满（最多 ${MAX_LOCAL_DRAFTS} 份）。继续保存会删除最旧的草稿「${oldest.fileName}」，确定吗？`)) {
        return false;
      }
    }
    localDraftsRef.current = [snapshot, ...withoutCurrent].slice(0, MAX_LOCAL_DRAFTS);
    localDraftIdsRef.current = new Set(localDraftsRef.current.map((draft) => draft.id));
    savedCopyIdsRef.current.set(activeDesign.id, draftId);
    const saved = draftPersister.saveNow(localDraftsRef.current);
    // IndexedDB 为异步写入：先乐观成功，失败（含 localStorage 回退也失败）时再提示。
    const persisted = typeof saved === "boolean" ? saved : true;
    if (typeof saved !== "boolean") {
      void saved.then((ok) => {
        if (!ok) notify("本机存储空间不足或被浏览器禁用，草稿未保存（可用“导出图纸文件”备份）");
      });
    }
    setDesigns((current) => current.filter((design) =>
      !design.id.startsWith("draft-") || localDraftIdsRef.current.has(design.id)));
    if (!persisted) {
      notify("本机存储空间不足或被浏览器禁用，草稿未保存（可用“导出图纸文件”备份）");
      return false;
    }
    notify(`已保存为本机草稿（最多保留 ${MAX_LOCAL_DRAFTS} 份）`);
    return true;
  };

  // ---- 图纸文件 / 库存 CSV：本机数据的备份与换设备 ----
  const exportDesignsFile = () => {
    if (designs.length === 0) return;
    const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    downloadTextFile(`拼豆图纸-${date}${PROJECT_FILE_EXTENSION}`, buildProjectFile(designs), "application/json;charset=utf-8");
    notify(`已导出 ${designs.length} 张图纸，可在其他设备上导入`);
  };

  const importDesignsFile = async (file: File) => {
    setError(null);
    try {
      const { designs: imported, skipped } = parseProjectFile(await file.text(), VALID_COLOR_CODES);
      if (imported.length === 0) {
        setError("文件里没有可以导入的图纸。");
        return;
      }
      // 本机草稿有上限：只占用空位，绝不挤掉已有草稿。
      const free = Math.max(0, MAX_LOCAL_DRAFTS - localDraftsRef.current.length);
      const accepted = imported.slice(0, free);
      if (accepted.length === 0) {
        setError(`本机最多保留 ${MAX_LOCAL_DRAFTS} 份草稿，请先删除不需要的草稿再导入。`);
        return;
      }
      localDraftsRef.current = [...accepted, ...localDraftsRef.current];
      localDraftIdsRef.current = new Set(localDraftsRef.current.map((draft) => draft.id));
      const saved = draftPersister.saveNow(localDraftsRef.current);
      const persisted = typeof saved === "boolean" ? saved : true;
      if (typeof saved !== "boolean") {
        void saved.then((ok) => {
          if (!ok) notify("本机存储空间不足，刚导入的图纸刷新后不会保留（可用“导出图纸文件”备份）");
        });
      }
      setDesigns((current) => [...accepted, ...current]);
      setActiveId(accepted[0].id);
      const notImported = imported.length - accepted.length + skipped;
      notify(!persisted
        ? `已导入 ${accepted.length} 张图纸，但本机存储空间不足，刷新后不会保留`
        : notImported > 0
        ? `已导入 ${accepted.length} 张图纸；另有 ${notImported} 张未导入（草稿已满或数据无效）`
        : `已导入 ${accepted.length} 张图纸`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "图纸文件读取失败。");
    }
  };

  const exportInventoryCsv = () => {
    downloadTextFile("我的拼豆库存.csv", inventoryToCsv(inventory.owned, MARD_PALETTE));
    notify("已导出库存 CSV");
  };

  const importInventoryCsv = async (file: File) => {
    const { owned, unknown } = parseInventoryCsv(await file.text(), VALID_COLOR_CODES);
    const count = Object.keys(owned).length;
    if (count === 0) {
      notify("文件里没有找到可识别的色号和颗数", "error");
      return;
    }
    // 合并：文件里列出的色号以文件为准，没列出的保持不变。
    setInventory((current) => ({ ...current, owned: { ...current.owned, ...owned } }));
    notify(`已导入 ${count} 种颜色的库存${unknown.length > 0 ? `，${unknown.length} 个色号无法识别已忽略` : ""}`);
  };

  // 从拼豆仓导出的库存 CSV 导入：替换（不是合并）已登记库存，并开启“只用我手头有的颜色”。
  const importHubInventoryCsv = async (file: File) => {
    const result = replaceInventoryFromHub(await file.text(), VALID_COLOR_CODES);
    if (!result.inventory) {
      notify(result.message, "error");
      return;
    }
    setInventory(result.inventory);
    notify(result.message);
  };

  const handleFiles = async (files: File[]) => {
    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    if (imageFiles.length === 0) {
      setError("请选择 JPG、PNG 或 WebP 图片。");
      return;
    }

    setIsProcessing(true);
    setError(null);
    try {
      const loaded = await Promise.all(imageFiles.map(async (file) => ({
        id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
        fileName: file.name,
        source: await imageFileToPixelSource(file),
        previewUrl: URL.createObjectURL(file),
        settings: { ...uploadSettings, adjustments: { ...uploadSettings.adjustments } }
      })));

      setImages((current) => [...current, ...loaded]);
      setActiveId(loaded[0]?.id ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "图片处理失败。");
    } finally {
      setIsProcessing(false);
    }
  };

  // 全局：Ctrl+V 粘贴剪贴板里的图片；? 打开快捷键说明；C 显示/隐藏格内色号。
  // 输入框、对话框里都不接管；Ctrl/Alt 组合键只处理粘贴这一种。
  const globalActionsRef = useRef({ addFiles: handleFiles, toggleCodes: () => {}, hasDesign: false });
  globalActionsRef.current = {
    addFiles: handleFiles,
    toggleCodes: () => {
      const next = !settings.showLabels;
      setSettings((current) => ({ ...current, showLabels: next }));
      notify(next ? "已显示格内色号" : "已隐藏格内色号");
    },
    hasDesign: images.length > 0 || designs.length > 0
  };
  useEffect(() => {
    const modalOpen = () => Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
    const asTarget = (target: EventTarget | null) => (target instanceof HTMLElement ? target : null);
    const handlePaste = (event: ClipboardEvent) => {
      if (!shouldHandlePasteImage({ target: asTarget(event.target), modalOpen: modalOpen() })) return;
      const items = Array.from(event.clipboardData?.items ?? []);
      if (firstImageIndex(items) < 0) return;
      const now = new Date();
      const files = items
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null)
        .map((file) => new File([file], pastedImageName(file.name, file.type, now), { type: file.type, lastModified: now.getTime() }));
      if (files.length === 0) return;
      event.preventDefault();
      void globalActionsRef.current.addFiles(files);
    };
    const handleKey = (event: KeyboardEvent) => {
      const action = resolveShortcut({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        handled: event.defaultPrevented,
        target: asTarget(event.target),
        modalOpen: modalOpen(),
        hasDesign: globalActionsRef.current.hasDesign,
        canEdit: false
      });
      if (action?.type === "help") {
        event.preventDefault();
        setHelpOpen(true);
      } else if (action?.type === "toggleCodes") {
        event.preventDefault();
        globalActionsRef.current.toggleCodes();
      }
    };
    window.addEventListener("paste", handlePaste);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("paste", handlePaste);
      window.removeEventListener("keydown", handleKey);
    };
  }, []);

  const removeDesign = (id: string) => {
    generatedDesignsRef.current.delete(id);
    convertedInputsRef.current.delete(id);
    if (localDraftIdsRef.current.has(id)) {
      localDraftsRef.current = localDraftsRef.current.filter((draft) => draft.id !== id);
      localDraftIdsRef.current.delete(id);
      draftPersister.schedule(localDraftsRef.current);
    }
    setEditHistories((current) => {
      if (!current[id]) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setImages((current) => {
      const target = current.find((image) => image.id === id);
      if (target) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return current.filter((image) => image.id !== id);
    });
    setDesigns((current) => current.filter((design) => design.id !== id));
    setActiveId((current) => (current === id ? null : current));
  };

  // 从一张图框选/抠图，生成一张独立的新图片（支持把一张总图拆成多个主体）。
  // 裁剪对话框与图纸栏的“去背景”共用这一条流水线：去水印 → 裁剪 → 抠图 → 自动收边。
  const buildDerivedImage = async (
    sourceImage: UploadedImage,
    options: {
      rect: CropFractions | null;
      removeBg: boolean;
      focus: FocusPoint;
      matting?: MattingSettings;
      cleanup?: CleanupStroke[];
      onProgress: (progress: RemovalProgress) => void;
    }
  ): Promise<UploadedImage> => {
    const { rect, removeBg, focus, matting, cleanup } = options;
    // 先去水印 / 文字（在整张原图上擦除），再裁剪和抠图；三步的坐标系一致。
    const baseSource = cleanup && cleanup.length > 0
      ? applyCleanupStrokes(sourceImage.source, cleanup)
      : sourceImage.source;
    let derived: PixelSource;
    let cropOrigin = { x: 0, y: 0 };
    if (rect) {
      const pixelRect = rectFromFractions(baseSource, rect.fx, rect.fy, rect.fw, rect.fh);
      cropOrigin = { x: pixelRect.x, y: pixelRect.y };
      derived = cropPixelSource(baseSource, pixelRect);
    } else if (settings.fit === "cover") {
      const coverRect = computeCropRect(
        baseSource,
        focus,
        "cover",
        boardSize.width / boardSize.height
      );
      cropOrigin = { x: coverRect.x, y: coverRect.y };
      derived = cropPixelSource(baseSource, coverRect);
    } else {
      derived = baseSource;
    }

    if (removeBg) {
      const removal = await removeBackgroundSmart(derived, {
        strength: matting?.strength,
        method: matting?.method,
        edits: matting ? translateEdits(matting.edits, cropOrigin, derived) : undefined,
        onProgress: options.onProgress
      });
      derived = removal.source;
      // 没能抠出来（used: none）时用错误色提示，别让用户以为已经去掉了背景。
      notify(removal.message, removal.used === "none" ? "error" : "success");
      derived = autoCropToContent(derived);
    }

    const base = stripExtension(sourceImage.fileName);
    const ordinal = images.filter((image) => image.fileName.startsWith(`${base}-`)).length + 1;
    const id = `${sourceImage.id}-crop-${ordinal}-${Math.random().toString(36).slice(2, 7)}`;
    return {
      id,
      fileName: `${base}-${ordinal}.png`,
      source: derived,
      previewUrl: pixelSourceToDataUrl(derived),
      settings: { ...sourceImage.settings }
    };
  };

  const addCroppedDesign = async (rect: CropFractions | null, removeBg: boolean, focus: FocusPoint, matting?: MattingSettings, cleanup?: CleanupStroke[]) => {
    const sourceImage = images.find((image) => image.id === cropImageId);
    if (!sourceImage) {
      return;
    }
    setCropBusy(true);
    setCropProgress(null);
    setError(null);
    try {
      const newImage = await buildDerivedImage(sourceImage, { rect, removeBg, focus, matting, cleanup, onProgress: setCropProgress });
      setImages((current) => [...current, newImage]);
      setActiveId(newImage.id);
      setCropImageId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "裁剪/抠图失败。");
    } finally {
      setCropBusy(false);
      setCropProgress(null);
    }
  };

  // 图纸栏一键去背景：整张图走同一条抠图流水线，结果作为新图片加入（与裁剪对话框一致），原图保留。
  const removeBackgroundQuick = async (id: string) => {
    const sourceImage = images.find((image) => image.id === id);
    if (!sourceImage || bgBusyId) return;
    setBgBusyId(id);
    setBgProgress(null);
    setError(null);
    try {
      const newImage = await buildDerivedImage(sourceImage, {
        rect: { fx: 0, fy: 0, fw: 1, fh: 1 },
        removeBg: true,
        focus: { x: 0.5, y: 0.5 },
        onProgress: setBgProgress
      });
      setImages((current) => [...current, newImage]);
      setBgOrigins((current) => ({ ...current, [newImage.id]: sourceImage.id }));
      setActiveId(newImage.id);
    } catch (caught) {
      setError(`「${sourceImage.fileName}」去背景失败：${caught instanceof Error ? caught.message : "未知原因"}。原图没有改动，可以重试，或在「裁剪 / 去背景」里用本地方式。`);
    } finally {
      setBgBusyId(null);
      setBgProgress(null);
    }
  };

  // 撤销一键去背景：移除抠图结果，回到原图。
  const restoreOriginalImage = (derivedId: string) => {
    const originId = bgOrigins[derivedId];
    removeDesign(derivedId);
    setBgOrigins((current) => {
      const next = { ...current };
      delete next[derivedId];
      return next;
    });
    if (originId) setActiveId(originId);
    notify("已恢复原图");
  };

  const selectSize = (option: DesignSizeOption) => {
    setSettings((current) => ({ ...current, boardPreset: "custom", customWidth: option.width,
      customHeight: option.height, fit: "contain", sampling: recommendationAnalysis?.kind === "pixel-art" ? "nearest" : "detail",
      dither: false, smooth: 0, outline: false }));
  };

  const duplicateActiveImage = () => {
    if (!activeImage) return;
    const id = `${activeImage.id}-variant-${Math.random().toString(36).slice(2, 9)}`;
    const copy: UploadedImage = {
      ...activeImage, id, fileName: `${stripExtension(activeImage.fileName)}-尺寸副本.png`,
      previewUrl: pixelSourceToDataUrl(activeImage.source),
      settings: { ...activeImage.settings, adjustments: { ...activeImage.settings.adjustments } }
    };
    setImages((current) => [...current, copy]);
    setActiveId(id);
  };

  const exportActiveCsv = () => {
    if (!activeDesign) {
      return;
    }
    downloadTextFile(`${stripExtension(activeDesign.fileName)}-colors.csv`, countsToCsv(activeDesign.colorCounts, MARD_PALETTE, compareBrandId));
    notify("已导出当前图纸用豆 CSV");
  };

  const exportProjectCsv = () => {
    const prefix = sourceFilter === "drafts" ? "draft" : sourceFilter === "projects" ? "project" : "all-designs";
    downloadTextFile(`${prefix}-bead-shopping-list.csv`, countsToCsv(projectTotals, MARD_PALETTE, compareBrandId));
    notify("已导出采购清单 CSV");
  };

  const exportActivePng = async () => {
    if (!activeDesign) {
      return;
    }
    setIsExportingPng(true);
    setError(null);
    // 先让浏览器绘制“生成中”，避免大图编码期间用户以为按钮没有响应。
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    try {
      const blob = await renderDesignToBlob(activeDesign, MARD_PALETTE, {
        cellSize: getHighResolutionCellSize(activeDesign),
        showLabels: true,
        boardLineEvery: activeDesign.settings?.boardTilePins ?? 52,
        showCoordinates: true,
        sheet: true
      });
      downloadBlob(`${stripExtension(activeDesign.fileName)}-高清色号图.png`, blob);
      notify("高清色号图已开始下载");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "高清图生成失败，请稍后重试。");
    } finally {
      setIsExportingPng(false);
    }
  };

  const exportActivePdf = () => {
    if (!activeDesign) {
      return;
    }
    const pins = activeDesign.settings?.boardTilePins ?? 52;
    const opened = openPrintableSheet(activeDesign, MARD_PALETTE, {
      boardWidth: pins,
      boardHeight: pins,
      boardLineEvery: pins
    });
    if (!opened) {
      setError("浏览器拦截了打印窗口，请允许弹出窗口后重试。");
    }
  };

  const hasWorkspace = images.length > 0 || designs.length > 0;

  // 智能分析：按所选套装估算颜色组成、推荐色数与尺寸（基于当前图片，草稿没有原图则不分析）。
  const tilePins = resolveTilePins(settings);
  const advice = useMemo(() => activeImage
    ? adviseForSource(activeImage.source, kitPalette, { autoFrame: settings.autoFrame, ignoreWhiteBg: settings.ignoreWhiteBg, boardPins: tilePins })
    : null,
  [activeImage?.source, kitPalette, settings.autoFrame, settings.ignoreWhiteBg, tilePins]);
  const adviceSizeSettings = (current: UiSettings): Partial<UiSettings> => {
    if (!advice?.size) return {};
    return recommendationAnalysis?.kind === "pixel-art"
      ? { boardPreset: "smart" }
      : { boardPreset: "custom", customWidth: advice.size.width, customHeight: advice.size.height, fit: current.fit === "stretch" ? "contain" : current.fit };
  };
  const currentDesignSize = activeDesign && activeImage?.id === activeDesign.id
    ? { width: activeDesign.boardWidth, height: activeDesign.boardHeight }
    : null;

  // 按库存调整：只在登记了库存、且当前图纸确实缺豆时计算替换方案。
  const activeShortfall = activeDesign ? computeShortfall(activeDesign.colorCounts, inventory.owned) : {};
  const activeShortageTotal = Object.values(activeShortfall).reduce((sum, count) => sum + count, 0);
  const hasInventory = Object.values(inventory.owned).some((count) => count > 0);
  const inventoryFit = useMemo(
    () => activeDesign && hasInventory && activeShortageTotal > 0 ? fitDesignToInventory(activeDesign, inventory.owned, MARD_PALETTE, fitTolerance) : null,
    [activeDesign, activeShortageTotal, fitTolerance, hasInventory, inventory.owned]
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const kitRegisteredCount = kitPalette.filter((color) => (inventory.owned[color.code] ?? 0) > 0).length;

  // 窄屏（≤900px）时检查器在图纸下方：切换标签后把它滚进视野；宽屏/平板两栏以上常驻，不滚动。
  const openInspector = (tab: InspectorTab) => {
    setInspectorTab(tab);
    setMobileNavTarget(tab);
    if (typeof window !== "undefined" && window.matchMedia?.("(max-width: 900px)").matches) {
      window.requestAnimationFrame(() => document.getElementById("inspector")?.scrollIntoView({ block: "start" }));
    }
  };

  const toggleRestrict = (enabled: boolean) => {
    if (enabled && kitRegisteredCount === 0) {
      // 首次开启库存模式：先把整套色卡登记为“有”，用户再在色卡里取消没有的颜色。
      const owned = { ...inventory.owned };
      for (const color of kitPalette) owned[color.code] = Math.max(owned[color.code] ?? 0, 1);
      setInventory({ restrictEnabled: true, owned });
      setPaletteOpen(true);
      return;
    }
    setInventory((current) => ({ ...current, restrictEnabled: enabled }));
  };

  const runFlowStep = (index: number) => {
    if (index === 0) {
      fileInputRef.current?.click();
    } else if (index === 1) {
      openInspector("size");
    } else if (index === 2) {
      document.getElementById("preview-title")?.scrollIntoView({ block: "start" });
    } else {
      openInspector("beads");
    }
  };

  const applyPreset = (id: string) =>
    setSettings((s) => ({ ...s, ...applyStylePreset(id as StylePresetId, s as RecommendedSettings) }));
  const settingsTarget = activeImage
    ? `当前图片：${activeImage.fileName}，调整只影响这张图纸。`
    : activeDesign
      ? "本机草稿不会随设置重新生成；新上传的图片会使用这些设置。"
      : "设置会用于接下来上传的图片。";

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">跳到主要内容</a>
      <input
        ref={fileInputRef}
        className="sr-only"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => { void handleFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }}
      />
      <input
        ref={projectInputRef}
        className="sr-only"
        type="file"
        accept=".json,application/json"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void importDesignsFile(file); event.target.value = ""; }}
      />
      <input
        ref={inventoryInputRef}
        className="sr-only"
        type="file"
        accept=".csv,text/csv,.txt"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void importInventoryCsv(file); event.target.value = ""; }}
      />
      <input
        ref={hubInventoryInputRef}
        className="sr-only"
        type="file"
        accept=".csv,text/csv,.txt"
        tabIndex={-1}
        aria-hidden="true"
        data-hub-inventory-input
        onChange={(event) => { const file = event.target.files?.[0]; if (file) void importHubInventoryCsv(file); event.target.value = ""; }}
      />
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <BrandMark />
            <span className="brand-text">
              <h1>拼豆图纸工坊</h1>
              <small>图片像素化 · MARD 色号 · 用豆清单</small>
            </span>
          </div>
          <ol className="flow-steps" aria-label="制作流程">
            {FLOW_STEPS.map((label, index) => (
              <li key={label} data-state={index < flowStep ? "done" : index === flowStep ? "current" : "todo"}>
                <button
                  type="button"
                  aria-current={index === flowStep ? "step" : undefined}
                  disabled={index > 0 && !hasWorkspace}
                  onClick={() => runFlowStep(index)}
                >
                  <span className="flow-step-index">{index + 1}</span>
                  {label}
                </button>
              </li>
            ))}
          </ol>
          <button type="button" className="button small" onClick={() => setRecognitionOpen(true)}>识别已有图纸</button>
          <div className="topbar-stats" aria-label={`${STATS_SOURCE_LABELS[sourceFilter]}统计`}>
            <span><strong>{filteredDesignCount.toLocaleString()}</strong> 张图纸</span>
            <span><strong>{totalBeads.toLocaleString()}</strong> 颗豆</span>
          </div>
        </div>
      </header>

      {hasWorkspace ? (
        <main className="workbench" id="main">
          <aside className="rail" aria-labelledby="rail-title">
            <div className="rail-head">
              <h2 id="rail-title">我的图纸</h2>
              <small>{designs.length} 张</small>
            </div>
            <UploadPanel onFiles={handleFiles} isProcessing={isProcessing} variant="compact" />
            <DesignGallery
              designs={designs}
              activeId={activeDesign?.id}
              palette={MARD_PALETTE}
              draftIds={localDraftIdsRef.current}
              progress={conversionProgress}
              onSelect={setActiveId}
              onRemove={removeDesign}
              backgroundActions={{
                sourceIds: new Set(images.map((image) => image.id)),
                busyId: bgBusyId,
                progress: bgProgress,
                originIds: bgOrigins,
                onRemoveBackground: (id) => { void removeBackgroundQuick(id); },
                onRestoreOriginal: restoreOriginalImage
              }}
            />
            <div className="data-tools" aria-label="图纸文件">
              <button type="button" className="button small" onClick={exportDesignsFile} disabled={designs.length === 0}>导出图纸文件</button>
              <button type="button" className="button small" onClick={() => projectInputRef.current?.click()}>导入图纸文件</button>
            </div>
            <p className="rail-hint">也可以把图片直接拖进窗口添加。图纸文件只含色号格子，可用于备份或换设备。</p>
          </aside>

          <section className="stage" aria-label="图纸">
            {(error || isConverting) && (
              <div className="stage-notices">
                {error && (
                  <div className="error-box" role="alert">
                    <span>
                      {error}
                      <small>可以换一张图、在「尺寸」里减小格数，或稍后再试；已有图纸不受影响。</small>
                    </span>
                    <button type="button" className="link-button" onClick={() => setError(null)}>知道了</button>
                  </div>
                )}
                {isConverting && (
                  <div className="converting-banner" role="status">
                    <div className="converting-banner-head">
                      <span className="bead-loader" aria-hidden="true"><i /><i /><i /><i /></span>
                      <strong>正在像素化并匹配色号…</strong>
                    </div>
                    {Object.keys(conversionProgress).length > 0 && (
                      <ul className="conversion-task-list">
                        {Object.entries(conversionProgress).map(([id, task]) => (
                          <li key={id} className="conversion-task">
                            <span className="conversion-task-name" title={task.fileName}>{task.fileName}</span>
                            <progress
                              className="conversion-task-bar"
                              value={task.percent}
                              max={100}
                              aria-label={`${task.fileName} 转换进度 ${task.percent}%`}
                            />
                            <span className="conversion-task-percent">{task.percent}%</span>
                            <button type="button" className="conversion-cancel" onClick={() => cancelConversion(id)}>取消</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}

            <DesignPreview
              design={activeDesign}
              palette={MARD_PALETTE}
              showLabels={settings.showLabels}
              onShowLabelsChange={(next) => setSettings((current) => ({ ...current, showLabels: next }))}
              originalUrl={activeOriginalUrl}
              onDownload={activeDesign ? () => { void exportActivePng(); } : undefined}
              onExportSvg={activeDesign ? () => downloadSvg(activeDesign, MARD_PALETTE) : undefined}
              onExportPdf={activeDesign ? exportActivePdf : undefined}
              isDownloading={isExportingPng}
              onCellChange={activeDesign ? editActiveCell : undefined}
              onCellsChange={activeDesign ? editActiveCells : undefined}
              onPatch={activeDesign ? patchActiveDesign : undefined}
              onMirror={activeDesign ? mirrorActiveDesign : undefined}
              onShowHelp={() => setHelpOpen(true)}
              beadPitchMm={settings.beadPitchMm ?? 2.6}
              onBeadPitchChange={(nextPitch) => setSettings((current) => ({ ...current, beadPitchMm: nextPitch }))}
              onUndo={activeDesign ? undoActiveEdit : undefined}
              onRedo={activeDesign ? redoActiveEdit : undefined}
              onReset={activeDesign ? resetActiveDesign : undefined}
              onSaveDraft={activeDesign ? saveActiveDraft : undefined}
              canUndo={Boolean(activeHistory?.past.length)}
              canRedo={Boolean(activeHistory?.future.length)}
              canReset={Boolean(activeGeneratedDesign && activeGeneratedDesign !== activeDesign)}
              headerActions={activeOriginalUrl && (
                <>
                  <button type="button" className="button small" onClick={() => activeDesign && setCropImageId(activeDesign.id)}>
                    <IconCrop className="button-icon" />裁剪 / 去背景
                  </button>
                  <button type="button" className="button small" onClick={duplicateActiveImage} disabled={isConverting}>
                    <IconPlus className="button-icon" />复制为另一尺寸
                  </button>
                </>
              )}
            />
          </section>

          <Inspector
            tab={inspectorTab}
            onTabChange={(tab) => { setInspectorTab(tab); setMobileNavTarget(tab); }}
            header={(
              <div className="inspector-head">
                <p className="settings-scope">{settingsTarget}</p>
                <button type="button" className="link-button" onClick={() => setSettings(DEFAULT_SETTINGS)} title="恢复全部设置为默认值">
                  <IconRotateCcw className="link-button-icon" />恢复默认
                </button>
                {advice && inspectorTab !== "beads" ? (
                  <SmartAdvisorCard
                    advice={advice}
                    palette={MARD_PALETTE}
                    kitName={activeKit.name}
                    currentMaxColors={settings.maxColors}
                    currentSize={currentDesignSize}
                    onApplyColors={() => setSettings((s) => ({ ...s, maxColors: advice.colors.recommended }))}
                    onApplySize={() => setSettings((s) => ({ ...s, ...adviceSizeSettings(s) }))}
                    onApplyAll={() => setSettings((s) => ({
                      ...s,
                      ...(recommendation ?? {}),
                      maxColors: advice.colors.recommended,
                      ...adviceSizeSettings(s)
                    }))}
                    details={recommendation && (
                      <RecommendDiffList
                        settings={settings}
                        recommendation={{
                          ...recommendation,
                          ...adviceSizeSettings(settings),
                          maxColors: advice.colors.recommended
                        } as RecommendedSettings}
                      />
                    )}
                  />
                ) : recommendation && inspectorTab !== "beads" && (
                  <RecommendationCard
                    settings={settings}
                    recommendation={recommendation}
                    onApply={() => setSettings((s) => ({ ...s, ...recommendation }))}
                  />
                )}
              </div>
            )}
          >
            {inspectorTab === "size" && (
              <SizeSettings
                settings={settings}
                onChange={setSettings}
                smartSizeHint={smartSizeHint}
                sizeOptions={sizeOptions}
                onSelectSize={selectSize}
                aspectRatio={subjectAspectRatio}
                generatedSize={activeDesign && activeImage?.id === activeDesign.id
                  ? { width: activeDesign.boardWidth, height: activeDesign.boardHeight } : null}
              />
            )}
            {inspectorTab === "color" && (
              <ColorSettings settings={settings} onChange={setSettings} paletteKitName={activeKit.name}>
                <div className="kit-card">
                  <label className="field">
                    <span>我的色卡套装</span>
                    <select aria-label="色卡套装" value={activeKit.id} onChange={(event) => setPaletteKitId(event.target.value)}>
                      {PALETTE_KITS.map((kit) => <option key={kit.id} value={kit.id}>{kit.name}</option>)}
                    </select>
                    <small className="muted">{activeKit.description}所有图纸只从这套里选色{activeKit.id === "mard-291" ? "" : "；套装内容以实际购买的色卡为准"}。</small>
                  </label>
                  <label className="toggle">
                    <input type="checkbox" checked={inventory.restrictEnabled} onChange={(event) => toggleRestrict(event.target.checked)} />
                    <span>只用我手头有的颜色<small>{inventory.restrictEnabled ? `已登记 ${kitRegisteredCount} / ${kitPalette.length} 色` : "开启后在色卡里勾掉没有的颜色"}</small></span>
                  </label>
                  <button type="button" className="button small kit-manage" onClick={() => setPaletteOpen(true)}>
                    <IconGrid className="button-icon" />查看色卡 / 管理库存
                  </button>
                </div>
              </ColorSettings>
            )}
            {inspectorTab === "effects" && (
              <EffectSettings settings={settings} onChange={setSettings} onApplyPreset={applyPreset} />
            )}
            {inspectorTab === "beads" && (
              <div className="beads-tab">
                {activeDesign && (
                  <PatternHealthCard
                    design={activeDesign}
                    palette={MARD_PALETTE}
                    onApply={(result) => {
                      commitActiveDesign(designWithMatrix(activeDesign, result.matrix));
                      const parts: string[] = [];
                      if (result.mergedPairs) parts.push(`合并 ${result.mergedPairs} 组近似色`);
                      if (result.mergedRareColors) parts.push(`合并 ${result.mergedRareColors} 个零散色`);
                      if (result.cleanedIsolated) parts.push(`清理 ${result.cleanedIsolated} 颗孤豆`);
                      notify(`已优化图纸：${parts.join("、") || `调整 ${result.changedCells} 格`}，可按 Ctrl+Z 撤销`);
                    }}
                  />
                )}
                {activeDesign && (
                  <PatternEstimateCard
                    design={activeDesign}
                    owned={inventory.owned}
                    hubLink={HUB_LINK_ENABLED}
                    pins={resolveTilePins(settings)}
                    pitch={settings.beadPitchMm ?? 2.6}
                  />
                )}
                {inventoryFit ? (
                  <InventoryFitCard
                    fit={inventoryFit}
                    palette={MARD_PALETTE}
                    shortageTotal={activeShortageTotal}
                    tolerance={fitTolerance}
                    onToleranceChange={setFitTolerance}
                    onApply={() => {
                      const swapped = inventoryFit.substitutions.reduce((sum, item) => sum + item.count, 0);
                      commitActiveDesign(inventoryFit.design);
                      notify(`已用相近色替换 ${swapped} 颗，可按 Ctrl+Z 撤销`);
                    }}
                  />
                ) : activeDesign && !hasInventory && (
                  <p className="inventory-hint">
                    在「颜色 → 查看色卡 / 管理库存」登记手上每种豆子的颗数后，这里会按库存检查缺口，并用相近色自动替换。
                  </p>
                )}
                <StatsTable
                  title="当前图纸用豆"
                  counts={activeDesign?.colorCounts ?? {}}
                  palette={MARD_PALETTE}
                  brandId={compareBrandId}
                  onBrandChange={setCompareBrandId}
                  action={activeDesign && (
                    <div className="button-row">
                      <button type="button" className="button small" onClick={() => { void exportActivePng(); }} disabled={isExportingPng}>
                        {isExportingPng ? "生成中…" : "高清色号 PNG"}
                      </button>
                      <button type="button" className="button small" onClick={exportActivePdf}>导出 PDF</button>
                      <button type="button" className="button small" onClick={exportActiveCsv}>导出 CSV</button>
                    </div>
                  )}
                />
                <StatsTable
                  title="项目总用豆"
                  counts={projectTotals}
                  palette={MARD_PALETTE}
                  brandId={compareBrandId}
                  onBrandChange={setCompareBrandId}
                  ownedCounts={inventory.owned}
                  shortfall={computeShortfall(projectTotals, inventory.owned)}
                  sourceFilter={sourceFilter}
                  sourceCount={filteredDesignCount}
                  onSourceFilterChange={setSourceFilter}
                  onOwnedChange={(code, count) =>
                    setInventory((inv) => ({ ...inv, owned: setOwnedCount(inv.owned, code, count) }))
                  }
                  action={filteredDesignCount > 0 && (
                    <button type="button" className="button small" onClick={exportProjectCsv}>导出用量 CSV</button>
                  )}
                >
                  {filteredDesignCount > 0 && designs.length > 1 && (
                    <ProjectEstimate
                      counts={projectTotals}
                      owned={inventory.owned}
                      designCount={filteredDesignCount}
                      scope={STATS_SOURCE_LABELS[sourceFilter]}
                      hubLink={HUB_LINK_ENABLED}
                    />
                  )}
                </StatsTable>
              </div>
            )}
          </Inspector>
        </main>
      ) : (
        <WelcomeScreen
          onFiles={handleFiles}
          isProcessing={isProcessing}
          boardPins={sanitizeBoardPins(uploadSettings.boardPins)}
          onBoardPinsChange={(pins) => setUploadSettings((current) => ({ ...current, boardPins: pins }))}
          kits={PALETTE_KITS}
          kitId={activeKit.id}
          onKitChange={setPaletteKitId}
          onImportProject={() => projectInputRef.current?.click()}
        />
      )}

      {hasWorkspace && (
        <nav className="mobile-nav" aria-label="手机端快捷导航">
          <button
            type="button"
            aria-current={mobileNavTarget === "stage" ? "true" : undefined}
            onClick={() => {
              setMobileNavTarget("stage");
              document.getElementById("preview-title")?.scrollIntoView({ block: "start" });
            }}
          >
            <IconEdit />图纸
          </button>
          {INSPECTOR_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-current={mobileNavTarget === tab.id ? "true" : undefined}
              onClick={() => openInspector(tab.id)}
            >
              {tab.id === "size" ? <IconSettings /> : tab.id === "color" ? <IconDroplet /> : tab.id === "beads" ? <IconGrid /> : <IconSliders />}
              {tab.label}
            </button>
          ))}
        </nav>
      )}

      <DropOverlay disabled={recognitionOpen} onFiles={(files) => { void handleFiles(files); }} />
      {recognitionOpen && (
        <Dialog title="识别已有图纸" wide onClose={() => setRecognitionOpen(false)}>
          <Suspense fallback={<p role="status">正在加载图纸识别…</p>}><ChartRecognition onGenerate={(file) => { setRecognitionOpen(false); void handleFiles([file]); }} /></Suspense>
        </Dialog>
      )}

      {paletteOpen && (
        <Dialog title={`${activeKit.name} · 色卡与库存`} wide onClose={() => setPaletteOpen(false)}>
          <div className="palette-data-tools">
            <span>库存备份：</span>
            <button type="button" className="button small" onClick={exportInventoryCsv} disabled={!hasInventory}>导出库存 CSV</button>
            <button type="button" className="button small" onClick={() => inventoryInputRef.current?.click()}>导入库存 CSV</button>
            <small>CSV 第一列为色号、最后一列为颗数，可用表格软件编辑。</small>
          </div>
          {HUB_LINK_ENABLED && <div className="palette-data-tools">
            <button type="button" className="button small" data-import-hub-inventory onClick={() => hubInventoryInputRef.current?.click()}>从拼豆仓导入库存</button>
            <small>会替换现有库存，并只用这些颜色生成图纸。文件在 拼豆仓 → 库存 → 导出库存 CSV。</small>
          </div>}
          <PalettePanel
            embedded
            palette={kitPalette}
            restrictEnabled={inventory.restrictEnabled}
            ownedCounts={inventory.owned}
            currentDesignCodes={currentDesignCodes}
            onChange={(next) => setInventory({ restrictEnabled: next.restrictEnabled, owned: next.ownedCounts })}
          />
        </Dialog>
      )}

      {helpOpen && (
        <Dialog title="快捷键与手势" onClose={() => setHelpOpen(false)}>
          <ShortcutHelp />
        </Dialog>
      )}

      <ToastRegion toasts={toasts} onDismiss={dismiss} />
      <UpdateBanner />

      {cropImageId && (() => {
        const cropImage = images.find((image) => image.id === cropImageId);
        if (!cropImage) {
          return null;
        }
        return (
          <CropDialog
            previewUrl={cropImage.previewUrl}
            source={cropImage.source}
            title={`裁剪 / 抠图 · ${cropImage.fileName}`}
            fitMode={settings.fit}
            targetAspect={boardSize.width / boardSize.height}
            busy={cropBusy}
            progress={cropProgress}
            onCancel={() => { if (!cropBusy) setCropImageId(null); }}
            onSubmit={(rect, removeBg, focus, matting, cleanup) => { void addCroppedDesign(rect, removeBg, focus, matting, cleanup); }}
          />
        );
      })()}
    </div>
  );
}

const FLOW_STEPS = ["上传图片", "选择尺寸", "生成图纸", "编辑导出"];

// 品牌标：3×3 拼豆格，中心空孔呼应真实拼豆。
function BrandMark() {
  const colors = ["#ee6c4d", "#f4a261", "#e9c46a", "#2a9d8f", "#264653", "#e76f51", "#8ab17d", "#3d5a80", "#f2cc8f"];
  return (
    <svg className="brand-mark" viewBox="0 0 36 36" aria-hidden="true">
      {colors.map((color, index) => (
        <g key={color} transform={`translate(${(index % 3) * 12 + 6} ${Math.floor(index / 3) * 12 + 6})`}>
          <circle r="5.2" fill={color} />
          <circle r="1.8" fill="#fffaf2" />
        </g>
      ))}
    </svg>
  );
}

function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, "");
}

function removeProgressEntry(
  current: Record<string, ConversionTaskProgress>,
  id: string
): Record<string, ConversionTaskProgress> {
  if (!(id in current)) {
    return current;
  }
  const next = { ...current };
  delete next[id];
  return next;
}
