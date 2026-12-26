// OCR text layer overlay: transparent, positionable spans over the page image
// make scanned pages selectable. Low-confidence lines stay out of the selection.
export const OCR_MIN_CONFIDENCE = 60;

export async function overlayPageText(container, item, page, stillCurrent) {
  const geometry = await fetch('/api/media/' + item.id + '/text?n=' + page).then(r => {
    if (!r.ok) throw new Error('文字层加载失败 ' + r.status);
    return r.json();
  });
  if (!stillCurrent() || !geometry?.lines?.length) return;
  const layer = document.createElement('div');
  layer.className = 'page-text';
  layer.lang = 'zh-CN';
  const { width = 1, height = 1 } = geometry;
  for (const line of geometry.lines) {
    const [x1, y1, x2, y2] = line.bbox;
    const span = document.createElement('span');
    span.textContent = line.text;
    if (line.ocrConfidence !== null && line.ocrConfidence < OCR_MIN_CONFIDENCE) span.className = 'low';
    // 定位精度对齐 pdf.js 官方 textLayer（src/display/text_layer.js:458）。
    span.style.left = (x1 / width * 100).toFixed(3) + '%';
    span.style.top = (y1 / height * 100).toFixed(3) + '%';
    span.style.width = ((x2 - x1) / width * 100).toFixed(3) + '%';
    span.style.height = ((y2 - y1) / height * 100).toFixed(3) + '%';
    layer.append(span);
  }
  container.append(layer);
}

// Announce selections with their page so downstream interactions (issue #5)
// can anchor them without touching the viewer internals.
export function bindPageSelection(container, getPage) {
  container.addEventListener('mouseup', () => {
    const text = String(getSelection?.() ?? '').trim();
    if (!text) return;
    container.dispatchEvent(new CustomEvent('pageselection', { detail: { page: getPage(), text } }));
  });
}
