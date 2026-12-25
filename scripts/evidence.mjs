#!/usr/bin/env node
// KnowFlow · 2026-12-25: build, query and render a portable local evidence index.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildEvidence, createEvidenceSearch, overlayEvidence } from '../evidence/index.mjs';

const [action,...args]=process.argv.slice(2);
const load=async path=>JSON.parse(await readFile(path,'utf8'));
const print=value=>console.log(JSON.stringify(value,null,2));
const help=()=>console.log([
  'Usage: node scripts/evidence.mjs build OCR_DIR INDEX.json [TITLE]',
  '       node scripts/evidence.mjs overlay INDEX.json OCR_DIR NEW_INDEX.json',
  '       node scripts/evidence.mjs search INDEX.json "QUESTION" [LIMIT=5] [MODE=hybrid]',
  '       node scripts/evidence.mjs crop INDEX.json BOOK.pdf "QUESTION" OUTPUT_PREFIX [RANK=1]',
  '       node scripts/evidence.mjs bench INDEX.json CASES.json',
].join('\n'));

async function save(index,out){
  const tmp=out+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(tmp,JSON.stringify(index),{mode:0o600,flag:'wx'});
    await rename(tmp,out);
  } finally { await rm(tmp,{force:true}); }
  print({document:index.document,pages:index.pages.length});
}

async function main(){
  if(!action||/^--?h/.test(action)){help();return;}
  if(action==='build'&&args.length>=2&&args.length<=3){
    const [dir,out,title]=args;
    await save(await buildEvidence(dir,{title}),out);
  }else if(action==='overlay'&&args.length===3){
    const [file,dir,out]=args;
    await save(overlayEvidence(await load(file),await buildEvidence(dir)),out);
  }else if(action==='search'&&args.length>=2&&args.length<=4){
    const [file,query,limit='5',mode='hybrid']=args;
    print(createEvidenceSearch(await load(file),{mode})(query,{limit:Number(limit)}));
  }else if(action==='crop'&&args.length>=4&&args.length<=5){
    const [file,pdf,query,prefix,rank='1']=args;
    const index=await load(file);
    const hit=createEvidenceSearch(index)(query,{limit:Number(rank)}).at(Number(rank)-1);
    if(!hit) throw new Error('Evidence rank not found');
    const hash=createHash('sha256');
    for await(const chunk of createReadStream(pdf)) hash.update(chunk);
    if(hash.digest('hex')!==index.document.sha256) throw new Error('Source PDF does not match the evidence index');
    const {page,bbox}=hit;
    const {width,height}=index.pages.find(p=>p.page===page);
    const [x,y,r,b]=bbox.map((v,i)=>Math.round(v*(i%2?height:width)));
    if(r<=x||b<=y) throw new Error('Invalid evidence bounds');
    execFileSync('pdftoppm',['-f',String(page),'-l',String(page),'-scale-to',String(Math.max(width,height)),
      '-x',String(x),'-y',String(y),'-W',String(r-x),'-H',String(b-y),'-singlefile','-png',resolve(pdf),resolve(prefix)]);
    print(hit);
  }else if(action==='bench'&&args.length===2){
    const index=await load(args[0]), cases=await load(args[1]);
    if(!Array.isArray(cases)||!cases.length) throw new Error('Expected an array of benchmark cases');
    const rows=[];
    for(const mode of ['page','passage','hybrid']){
      const start=performance.now();
      const search=createEvidenceSearch(index,{mode});
      const buildMs=Math.round(performance.now()-start);
      let elapsed=0;
      const items=cases.map(({id,query,pages})=>{
        const t=performance.now(), hits=search(query,{limit:5});
        elapsed+=performance.now()-t;
        const rank=hits.findIndex(h=>pages.includes(h.page))+1;
        return {id,rank:rank||null,returned:hits.map(h=>h.page)};
      });
      rows.push({mode,top1:items.filter(x=>x.rank===1).length,top5:items.filter(x=>x.rank).length,
        mrrAt5:Number((items.reduce((a,x)=>a+(x.rank?1/x.rank:0),0)/items.length).toFixed(3)),
        buildMs,meanQueryMs:Number((elapsed/items.length).toFixed(2)),items});
    }
    print(rows);
  }else {help();process.exitCode=1;}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
