"""Compare warehouse recognition runs by content hash against vetted references."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sqlite3


HUB = Path(__file__).resolve().parents[1]


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def normalized(code):
    if code is None:
        return None
    code = code.upper().strip()
    match = re.fullmatch(r"(ZG|[A-Z]{1,2})(\d+)", code)
    return f"{match[1]}{int(match[2])}" if match else code


def counts(values):
    out = Counter()
    for code, n in (values or {}).items():
        out[normalized(code)] += n
    return out


def get_reference_data():
    path = HUB / "data/hub.db"
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        records = [(collection, json.loads(data)) for collection, data in
                   db.execute("select collection, data from records where collection in ('images', 'patterns')")]
    patterns = {}
    historical = set()
    for collection, pattern in records:
        key = pattern.get("imageId")
        if collection != "patterns" or not key:
            continue
        if "色号与用量已按原图图例校对" in pattern.get("notes", ""):
            patterns[key] = pattern
        elif pattern.get("matrix") and pattern.get("kind") == "recognized":
            historical.add(key)
    images = {row["thumbId"]: row["id"] for collection, row in records
              if collection == "images" and row.get("thumbId")}
    return patterns, historical, images


def aggregate_metrics(result, truth):
    if not truth or result.get("error"):
        return {}
    metrics = {}
    if isinstance(truth.get("isChart"), bool):
        metrics["isChartOk"] = (result.get("isChart") is not False) == truth["isChart"]
    if truth.get("cols") and truth.get("rows"):
        metrics["sizeOk"] = (result.get("cols"), result.get("rows")) == (truth["cols"], truth["rows"])
    expected = counts(truth.get("legend"))
    total = truth.get("statedTotal") or truth.get("total") or truth.get("legendSum") or sum(expected.values())
    actual = counts(result.get("counts"))
    if total:
        metrics["totalOk"] = abs(sum(actual.values()) - total) <= 0.01 * total
        metrics["totalAbsErr"] = abs(sum(actual.values()) - total)
    if expected:
        metrics["countAbsErr"] = sum(abs(actual[k] - expected[k]) for k in set(actual) | set(expected))
        metrics["codeExact"] = sum(actual[k] == v for k, v in expected.items())
        metrics["codeTotal"] = len(expected)
        metrics["countDelta"] = {k: actual[k] - expected[k] for k in sorted(set(actual) | set(expected)) if actual[k] != expected[k]}
    return metrics


def matrix_shape(matrix):
    return (len(matrix[0]), len(matrix)) if matrix and matrix[0] else None


MISSING = object()


def cell_at(matrix, x, y):
    if matrix is not None and 0 <= y < len(matrix) and 0 <= x < len(matrix[y]):
        return normalized(matrix[y][x])
    return MISSING


def score_matrix(result, reference):
    truth = reference["matrix"]
    guess = result.get("matrix")
    if guess and result.get("removedRingCells"):
        guess = [row.copy() for row in guess]
        for y, x, code in result["removedRingCells"]:
            guess[y][x] = code
    cols, rows = matrix_shape(truth)
    geometry = reference.get("geometry")
    predicted = result.get("gridGeometry")
    if geometry and predicted and result.get("gridInput"):
        sx = result["gridInput"][0] / reference["width"]
        sy = result["gridInput"][1] / reference["height"]

        def project(i, axis, scale):
            o, pitch = "x0" if axis == "X" else "y0", "pitch" + axis
            center = (geometry[o] + (i + 0.5) * geometry[pitch]) * scale
            index = (center - predicted[o]) / predicted[pitch] - 0.5
            nearest = round(index)
            return nearest if abs(index - nearest) <= 0.35 else -1

        xs = [project(x, "X", sx) for x in range(cols)]
        ys = [project(y, "Y", sy) for y in range(rows)]
        alignment = "source image centers"
    elif matrix_shape(guess) == (cols, rows):
        xs, ys = range(cols), range(rows)
        alignment = "matching dimensions, row and column indices"
    else:
        xs, ys = [-1] * cols, [-1] * rows
        alignment = "unaligned"
    correct = foreground_correct = foreground_total = covered = 0
    used = set()
    misses = []
    for y, row in enumerate(truth):
        for x, value in enumerate(row):
            value = normalized(value)
            px, py = xs[x], ys[y]
            actual = cell_at(guess, px, py) if (px, py) not in used else MISSING
            if actual is not MISSING:
                used.add((px, py))
                covered += 1
            correct += actual == value
            foreground_total += value is not None
            foreground_correct += value is not None and actual == value
            if actual != value:
                misses.append([x, y, value, None if actual is MISSING else actual, actual is MISSING])
    same_size = matrix_shape(guess) == (cols, rows)
    return dict(alignment=alignment, covered=covered, correct=correct, total=rows * cols,
                foregroundCorrect=foreground_correct, foregroundTotal=foreground_total,
                indexCorrect=sum(normalized(g) == normalized(t) for gr, tr in zip(guess, truth) for g, t in zip(gr, tr))
                if same_size else None,
                outsideReferenceForeground=sum(value is not None and (x, y) not in used
                                               for y, row in enumerate(guess or []) for x, value in enumerate(row)),
                misses=misses)


def summarize(rows):
    summary = {}
    for field in ("isChartOk", "sizeOk", "totalOk", "totalAbsErr", "countAbsErr", "codeExact"):
        comparable = [r for r in rows if field in r["before"] and field in r["after"]]
        sign = -1 if field.endswith("Err") else 1
        deltas = [sign * (r["after"][field] - r["before"][field]) for r in comparable]
        summary[field] = dict(images=len(comparable), improved=sum(d > 0 for d in deltas),
                              regressed=sum(d < 0 for d in deltas), same=sum(d == 0 for d in deltas),
                              before=sum(r["before"][field] for r in comparable),
                              after=sum(r["after"][field] for r in comparable))
    summary["codeExact"]["denominator"] = sum(r["before"].get("codeTotal", 0) for r in rows
                                             if "codeTotal" in r["after"])
    for mode, correct, total in (("allCells", "correct", "total"), ("foregroundCells", "foregroundCorrect", "foregroundTotal")):
        scored = [r for r in rows if "beforeCells" in r]
        deltas = [r["afterCells"][correct] - r["beforeCells"][correct] for r in scored]
        summary[mode] = dict(images=len(scored), improved=sum(d > 0 for d in deltas),
                             regressed=sum(d < 0 for d in deltas), same=sum(d == 0 for d in deltas),
                             before=sum(r["beforeCells"][correct] for r in scored),
                             after=sum(r["afterCells"][correct] for r in scored),
                             denominator=sum(r["beforeCells"][total] for r in scored))
    return summary


def output_changes(rows):
    return dict(
        images=len(rows),
        size=sum(r["beforeSize"] != r["afterSize"] for r in rows),
        counts=sum(r["beforeCounts"] != r["afterCounts"] for r in rows),
        matrix=sum(r["beforeHash"] != r["afterHash"] for r in rows),
    )


def write_markdown(path, report):
    rows = report["rows"]
    summary = report["summary"]
    groups = Counter(r["group"] for r in rows)
    lines = [
        "# 仓库图纸识别回归", "",
        f"按原始文件 SHA-256 去重，共 {len(rows)} 张。"
        f"图纸目录原图 {groups['chart']} 张，仓库其余原图 {groups['gallery']} 张，缩略图 {groups['thumbnail']} 张。"
        f"运行错误由 {sum(bool(r['beforeError']) for r in rows)} 张变为 {sum(bool(r['afterError']) for r in rows)} 张。"
        "使用 Node 识别入口、jpeg-js/Pillow 解码及本地 Tesseract，尽量保持两次输入一致。", "",
        "| 指标 | 基线 | 候选 | 改善图数 | 退步图数 | 持平图数 |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    labels = {
        "isChartOk": "图纸分类命中", "sizeOk": "尺寸命中", "totalOk": "总数误差 ≤1% 命中",
        "totalAbsErr": "总数绝对误差和", "countAbsErr": "各色用量绝对误差和（含多出色号）",
        "codeExact": "用量完全吻合的图例色号", "allCells": "逐格正确（含空格）",
        "foregroundCells": "前景逐格正确",
    }
    rate = {"isChartOk", "sizeOk", "totalOk", "codeExact", "allCells", "foregroundCells"}
    for field, label in labels.items():
        stats = summary[field]
        den = stats.get("denominator", stats["images"])
        before, after = [f"{stats[key]}/{den}" if field in rate else str(stats[key]) for key in ("before", "after")]
        lines.append(f"| {label} | {before} | {after} | {stats['improved']} | {stats['regressed']} | {stats['same']} |")

    def dims(size):
        return "×".join(map(str, size)) if size else "无"

    lines += ["", "## 四张有独立逐格参考的原图", "",
              "| 图纸 | 尺寸（基线 → 候选） | 用量误差 | 参考原坐标全格正确 | 参考原坐标前景正确 |",
              "|---|---|---:|---:|---:|"]
    for row in rows:
        if "matrixSource" not in row:
            continue
        a, b = row["beforeCells"], row["afterCells"]
        ac, bc = row["before"].get("countAbsErr", "无"), row["after"].get("countAbsErr", "无")
        lines.append(f"| {row['name']} | {dims(row['beforeSize'])} → {dims(row['afterSize'])} | {ac} → {bc} | "
                     f"{a['correct']}/{a['total']} → {b['correct']}/{b['total']} | "
                     f"{a['foregroundCorrect']}/{a['foregroundTotal']} → {b['foregroundCorrect']}/{b['foregroundTotal']} |")
    lines += ["", "逐格按参考图面的中心坐标投影至识别网格，中心距离阈值为各轴格距的 0.35 倍。"
              "无法映射的参考格计为漏格，即使该处参考为空。尺寸命中单独判定。白圈剔除的坐标在逐格评分前恢复。"
              "坐标存在手工近似，原图参考来自辅助采样、图面字形和图例核对。", "",
              "## 退步的文件", "",
              "| 图纸 | 来源 | SHA-256 前缀 | 退步项（基线 → 候选） |", "|---|---|---|---|"]
    any_losses = False
    for row in rows:
        a, b = row["before"], row["after"]
        losses = [f"{labels[k]} {a[k]} → {b[k]}" for k in a if k in labels and k in b
                  and ((b[k] > a[k]) if k.endswith("Err") else (b[k] < a[k]))]
        if "beforeCells" in row:
            ac, bc = row["beforeCells"], row["afterCells"]
            losses += [f"{labels[k]} {ac[f]} → {bc[f]}" for k, f in
                       (("allCells", "correct"), ("foregroundCells", "foregroundCorrect")) if bc[f] < ac[f]]
        if row["afterError"] and not row["beforeError"]:
            losses.append("候选运行失败")
        if losses:
            any_losses = True
            name = row["name"].replace("|", "\\|")
            lines.append(f"| {name} | {row['group']} | {row['file'][:12]} | {'，'.join(losses)} |")
    if not any_losses:
        lines.append("| 无 | | | |")
    drift = report["matrixDriftWithoutReference"]
    history = report["unauditedHistoricalOutputChanges"]
    other = report["outputChangesWithoutMatrixReference"]
    lines += ["", "## 缺少逐格参考的图片", "",
              f"矩阵签名变化 {drift['changed']} 张。尺寸相同 {drift['sameSize']} 张，"
              f"尺寸变化 {drift['resized']} 张，新增矩阵 {drift['gained']} 张，失去矩阵 {drift['lost']} 张。",
              "JSON 保留每个文件的矩阵签名，同尺寸时记录差异格数。此处只衡量版本差异。旧库存识别矩阵无独立校对证据，"
              "未纳入准确率。图例汇总混合了 chart-truth.json 各置信等级的标注和四张核对过的库存图例，源图及其缩略图分别计分。",
              f"四张原图之外的 {other['images']} 个文件，尺寸、用量、矩阵有变化的文件分别为 "
              f"{other['size']}、{other['counts']}、{other['matrix']} 张。",
              f"历史库存识别图纸对应 {history['images']} 个文件，尺寸、用量、矩阵有变化的文件分别为 "
              f"{history['size']}、{history['counts']}、{history['matrix']} 张。", ""]
    if drift["changed"]:
        lines += ["| 图纸 | 来源 | 尺寸（基线 → 候选） | 原行列下变化的格数 |", "|---|---|---|---:|"]
        for row in rows:
            if "matrixSource" in row or row["beforeHash"] == row["afterHash"]:
                continue
            a, b = row["beforeSize"], row["afterSize"]
            changed = f"{row['changedCells']}/{a[0] * a[1]}" if row["changedCells"] is not None else "无"
            name = row["name"].replace("|", "\\|")
            lines.append(f"| {name} | {row['group']} | {dims(a)} → {dims(b)} | {changed} |")
        lines.append("")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines), encoding="utf8")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("before", type=Path)
    p.add_argument("after", type=Path)
    p.add_argument("--before-detail", type=Path, help="Overlay a focused re-run that includes original-image coordinates")
    p.add_argument("--matrix-reference", type=Path, help="Independent reference data keyed by original image digest prefix")
    p.add_argument("--geometry-reference", type=Path, help="Original-image grid coordinates keyed by digest prefix")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--markdown", type=Path, help="Also write a short regression report")
    args = p.parse_args()
    before = {r["file"]: r for r in load(args.before)}
    after = {r["file"]: r for r in load(args.after)}
    if before.keys() != after.keys():
        p.error(f"Run manifests differ. Before only: {sorted(before.keys() - after.keys())}. After only: {sorted(after.keys() - before.keys())}.")
    if args.before_detail:
        for r in load(args.before_detail):
            if r["matrixHash"] != before[r["file"]]["matrixHash"]:
                p.error(f"Focused repeat did not reproduce matrix for {r['file']}")
            before[r["file"]] = r
    references = load(args.matrix_reference) if args.matrix_reference else {}
    geometry_references = load(args.geometry_reference) if args.geometry_reference else {}
    known, historical, thumbs = get_reference_data()
    rows = []
    for key, a in before.items():
        b = after[key]
        original = thumbs.get(key, key)
        pattern = known.get(original)
        truth = a.get("truth") or b.get("truth")
        source = "chart-truth.json" if truth else None
        if pattern:
            truth = dict(isChart=True, cols=pattern["width"], rows=pattern["height"],
                         statedTotal=pattern.get("statedTotal"), legend=pattern["counts"])
            source = "warehouse legend audited against image"
        one = dict(file=key, name=pattern["name"] if pattern else a["name"], group=a["group"],
                   truthSource=source, truthConfidence=truth.get("confidence") if truth else None,
                   historicalUnauditedMatrix=original in historical,
                   before=aggregate_metrics(a, truth), after=aggregate_metrics(b, truth),
                   beforeSize=matrix_shape(a.get("matrix")), afterSize=matrix_shape(b.get("matrix")),
                   beforeError=a.get("error"), afterError=b.get("error"),
                   beforeHash=a.get("matrixHash"), afterHash=b.get("matrixHash"),
                   beforeCounts=a.get("counts"), afterCounts=b.get("counts"),
                   beforeGeometry=a.get("gridGeometry"), afterGeometry=b.get("gridGeometry"))
        ap, bp = a.get("matrix"), b.get("matrix")
        one["changedCells"] = None
        if one["beforeSize"] == one["afterSize"] and ap and bp:
            one["changedCells"] = sum(x != y for ar, br in zip(ap, bp) for x, y in zip(ar, br))
        if pattern and key == original:
            ref = next((v for k, v in references.items() if key.startswith(k) or a["name"].startswith(k)), {})
            geometry_reference = next((v for k, v in geometry_references.items() if key.startswith(k)), {})
            ref = {**ref, **geometry_reference}
            if not ref.get("matrix") and pattern.get("matrix"):
                ref = {**ref, "matrix": pattern["matrix"],
                       "source": "Warehouse auxiliary matrix checked against original chart and legend"}
            if ref.get("matrix"):
                if counts(Counter(c for row in ref["matrix"] for c in row if c)) != counts(pattern["counts"]):
                    p.error(f"Reference matrix histogram disagrees with audited legend for {pattern['name']}")
                one["matrixSource"] = ref["source"]
                one["beforeCells"] = score_matrix(a, ref)
                one["afterCells"] = score_matrix(b, ref)
        rows.append(one)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    unexplained = [r for r in rows if "matrixSource" not in r and r["beforeHash"] != r["afterHash"]]
    drift = dict(changed=len(unexplained),
                 sameSize=sum(r["changedCells"] is not None for r in unexplained),
                 resized=sum(bool(r["beforeSize"] and r["afterSize"] and r["beforeSize"] != r["afterSize"])
                             for r in unexplained),
                 gained=sum(not r["beforeSize"] and bool(r["afterSize"]) for r in unexplained),
                 lost=sum(bool(r["beforeSize"]) and not r["afterSize"] for r in unexplained))
    report = dict(images=len(rows), summary=summarize(rows), matrixDriftWithoutReference=drift,
                  outputChangesWithoutMatrixReference=output_changes([r for r in rows if "matrixSource" not in r]),
                  unauditedHistoricalOutputChanges=output_changes([r for r in rows if r["historicalUnauditedMatrix"]]),
                  rows=rows)
    args.out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf8")
    if args.markdown:
        write_markdown(args.markdown, report)
    print(json.dumps(report["summary"], indent=1))


if __name__ == "__main__":
    main()
