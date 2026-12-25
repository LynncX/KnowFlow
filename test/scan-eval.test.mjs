import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

test('scan benchmark keeps source coordinates and separates prose from exercise candidates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'knowflow-tsv-'));
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  const tsv = lines => [header, '1\t1\t0\t0\t0\t0\t0\t0\t1200\t1800\t-1\t',
    ...lines.map(([x,y,text],i)=>[5,1,1,1,i+1,1,x,y,220,22,95,text].join('\t'))].join('\n');
  try {
    await writeFile(join(dir, '3.tsv'), tsv([[80,60,'4-1 正文小节'],[80,100,'开环零点与根轨迹的终点']]));
    await writeFile(join(dir, '5.tsv'), tsv([[450,400,'习 题'],[100,500,'4-1 公式题'],
      [100,620,'42请参照图 4-38'],[100,900,'图 4-38'],[100,1300,'4-4']]));
    await writeFile(join(dir, '5.retry.tsv'), tsv([[100,1100,'4-3“补认的题号']]));
    await writeFile(join(dir, '7.tsv'), tsv([[100,150,'4-3 不应跨越缺页推断']]));
    const script = fileURLToPath(new URL('../scripts/scan-eval.mjs', import.meta.url));
    const result = JSON.parse(execFileSync(process.execPath,[script,dir,'--json'],{encoding:'utf8'}));
    assert.equal(result.pageCount,3);
    assert.equal(result.retrieval.find(q=>q.id==='rootLocus').passage[0].page,3);
    assert.deepEqual(result.candidates.map(e=>e.id),['4-1','4-2','4-3','4-4']);
    assert.equal(result.candidates[0].crop.y+result.candidates[0].crop.h,620);
    assert.deepEqual(result.candidates[1].figureRefs,['4-38']);
    assert.equal(result.candidates[1].status,'needs-review');
    assert.equal(result.candidates[2].recovered,true);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
