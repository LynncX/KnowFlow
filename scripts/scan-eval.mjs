#!/usr/bin/env node
// KnowFlow · 2026-12-24: offline scan benchmark, not a production OCR index.
// Usage: node scripts/scan-eval.mjs OCR_DIR [--json]
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const dir=process.argv[2];
if (!dir || /^--?h/.test(dir)) {
  console.log('Usage: node scripts/scan-eval.mjs OCR_DIR [--through PDF_PAGE] [--json] [--crop BOOK.pdf PDF_PAGE EXERCISE_ID OUTPUT_PREFIX]');
  process.exit(0);
}
const norm=s=>s.normalize('NFKC').replace(/[\s\p{P}]/gu,'');
function parse(raw,page) {
  let w,h;
  const lines=new Map();
  for (const r of raw.split(/\r?\n/).slice(1)) {
    const [level,,b,p,l,,x,y,width,height,,...text]=r.split('\t');
    if(level==='1') {w=+width;h=+height;}
    if(level!=='5' || !text.join('').trim()) continue;
    const key=[b,p,l].join(':');
    const row=lines.get(key)??{x:+x,y:+y,right:0,bottom:0,text:''};
    row.x=Math.min(row.x,+x); row.y=Math.min(row.y,+y);
    row.right=Math.max(row.right,+x+ +width);
    row.bottom=Math.max(row.bottom,+y+ +height);
    row.text+=(row.text?' ':'')+text.join('\t');
    lines.set(key,row);
  }
  return {page,w,h,lines:[...lines.values()].sort((a,b)=>a.y-b.y||a.x-b.x)};
}
const throughIndex=process.argv.indexOf('--through',3);
const through=throughIndex<0?Infinity:Number(process.argv[throughIndex+1]);
if(throughIndex>=0&&(!Number.isInteger(through)||through<1)) throw new Error('Invalid --through page');
const files=new Set(await readdir(dir));
const pages=await Promise.all([...files].filter(f=>/^\d+\.tsv$/.test(f)&&parseInt(f)<=through)
  .map(async f=>{
    const page=parseInt(f), primary=parse(await readFile(join(dir,f),'utf8'),page);
    const retry=page+'.retry.tsv';
    if(files.has(retry)) primary.retry=parse(await readFile(join(dir,retry),'utf8'),page).lines;
    return primary;
  }));
pages.sort((a,b)=>a.page-b.page);
if(!pages.length) throw new Error('No OCR TSV files found');

const queries={
  literal:['零点','稳定性','影响'],
  criterion:['稳定','极点|特征根','左半|负实部|实部为负','充分必要|充要条件','闭环特征方程|闭环传递函数的极点'],
  rootLocus:['开环零点','根轨迹','闭环极点|特征方程','终于|终点'],
  response:['闭环零点','动态性能','超调量|上升时间','影响'],
};
const anchor=({page,w,h})=>({page,imageWidth:w,imageHeight:h});
function hits(groups,whole) {
  return pages.flatMap(p=>{
    const windows=whole?[p.lines]:p.lines.flatMap((_,i)=>i%3===0?[p.lines.slice(i,i+6)]:[]);
    const best=windows.filter(w=>w.length).map(rows=>{
      const text=rows.map(r=>r.text).join('\n'), clean=norm(text);
      const matched=groups.flatMap(g=>g.split('|').find(t=>clean.includes(t))??[]);
      return {...anchor(p),text,matched,score:matched.length,
        y0:Math.min(...rows.map(l=>l.y)),y1:Math.max(...rows.map(l=>l.bottom))};
    }).sort((a,b)=>b.score-a.score)[0];
    return best?.score?[best]:[];
  }).sort((a,b)=>b.score-a.score||a.page-b.page).slice(0,10);
}
function extract() {
  const list=[];
  let chapter=null, number=0, previous=0;
  for(const p of pages) {
    const title=p.lines.find(l=>norm(l.text)==='习题'&&l.x>p.w*.23);
    if(title||p.page!==previous+1) {chapter=null;number=0;}
    previous=p.page;
    const starts=[];
    const markers=(lines)=>lines.flatMap(l=>{
      if((title&&l.y<=title.y)||l.x>p.w*.27) return [];
      const clean=l.text.normalize('NFKC').trim();
      const m=clean.match(/^(\d{1,2})\s*[-–—]\s*(\d{1,2})(?=$|[\s“”「\p{Script=Han}])/u);
      if(m) return [{id:m[1]+'-'+m[2],chapter:+m[1],number:+m[2],line:l}];
      const fused=clean.match(/^(\d{2,4})(?=\p{Script=Han})/u);
      return fused?[{fused:fused[1],line:l}]:[];
    });
    const primary=markers(p.lines);
    for(let m of primary) {
      if(m.fused) {
        const prev=starts.at(-1);
        if(!prev||m.fused!==String(chapter)+String(number+1)||
          Math.abs(m.line.x-prev.line.x)>p.w*.035) continue;
        m={...m,id:chapter+'-'+(number+1),chapter,number:number+1,recovered:true};
      }
      if(chapter===null&&title&&m.number===1) chapter=m.chapter;
      let gap=m.number-number-1;
      if(chapter!==m.chapter||gap<0||gap>(number===0?0:2)) continue;
      if(gap>0&&p.retry) {
        for(const r of markers(p.retry)) {
          if(r.chapter!==chapter||r.number!==number+1||r.number>=m.number||r.line.y>=m.line.y||
            r.line.y<=(starts.at(-1)?.line.y??0)) continue;
          starts.push({...r,gap:0,recovered:true});
          number=r.number;
        }
        gap=m.number-number-1;
      }
      starts.push({...m,gap});
      number=m.number;
    }
    starts.forEach(({id,line,recovered},i)=>{
      const y=line.y, end=starts[i+1]?.line.y??p.h;
      const rows=p.lines.filter(l=>l.y>=y&&l.y<end);
      const text=(recovered?[line,...rows.filter(r=>r.y>line.bottom)]:rows).map(l=>l.text).join('\n');
      const figureRefs=[...new Set([...text.matchAll(/图\s*(\d+)\s*[-–—]\s*(\d+)/g)].map(m=>m[1]+'-'+m[2]))];
      const top=Math.max(0,y-6);
      list.push({...anchor(p),id,text,figureRefs,crop:{x:0,y:top,w:p.w,h:end-top},
        status:'needs-review',recovered:!!recovered,mayContinue:i===starts.length-1,
        uncertainEnd:(starts[i+1]?.gap??0)>0});
    });
  }
  return list;
}
const retrieval=Object.entries(queries).map(([id,groups])=>({id,page:hits(groups,true),passage:hits(groups,false)}));
const candidates=extract();
const result={pageCount:pages.length,pagesWithText:pages.filter(p=>p.lines.length).length,retrieval,candidates};
const cropIndex=process.argv.indexOf('--crop',3);
if(cropIndex>=0) {
  const [pdf,page,id,prefix]=process.argv.slice(cropIndex+1);
  const item=candidates.find(e=>e.page===Number(page)&&e.id===id);
  if(!pdf||!prefix||!item) throw new Error('Provide a PDF, known exercise page and ID, and output prefix');
  const expected = await readFile(join(dir,'source.sha256'),'utf8').catch(error=>{
    if(error.code==='ENOENT') return '';
    throw error;
  });
  if(expected && execFileSync('sha256sum',['--',pdf],{encoding:'utf8'}).split(' ')[0]!==expected.trim()) {
    throw new Error('OCR and source PDF fingerprints differ');
  }
  const {x,y,w,h}=item.crop;
  execFileSync('pdftoppm',['-f',page,'-l',page,'-scale-to','1800','-x',String(x),'-y',String(y),
    '-W',String(w),'-H',String(h),'-singlefile','-png',pdf,prefix]);
  console.log(JSON.stringify(item,null,2));
}
else if(process.argv.includes('--json')) console.log(JSON.stringify(result,null,2));
else {
  console.log('OCR pages:',result.pageCount,'with text:',result.pagesWithText);
  for(const q of retrieval) console.log(q.id,...['page','passage'].map(m=>m+': '+q[m].slice(0,5).map(r=>r.page+'('+r.score+')').join(', ')));
  for(const e of candidates.slice(0,12)) console.log(e.id,'PDF',e.page,'figures:',e.figureRefs,'crop:',e.crop);
  console.log(candidates.length,'unverified exercise candidates');
}
