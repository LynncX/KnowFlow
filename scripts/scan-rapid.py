#!/usr/bin/env python3
"""2026-12-25 · Compare RapidOCR with the existing KnowFlow scan benchmark.

Usage: python scripts/scan-rapid.py BOOK.pdf OUT_DIR 107-116,163,196-198
Requires Poppler and an existing rapidocr-onnxruntime environment.
"""
import argparse
import csv
import hashlib
import re
import subprocess
import tempfile
import time
from pathlib import Path


def v6_options(det, rec, scratch):
    # Model directories are explicitly supplied; nothing is downloaded.
    import yaml

    det_model, rec_model = det / "inference.onnx", rec / "inference.onnx"
    for model in (det_model, rec_model):
        if not model.is_file():
            raise FileNotFoundError(model)
    chars = yaml.safe_load((rec / "inference.yml").read_text(encoding="utf-8"))["PostProcess"]["character_dict"]
    keys = Path(scratch) / "v6.keys"
    keys.write_text("\n".join(chars) + "\n", encoding="utf-8")
    return dict(det_model_path=str(det_model), rec_model_path=str(rec_model),
                rec_keys_path=str(keys), det_mean=[0.485, 0.456, 0.406],
                det_std=[0.229, 0.224, 0.225], det_thresh=0.2,
                det_box_thresh=0.45, det_unclip_ratio=1.4)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("pages", help="Comma-separated 1-based PDF pages or ranges")
    parser.add_argument("--v6-det", type=Path, help="Existing PP-OCRv6 medium detection model directory")
    parser.add_argument("--v6-rec", type=Path, help="Existing PP-OCRv6 medium recognition model directory")
    args = parser.parse_args()
    if bool(args.v6_det) != bool(args.v6_rec):
        parser.error("Provide both --v6-det and --v6-rec, or neither for bundled v4")
    pdf = args.pdf.resolve()
    info = subprocess.check_output(["pdfinfo", str(pdf)], text=True)
    count = int(re.search(r"(?m)^Pages:\s+(\d+)", info)[1])
    pages = set()
    for part in args.pages.split(","):
        match = re.fullmatch(r"(\d+)(?:-(\d+))?", part)
        if not match:
            parser.error(f"Invalid page range: {part}")
        first, last = int(match[1]), int(match[2] or match[1])
        if not 1 <= first <= last <= count:
            parser.error(f"Page range outside PDF: {part}")
        pages.update(range(first, last + 1))

    import cv2
    from rapidocr_onnxruntime import RapidOCR

    started = time.monotonic()
    args.out.mkdir(parents=True, exist_ok=True)
    with pdf.open("rb") as source:
        fingerprint = hashlib.file_digest(source, "sha256").hexdigest()
    manifest = args.out / "source.sha256"
    if manifest.exists() and manifest.read_text().strip() != fingerprint:
        parser.error("Output directory belongs to a different PDF")
    manifest.write_text(fingerprint + "\n")
    cv2.setNumThreads(1)
    with tempfile.TemporaryDirectory(prefix="knowflow-rapid-") as scratch:
        options = v6_options(args.v6_det, args.v6_rec, scratch) if args.v6_det else {}
        engine = RapidOCR(intra_op_num_threads=4, inter_op_num_threads=1, **options)
        prefix = str(Path(scratch) / "page")
        for page in sorted(pages):
            subprocess.run(["pdftoppm", "-f", str(page), "-l", str(page),
                            "-scale-to", "1800", "-singlefile", "-png",
                            str(pdf), prefix], check=True)
            img = cv2.imread(prefix + ".png")
            height, width = img.shape[:2]
            results, _ = engine(img, use_cls=False)
            with (args.out / f"{page}.tsv").open("w", encoding="utf-8", newline="") as file:
                writer = csv.writer(file, delimiter="\t", lineterminator="\n", quoting=csv.QUOTE_NONE, escapechar="\\")
                writer.writerow("level page_num block_num par_num line_num word_num left top width height conf text".split())
                writer.writerow([1, 1, 0, 0, 0, 0, 0, 0, width, height, -1, ""])
                for i, (box, text, confidence) in enumerate(results or (), 1):
                    xs, ys = zip(*box)
                    x, y = int(min(xs)), int(min(ys))
                    writer.writerow([5, 1, 1, 1, i, 1, x, y, int(max(xs))-x,
                                     int(max(ys))-y, 100*confidence, " ".join(text.split())])
    print(f"{len(pages)} pages in {time.monotonic()-started:.2f} s")


if __name__ == "__main__":
    main()
