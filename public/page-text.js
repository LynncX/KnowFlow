// OCR text layer overlay: transparent, positionable spans over the page image
// make scanned pages selectable. Low-confidence lines stay out of the selection.
export const OCR_MIN_CONFIDENCE = 60;

// 选区高亮：浏览器原生高亮按 span 内部 10px 字形行盒绘制，与图片行错位，
// 因此禁用原生绘制，改为给选区触及的 span 盒子（与图片行等大）加自绘背景。
const trackedContainers = new Set();
function updateSelectionHighlight() {
  const sel = document.getSelection?.();
  for (const container of trackedContainers) {
    container.querySelectorAll('.page-text span.sel').forEach(s => s.classList.remove('sel'));
    if (!sel || sel.isCollapsed || !sel.rangeCount) continue;
    const range = sel.getRangeAt(0);
    container.querySelectorAll('.page-text span:not(.low)').forEach(span => {
      if (range.intersectsNode(span)) span.classList.add('sel');
    });
  }
}
document.addEventListener('selectionchange', updateSelectionHighlight);

export async function overlayPageText(container, item, page, stillCurrent) {
  trackedContainers.add(container);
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
  container.querySelectorAll(':scope > .page-text').forEach(old => old.remove());
  container.append(layer);
}

// MinerU 增强层：公式/插图/表格成为可点击对象。无增强数据的资料不发请求
// （客户端依据 library summary 的 enhanced 标记跳过）。
const KIND_LABELS = { equation: '公式', chart: '插图', table: '表格' };

export async function overlayPageObjects(container, item, page, stillCurrent) {
  // 翻页开始时立即移除上一页热区，避免新页图片加载前点到旧对象。
  container.querySelectorAll(':scope > .page-objects').forEach(old => old.remove());
  const data = await fetch('/api/media/' + item.id + '/objects?n=' + page).then(r => {
    if (!r.ok) throw new Error('增强层加载失败 ' + r.status);
    return r.json();
  });
  if (!stillCurrent() || !data?.blocks?.length) return;
  const layer = document.createElement('div');
  layer.className = 'page-objects';
  const card = document.createElement('div');
  card.className = 'object-card';
  card.hidden = true;
  const show = block => {
    const [x1, , x2, y2] = block.bbox;
    const title = document.createElement('strong');
    title.textContent = KIND_LABELS[block.kind] ?? block.kind;
    card.replaceChildren(title, button('×', () => { card.hidden = true; }));
    if (block.latex) {
      const code = document.createElement('code');
      code.className = 'latex';
      code.textContent = block.latex;
      card.append(code);
    }
    if (block.image) {
      const image = document.createElement('img');
      image.alt = title.textContent;
      image.src = '/api/media/' + item.id + '/mineru/' + encodeURIComponent(block.image);
      card.append(image);
    }
    if (block.kind === 'chart' || block.kind === 'equation') {
      const labGroup = document.createElement('div');
      labGroup.className = 'object-lab-group';
      const label = document.createElement('span');
      label.textContent = '活教材';
      const labButton = document.createElement('button');
      labButton.type = 'button';
      labButton.className = 'object-lab-btn';
      labButton.dataset.a = 'living-lab';
      labButton.dataset.target = JSON.stringify({ kind: block.kind === 'equation' ? 'formula' : 'figure',
        ...(block.latex ? { text: block.latex } : {}), bbox: block.bbox });
      labButton.textContent = '生成实验';
      // 不在 page-text 内绑定动作：由阅读器事件委托统一打开，避免换页后残留监听。
      labGroup.append(label, labButton);
      card.append(labGroup);
    }
    card.style.left = Math.min(x1 * 100, 60) + '%';
    card.style.top = (y2 * 100 + 1.5) + '%';
    card.style.maxWidth = Math.max(20, Math.round((x2 - x1) * 140)) + '%';
    card.hidden = false;
  };
  for (const block of data.blocks) {
    const [x1, y1, x2, y2] = block.bbox;
    const spot = document.createElement('button');
    spot.type = 'button';
    spot.className = 'object-spot ' + block.kind;
    spot.title = KIND_LABELS[block.kind] ?? block.kind;
    spot.style.left = (x1 * 100).toFixed(3) + '%';
    spot.style.top = (y1 * 100).toFixed(3) + '%';
    spot.style.width = ((x2 - x1) * 100).toFixed(3) + '%';
    spot.style.height = ((y2 - y1) * 100).toFixed(3) + '%';
    spot.addEventListener('click', () => show(block));
    layer.append(spot);
  }
  layer.append(card);
  container.append(layer);
  // 点空白处关闭当前卡的轻量实现：层内非热区点击即收起。
  layer.addEventListener('click', event => {
    if (!card.hidden && !card.contains(event.target) && event.target === layer) card.hidden = true;
  });
}
// Esc 关闭打开中的对象卡；模块级只注册一次。
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || document.querySelector('#living-lab')?.open) return;
  for (const card of document.querySelectorAll('.object-card')) card.hidden = true;
});

function button(label, action) {
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'object-close';
  close.textContent = label;
  close.addEventListener('click', action);
  return close;
}

// Announce selections with their page so downstream interactions (issue #5)
// can anchor them without touching the viewer internals.
export function bindPageSelection(container, getPage) {
  container.addEventListener('mouseup', () => {
    const text = String(getSelection?.() ?? '').trim();
    if (!text) return;
    container.dispatchEvent(new CustomEvent('pageselection', { detail: { page: getPage(), text }, bubbles: true }));
  });
}
