import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEvidence, createEvidenceSearch, overlayEvidence, parseOCR } from '../evidence/index.mjs';

const sha='a'.repeat(64);
const tsv=(rows)=>[
  'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
  '1\t1\t0\t0\t0\t0\t0\t0\t1000\t2000\t-1\t',
  ...rows.map(([line,word,x,y,text])=>[5,1,1,1,line,word,x,y,90,30,95,text].join('\t')),
].join('\n');

test('anchors merge OCR words and use normalized top-left coordinates',()=>{
  const page=parseOCR(tsv([[1,1,20,200,'岩 层'],[1,2,150,198,'含水量']]),12);
  assert.deepEqual(page.lines[0].bbox,[20,198,240,230]);
  const hit=createEvidenceSearch({version:1,document:{sha256:sha},pages:[page]})('岩层含水量')[0];
  assert.equal(hit.page,12);
  assert.deepEqual(hit.bbox,[.02,.099,.24,.115]);
  assert.equal(hit.ocrConfidence,95);
  assert.equal(hit.document.sha256,sha);
});

test('portable evidence build ignores retry input, respects page scope and does not invent matches',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'knowflow-evidence-'));
  try{
    await writeFile(join(dir,'source.sha256'),sha+'\n');
    await writeFile(join(dir,'6.tsv'),tsv([[1,1,15,100,'降 水 量 的 季 节 变 化']]));
    await writeFile(join(dir,'21.tsv'),tsv([[1,1,15,100,'含 水 层 岩 石 的 渗 透 系 数']]));
    await writeFile(join(dir,'21.retry.tsv'),'ignored');
    const index=await buildEvidence(dir,{title:'test'});
    assert.deepEqual(index.pages.map(p=>p.page),[6,21]);
    assert.equal(JSON.stringify(index).includes(dir),false);
    const search=createEvidenceSearch(JSON.parse(JSON.stringify(index)));
    assert.equal(search('含水层的渗透系数在哪里？')[0].page,21);
    assert.deepEqual(search('企鹅化石'),[]);
    assert.deepEqual(search('渗透系数',{toPage:6}),[]);
    assert.throws(()=>search('含水层',{limit:0}),/Invalid/);
    assert.throws(()=>createEvidenceSearch({...index,version:2}),/version/);
    const replacement={...index,pages:[parseOCR(tsv([[1,1,10,10,'补充识别：毛细管']]),21)]};
    const overlaid=overlayEvidence(index,replacement);
    assert.equal(createEvidenceSearch(overlaid)('毛细管')[0].page,21);
    assert.equal(search('毛细管').length,0);
    assert.throws(()=>overlayEvidence(index,{...replacement,document:{sha256:'wrong'}}),/source/);
    await writeFile(join(dir,'source.sha256'),'wrong');
    await assert.rejects(buildEvidence(dir),/SHA-256/);
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
});

test('mixed notation retains variable and Chinese noun across OCR spaces',()=>{
  const pages=['s 平面上的极点','z 平 面 上 的 极 点'].map((text,i)=>parseOCR(tsv([[1,1,15,100,text]]),i+1));
  const search=createEvidenceSearch({version:1,pages});
  assert.equal(search('z平面')[0].page,2);
  assert.equal(search('s 平面')[0].page,1);
});
