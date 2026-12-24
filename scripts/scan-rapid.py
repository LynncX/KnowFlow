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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("pages", help="Comma-separated 1-based PDF pages or ranges")
    args = parser.parse_args()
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
    engine = RapidOCR(intra_op_num_threads=4, inter_op_num_threads=1)
    with tempfile.TemporaryDirectory(prefix="knowflow-rapid-") as scratch:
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
