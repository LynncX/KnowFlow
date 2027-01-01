import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startIndex, indexStatus, stopIndex, pageText, searchMedia, segments } from '../legacy/media.mjs';
import { parseOutline } from '../legacy/media-tools.mjs';

test('nested PDF bookmarks keep physical page numbers and skip invalid destinations', () => {
  assert.deepEqual(parseOutline(
    '<outline><item page="10">根轨迹 &amp; 稳定性</item><outline><item page="178">零点</item></outline><item page="682">越界</item></outline>', 681),
    [{ title:'根轨迹 & 稳定性', page:10,level:1 }, {title:'零点',page:178,level:2}]);
});

test('long scanned PDF uses content-addressed OCR, retaining exact page and image coordinates', async t => {
  const dir = await mkdtemp(join(tmpdir(),'knowflow-index-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const item = { kind:'pdf', sha256:'a'.repeat(64), pages:Array(681).fill('原生文本背景内容'),
    outline:[{page:160,title:'根轨迹',level:1}] };
  item.pages[177] = '';
  const ocr = join(dir,'ocr',item.sha256);
  await mkdir(ocr,{recursive:true});
  await writeFile(join(ocr,'178.tsv'), [
    'header', '1\t1\t0\t0\t0\t0\t0\t0\t100\t100\t-1\t',
    '5\t1\t1\t1\t1\t1\t10\t20\t40\t30\t95\t附加零点的影响'
  ].join('\n'));
  const file = join(dir,'resource','source.pdf');
  await startIndex(item,file);
  assert.equal(indexStatus(item).done,681);
  assert.equal(indexStatus(item).state,'ready');
  const [hit] = await searchMedia(item,file,'零点');
  assert.equal(hit.page,178);
  assert.deepEqual(hit.bbox,[0.1,0.2,0.5,0.5]);
  assert.equal(hit.title,'根轨迹');
  assert.equal(await pageText(item,file,178),'附加零点的影响');
  stopIndex(item);
});

test('video retrieval preserves subtitle timestamps and bounded navigation windows', async () => {
  const item = {kind:'video',duration:3600,name:'最优化',cues:[{start:928,end:953,text:'梯度下降法'}]};
  const [hit] = await searchMedia(item,'unused/source.mp4','梯度下降');
  assert.equal(hit.source,'captions');
  assert.ok(hit.start <= 928 && hit.end >= 953);
  assert.match(hit.text,/928.0 秒/);
  const windows = segments(item);
  assert.ok(windows.every((row,i) => row.end-row.start <= 90 && row.start === (windows[i-1]?.end ?? 0)));
  assert.equal(windows.at(-1).end,item.duration);
  stopIndex(item);
});
