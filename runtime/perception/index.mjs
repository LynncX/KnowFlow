import { check, required, encode } from '../core/store.mjs'

export function perception({get,run,create,command},append,read) {
  function ask(meta,input) {
    return command('ask',meta,input,() => {
      const {workspace,visible,selection,question} = input
      required(question)
      check(Array.isArray(visible) && visible.length > 0)
      const refs = visible.map(({id,version}) => {
        check(Number.isSafeInteger(version) && version > 0)
        read({id,version})
        return {id,version}
      })
      const {id,version,start,end,exact} = selection
      check(refs.some(r => r.id === id && r.version === version),'NOT_VISIBLE')
      const {kind,body:{text}} = read({id,version})
      check(kind === 'block' && Number.isInteger(start) && Number.isInteger(end) &&
        start >= 0 && end > start && end <= text.length &&
        text.slice(start,end) === exact && exact.isWellFormed(),'INVALID_SELECTION')
      const anchor = create('anchor')
      run('INSERT INTO anchors VALUES (?,?,?,?)',anchor,id,version,
        encode({type:'text',start,end,exact,prefix:text.slice(0,start).slice(-32).toWellFormed(),
          suffix:text.slice(end,end+32).toWellFormed()}))
      const snapshot = create('snapshot')
      run('INSERT INTO snapshots VALUES (?,?,?)',snapshot,required(workspace),
        encode({visible:refs,anchor}))
      const event = append(meta,'question.asked',[{id,version},{id:anchor}],{question},snapshot)
      return {anchor,snapshot,event}
    })
  }

  function restore(snapshot) {
    const row = get('SELECT * FROM snapshots WHERE id=?',required(snapshot))
    check(row,'NOT_FOUND')
    const {visible,anchor} = JSON.parse(row.state)
    const {node,version,selector} = get('SELECT * FROM anchors WHERE id=?',anchor)
    return {workspace:row.workspace,visible:visible.map(read),
      selection:{id:node,version,...JSON.parse(selector)}}
  }
  return {ask,restore}
}

// A visible neighbour is not a question target, nor evidence of comprehension.
export function exposureIndex({get,all,run,atomic},project) {
  function advance(limit) {
    return atomic(() => project('visible.v1',event => {
      if (!event.snapshot) return
      const {state} = get('SELECT state FROM snapshots WHERE id=?',event.snapshot)
      for (const {id,version} of JSON.parse(state).visible)
        run('INSERT INTO exposures VALUES (?,?,?) ON CONFLICT DO NOTHING',id,version,event.id)
    },limit))
  }

  function exposures(id) {
    return all(`SELECT x.version,e.id AS event,e.snapshot,e.occurred FROM exposures x
      JOIN events e ON x.event=e.id WHERE x.node=? ORDER BY e.occurred,e.seq`,required(id))
  }
  return {advance,exposures}
}
