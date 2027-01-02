import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openRuntime} from '../index.mjs'
import {openStore} from '../core/store.mjs'
import {journal} from '../core/events.mjs'

const tempDirs = []
after(() => {
  for (const dir of tempDirs) rmSync(dir,{force:true,recursive:true})
})

function filename() {
  const dir = mkdtempSync(join(tmpdir(),'kf-'))
  tempDirs.push(dir)
  return join(dir,'library.sqlite')
}

function meta(key) {
  return {key,actor:'user:alice',device:'desktop',session:'s1',occurred:123}
}

function fixture(t,path) {
  const rt = openRuntime({learner:'alice',path})
  t.after(rt.close)
  const add = (kind,text,parent = null) =>
    rt.add(meta(text),{kind,body:{text},parent})
  const doc = add('document','优化')
  const section = add('section','采集函数',doc.id)
  const block = add('block','📖 标准 BO 使用代理模型',section.id)
  const other = add('block','下一段',section.id)
  const input = {workspace:'w',visible:[block,other],
    selection:{...block,start:6,end:8,exact:'BO'},question:'这里的 BO 指什么？'}
  return {rt,doc,section,block,other,input,add}
}

test('same block via chapter, concept and experience; frozen scene survives reopen',t => {
  const path = filename(t)
  const {rt,block,other,section,input,add} = fixture(t,path)
  const receipt = rt.ask(meta('ask'),input)
  const concept = add('concept','Bayesian Optimization')
  const edge = {source:block.id,target:concept.id,predicate:'mentions',evidence:receipt.anchor}
  rt.link(meta('edge'),edge)
  assert.equal(rt.link(meta('again'),edge).added,false)
  rt.revise(meta('edit'),{...block,body:{text:'改写后'}})
  assert.equal(rt.advance(2),2)
  const db = openRuntime({path,learner:'alice'})
  t.after(db.close)
  assert.equal(db.links(concept.id)[0].source,block.id)
  assert.deepEqual(db.children(section.id).map(b => b.id),[block.id,other.id])
  assert.equal(db.read({id:block.id}).body.text,'改写后')
  const event = db.events({target:block.id}).find(e => e.type === 'question.asked')
  assert.equal(event.payload.question,input.question)
  const scene = db.restore(event.snapshot)
  assert.equal(scene.visible[0].body.text,'📖 标准 BO 使用代理模型')
  assert.equal(scene.selection.exact,'BO')
  assert.equal(db.advance(),6)
  assert.equal(rt.advance(),0)
  assert.equal(rt.exposures(other.id)[0].event,event.id)
  assert.equal(rt.events({target:other.id}).length,1)
  assert.deepEqual(db.ask(meta('ask'),input),receipt)
  assert.throws(() => db.ask(meta('ask'),{...input,question:'不同'}),{code:'KEY_REUSED'})
  assert.throws(() => openRuntime({path,learner:'bob'}),{code:'WRONG_LEARNER'})
})

test('invalid selections and stale edits leave no partial changes',t => {
  const {rt,input,block,add} = fixture(t)
  for (const patch of [{exact:'O'},{start:-1},{version:2}])
    assert.throws(() => rt.ask(meta('invalid'),{...input,selection:{...input.selection,...patch}}))
  assert.throws(() => add('section','bad',block.id),{code:'INVALID_PARENT'})
  assert.throws(() => rt.revise(meta('edit'),{...block,body:{text:''}}))
  assert.equal(rt.read({id:block.id}).version,1)
  const edit = {...block,body:{text:'新'}}
  rt.revise(meta('edit'),edit)
  assert.throws(() => rt.revise(meta('late'),edit),{code:'STALE_VERSION'})
  assert.equal(rt.events().length,5)
})

test('projection writes and cursor rollback together',t => {
  const store = openStore(':memory:','a')
  t.after(store.close)
  const {append,project} = journal(store)
  store.atomic(() => append(meta('1'),'example',[],{}))
  store.run('CREATE TABLE test_projection (seq INTEGER PRIMARY KEY)')
  const apply = e => store.run('INSERT INTO test_projection VALUES (?)',e.seq)
  assert.throws(() => store.atomic(() => project('test',e => {
    apply(e)
    throw Error('failure')
  })),/failure/)
  assert.equal(store.atomic(() => project('test',apply)),1)
  assert.equal(store.atomic(() => project('test',apply)),0)
})

test('refuse legacy database without touching its tables',t => {
  const path = filename(t)
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE materials(id TEXT)')
  db.close()
  assert.throws(() => openRuntime({path,learner:'a'}),{code:'FOREIGN_DATABASE'})
  const check = new DatabaseSync(path,{readOnly:true})
  assert.equal(check.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n,1)
  check.close()
})

test('independent writers: retry is idempotent, concurrent edits cannot overwrite',t => {
  const path = filename(t)
  const {rt,block,input} = fixture(t,path)
  const second = openRuntime({path,learner:'alice'})
  const receipt = rt.ask(meta('ask'),input)
  assert.deepEqual(second.ask(meta('ask'),{question:input.question,...input}),receipt)
  const before = second.read(block)
  rt.revise(meta('first'),{...block,body:{text:'新版'}})
  assert.throws(() => second.revise(meta('second'),{
    id:before.id,version:before.version,body:{text:'冲突'}
  }),{code:'STALE_VERSION'})
  second.close()
  const db = new DatabaseSync(path,{readOnly:true})
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('SELECT count(*) AS n FROM snapshots').get().n,1)
  db.close()
})

test('close all handles, reopen and resume interrupted indexing',t => {
  const path = filename(t)
  const open = () => openRuntime({path,learner:'alice'})
  const first = open()
  const parent = first.add(meta('book'),{kind:'document',body:{text:'教材'}}).id
  const ref = first.add(meta('block'),{kind:'block',parent,body:{text:'BO'}})
  const {snapshot} = first.ask(meta('question'),{workspace:'w',visible:[ref],
    selection:{...ref,start:0,end:2,exact:'BO'},question:'是什么？'})
  first.advance(2)
  first.close()
  const next = open()
  t.after(next.close)
  assert.equal(next.advance(),1)
  assert.equal(next.exposures(ref.id)[0].snapshot,snapshot)
  assert.equal(next.restore(snapshot).visible[0].body.text,'BO')
})
