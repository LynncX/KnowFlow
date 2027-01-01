import { check, encode, required } from '../core/store.mjs'

export function content(store, append) {
  const {get,all,run,create,command} = store

  function read({id,version = null}) {
    const row = get(`SELECT n.id,n.parent,n.position,o.kind,r.version,r.body,r.author,r.created
        FROM nodes n JOIN objects o USING(id)
        JOIN revisions r ON r.node=n.id AND r.version=coalesce(?,n.head)
        WHERE n.id=?`,version,required(id))
    check(row,'NOT_FOUND')
    return {...row,body:JSON.parse(row.body)}
  }

  function children(parent) {
    return all('SELECT id FROM nodes WHERE parent=? ORDER BY position',required(parent)).map(read)
  }

  function write(meta,id,version,body) {
    required(body?.text)
    run('INSERT INTO revisions VALUES (?,?,?,?,?)',id,version,encode(body),meta.actor,Date.now())
    const ref = {id,version}
    append(meta,version === 1 ? 'node.created' : 'node.revised',[ref],{})
    return ref
  }

  function add(meta,input) {
    return command('add',meta,input,() => {
      const {kind,parent = null,body} = input
      let position = 0
      if (kind === 'section' || kind === 'block') {
        check(['document','section'].includes(read({id:parent}).kind),'INVALID_PARENT')
        position = get('SELECT coalesce(max(position)+1,0) AS pos FROM nodes WHERE parent=?',parent).pos
      } else check(['document','concept'].includes(kind) && parent === null)
      const id = create(kind)
      run('INSERT INTO nodes VALUES (?,?,?,1)',id,parent,position)
      return write(meta,id,1,body)
    })
  }

  function revise(meta,input) {
    return command('revise',meta,input,() => {
      const {id,version,body} = input
      check(Number.isSafeInteger(version) && version > 0)
      check(run('UPDATE nodes SET head=head+1 WHERE id=? AND head=?',id,version).changes,'STALE_VERSION')
      return write(meta,id,version+1,body)
    })
  }

  return {read,children,add,revise}
}
