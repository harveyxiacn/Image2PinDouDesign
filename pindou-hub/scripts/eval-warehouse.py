"""Benchmark unique local chart and warehouse images. Requires Python, Pillow and Node."""
import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image


HUB = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=3)
    parser.add_argument("--source", type=Path, help="Use a snapshot of web/src/lib")
    parser.add_argument("--match", action="append", help="Evaluate files matching a digest or name substring. May repeat.")
    args = parser.parse_args()
    args.out = args.out.resolve()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    node_env = {**os.environ, "PH_EVAL_MATRIX": "1"}
    if args.source:
        if not (args.source / "recognize/assistant.ts").is_file():
            parser.error("--source must point to a web/src/lib snapshot")
        node_env["PH_EVAL_LIB"] = str(args.source.resolve())
    truth = json.loads((HUB / "web/src/test/chart-truth.json").read_text(encoding="utf8"))
    labels = {entry["file"]: entry for entry in truth["charts"]}
    images = {}
    for path in sorted((HUB / "拼豆图").rglob("*")):
        if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
            name = path.relative_to(HUB / "拼豆图").as_posix()
            key = hashlib.sha256(path.read_bytes()).hexdigest()
            images[key] = (path, name, "chart", labels.get(name))
    with sqlite3.connect((HUB / "data/hub.db").as_uri() + "?mode=ro", uri=True) as db:
        records = [json.loads(row[0]) for row in db.execute("select data from records where collection='images'")]
    sources = {r["id"]: r for r in records}
    thumbs = {r["thumbId"]: r for r in records if r.get("thumbId")}
    for path in sorted((HUB / "data/blobs").rglob("*")):
        if not path.is_file():
            continue
        key = hashlib.sha256(path.read_bytes()).hexdigest()
        if key in images:
            continue
        source = thumbs.get(path.name) or sources.get(path.name, {})
        original = images.get(source.get("id"))
        kind = "thumbnail" if path.name in thumbs else "gallery"
        images[key] = (path, source.get("name", path.name), kind, original[3] if original else None)

    def run(item):
        key, (path, name, kind, label) = item
        with tempfile.TemporaryDirectory(dir=args.out.parent) as tmp:
            folder = Path(tmp)
            with Image.open(path) as im:
                if im.format == "JPEG":
                    shutil.copyfile(path, folder / "sample.jpg")
                else:
                    im.convert("RGBA").save(folder / "sample.png")
            truth_path = folder / "truth.json"
            truth_path.write_text(json.dumps({"sample": label}), encoding="utf8")
            out = folder / "result.json"
            command = ["node", "scripts/eval-recognition.mjs", str(folder), "--single", "--truth", str(truth_path), "--out", str(out)]
            try:
                sample_env = {**node_env, "PH_EVAL_CACHE": str(folder / "vite-cache")}
                subprocess.run(command, cwd=HUB, env=sample_env, check=True, timeout=100, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                result = json.loads(out.read_text(encoding="utf8"))[0]
            except (subprocess.SubprocessError, OSError, ValueError) as error:
                result = {"error": str(error), "truth": label, "metrics": {}}
                if isinstance(error, subprocess.CalledProcessError) and error.stderr:
                    result["error"] += "\n" + error.stderr.decode("utf8", errors="replace")[-2000:]
            result.update(name=name, file=key, group=kind)
            return result

    items = [(key, value) for key, value in images.items()
             if not args.match or any(term.lower() in f"{key} {value[1]}".lower() for term in args.match)]
    if not items:
        parser.error("No images matched")
    with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        results = list(pool.map(run, items))
    args.out.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf8")
    print(f"{len(results)} distinct images, {sum(bool(r.get('error')) for r in results)} errors")


if __name__ == "__main__":
    main()
