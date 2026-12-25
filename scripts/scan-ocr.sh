#!/usr/bin/env bash
# KnowFlow · 2026-12-24: reproducible local OCR trial for scanned textbooks.
# Usage: scripts/scan-ocr.sh BOOK.pdf OUTPUT_DIR 107-114,163,197 4
set -euo pipefail
if [[ ${1:-} == --help || ${1:-} == -h || $# -lt 2 ]]; then
  echo "Usage: $0 BOOK.pdf OUTPUT_DIR [PAGES=all] [JOBS=4]"
  echo "PAGES: all or comma-separated ranges. Requires Poppler and Tesseract chi_sim+eng."
  echo "Optional: TESSERACT=/path/to/tesseract, TESSDATA_PREFIX=/path/to/tessdata"
  echo "Set OCR_RETRY=1 to run single-block layout as a second pass and write *.retry.tsv."
  exit 0
fi
export book out OCR OMP_THREAD_LIMIT=1
export OCR_RETRY=${OCR_RETRY:-0}
book=$(realpath "$1")
out=$(realpath -m "$2")
OCR=${TESSERACT:-tesseract}
mkdir -p "$out"
fingerprint=$(sha256sum "$book")
fingerprint=${fingerprint%% *}
if [[ -f "$out/source.sha256" && $(<"$out/source.sha256") != "$fingerprint" ]]; then
  echo "Output directory belongs to a different PDF." >&2
  exit 1
fi
printf '%s\n' "$fingerprint" > "$out/source.sha256"
count=$(pdfinfo "$book" | awk '/^Pages:/ {print $2}')
case ${3:-all} in
  all) pages=$(seq "$count");;
  *) pages=$(awk -v list="$3" -v max="$count" 'BEGIN {
    n=split(list,parts,",")
    for(i=1;i<=n;i++){
      if(parts[i]!~/^[0-9]+(-[0-9]+)?$/) exit 1
      k=split(parts[i],r,"-"); a=r[1]+0; b=k==1?a:r[2]+0
      if(a<1 || b<a || b>max) exit 1
      for(j=a;j<=b;j++) if(!seen[j]++) print j
    }
  }');;
esac
printf '%s\n' "$pages" | xargs -P "${4:-4}" -n 1 bash -ec '
  n=$1
  suffix=tsv; mode=3
  if [[ "$OCR_RETRY" == 1 ]]; then suffix=retry.tsv; mode=6; fi
  [[ ! -s "$out/$n.$suffix" ]] || exit 0
  work=$(mktemp -d)
  trap '\''rm -rf -- "$work"'\'' EXIT
  pdftoppm -f "$n" -l "$n" -scale-to 1800 -singlefile -png "$book" "$work/page"
  "$OCR" "$work/page.png" "$work/result" -l chi_sim+eng --psm "$mode" tsv
  mv -- "$work/result.tsv" "$out/$n.$suffix"
' scan-page
