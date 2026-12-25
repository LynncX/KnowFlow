// KnowFlow evidence index. Source text and image coordinates stay together.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const INDEX_VERSION = 1;
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const stop = new Set('书 书里 这本 文中 哪儿 哪里 哪个 地方 哪一页 讲 讲了 如何 什么 怎么 为什么 哪些 关于 对于 对 我 希望 学习 想 要 想要 掌握 理解 帮 帮我 了解 是 的 了 吗 呢 有 和 及 与'.split(' '));
const clean = text => text.normalize('NFKC').toLowerCase()
  .replace(/(?<=\p{Script=Han})\s+|\s+(?=\p{Script=Han})/gu, '').trim();

export function words(text) {
  const normalized = clean(text).replace(/性的/gu, '性 的');
  // Preserve notation in mixed-script terms ("z 平面", "L 范数").
  // A lone variable is common in equations and a poor signal on its own.
  const mixed = [...normalized.matchAll(/(?<![a-z])([a-z])\s*(\p{Script=Han}{2})/gu)]
    .map(([, symbol, noun]) => symbol + noun);
  return [...segmenter.segment(normalized)]
    .filter(x => x.isWordLike && !stop.has(x.segment))
    .map(x => x.segment).concat(mixed);
}
function grams(text) {
  return (clean(text).replace(/[的对]/gu," ").match(/\p{Script=Han}+/gu) ?? []).flatMap(run => {
    const chars = [...run];
    return chars.slice(1).map((c,i) => chars[i]+c).filter(x => !stop.has(x));
  });
}
function union(boxes) {
  const x = Math.min(...boxes.map(r=>r[0])), y=Math.min(...boxes.map(r=>r[1]));
  return [x,y,Math.max(...boxes.map(r=>r[2])),Math.max(...boxes.map(r=>r[3]))];
}

export function parseOCR(raw, page) {
  const lines = new Map();
  let width, height;
  for (const row of raw.split(/\r?\n/).slice(1)) {
    const [level,,block,paragraph,line,,x,y,w,h,conf,...parts] = row.split('\t');
    if (level==='1') { width=Number(w); height=Number(h); }
    const text=parts.join('\t').trim();
    if (level!=='5'||!text) continue;
    const [left,top,bw,bh]=[x,y,w,h].map(Number);
    if (![left,top,bw,bh].every(Number.isFinite)||bw<=0||bh<=0) continue;
    const key=[block,paragraph,line].join(':');
    const box=[left,top,left+bw,top+bh];
    const prior=lines.get(key);
    const c=Number(conf), valid=conf?.trim()&&c>=0&&c<=100;
    lines.set(key,{bbox:prior?union([prior.bbox,box]):box,text:prior?prior.text+' '+text:text,
      total:(prior?.total??0)+(valid?c:0),count:(prior?.count??0)+(valid?1:0)});
  }
  if (!(width>0&&height>0)) throw new Error('Invalid OCR geometry for PDF page '+page);
  return { page,width,height,lines:[...lines.values()]
    .map(({total,count,...line})=>({...line,ocrConfidence:count?Math.round(total/count*10)/10:null}))
    .sort((a,b)=>a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0]) };
}

function units(page, whole) {
  const {width,height,lines}=page;
  const spans=whole?[lines]:lines.flatMap((_,i)=>i%3===0?[lines.slice(i,i+6)]:[]);
  return spans.filter(rows=>rows.length).map(rows=>{
    const b=union(rows.map(l=>l.bbox));
    const normalized=b.map((v,i)=>Math.min(1,Math.max(0,v/(i%2?height:width))));
    const confidence=rows.map(r=>r.ocrConfidence).filter(Number.isFinite);
    return {page:page.page, text:rows.map(l=>l.text).join('\n'), bbox:normalized,
      ocrConfidence:confidence.length?Math.round(10*confidence.reduce((a,b)=>a+b,0)/confidence.length)/10:null};
  });
}

export async function buildEvidence(ocrDir,{title='扫描资料',through=Infinity}={}) {
  const files=(await readdir(ocrDir)).filter(f=>/^[1-9]\d*\.tsv$/.test(f)&&parseInt(f)<=through)
    .sort((a,b)=>parseInt(a)-parseInt(b));
  if(!files.length) throw new Error('No OCR page TSVs found');
  const hash=(await readFile(join(ocrDir,'source.sha256'),'utf8')).trim();
  if(!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid source SHA-256');
  const pages=[];
  for(const file of files) pages.push(parseOCR(await readFile(join(ocrDir,file),'utf8'),parseInt(file)));
  return {version:INDEX_VERSION,document:{sha256:hash,title},pages};
}

// Explicit page replacement after targeted re-OCR; never mix two different PDFs.
export function overlayEvidence(base, replacement) {
  if(base.version!==INDEX_VERSION||replacement.version!==INDEX_VERSION||
    base.document.sha256!==replacement.document.sha256) throw new Error('Incompatible source or evidence index version');
  const pages=new Map(base.pages.map(p=>[p.page,p]));
  for(const p of replacement.pages) if(p.lines.length) pages.set(p.page,p);
  return {...base,pages:[...pages.values()].sort((a,b)=>a.page-b.page)};
}

// BM25 with separate word and CJK bigram fields. Bigrams improve matching across
// OCR/segmenter boundaries, not semantic equivalence or answer entailment.
function field(items, tokenizer) {
  const postings=new Map(), lengths=[];
  items.forEach((item,i)=>{
    const terms=tokenizer(item.text), counts=new Map();
    lengths.push(terms.length);
    for(const t of terms) counts.set(t,(counts.get(t)??0)+1);
    for(const [t,tf] of counts){
      if(!postings.has(t)) postings.set(t,[]);
      postings.get(t).push([i,tf]);
    }
  });
  const avg=lengths.reduce((a,b)=>a+b,0)/Math.max(1,items.length)||1;
  return function score(query,weight,scores){
    for(const term of new Set(tokenizer(query))){
      const hits=postings.get(term);
      if(!hits) continue;
      const idf=Math.log1p((items.length-hits.length+.5)/(hits.length+.5));
      for(const [i,tf] of hits){
        const norm=.25+.75*lengths[i]/avg;
        scores.set(i,(scores.get(i)??0)+weight*idf*tf*2.2/(tf+1.2*norm));
      }
    }
  };
}

export function createEvidenceSearch(index,{mode='hybrid'}={}) {
  if(index.version!==INDEX_VERSION) throw new Error('Unsupported evidence index version');
  if(!['page','passage','hybrid'].includes(mode)) throw new Error('Unknown search mode');
  const items=index.pages.flatMap(p=>units(p,mode==='page'));
  const wordField=field(items,words), gramField=mode==='hybrid'?field(items,grams):null;
  return function search(query,{limit=5,fromPage=1,toPage=Infinity}={}) {
    if(typeof query!=='string'||query.length>500||!Number.isInteger(limit)||limit<1||limit>50||
      !Number.isInteger(fromPage)||fromPage<1||!(toPage===Infinity||Number.isInteger(toPage))||toPage<fromPage)
      throw new Error('Invalid evidence query, limit or page range');
    const scores=new Map();
    wordField(query,1,scores);
    gramField?.(query,.45,scores);
    const ranked=[...scores].sort(([a,x],[b,y])=>y-x||a-b);
    const seen=new Set(), results=[];
    const terms=[...new Set(words(query))];
    for(const [i,score] of ranked){
      const item=items[i];
      if(item.page<fromPage||item.page>toPage||seen.has(item.page)) continue;
      seen.add(item.page);
      const text=clean(item.text);
      results.push({...item,document:index.document,score,matches:terms.filter(t=>text.includes(t))});
      if(results.length===limit) break;
    }
    return results;
  };
}
