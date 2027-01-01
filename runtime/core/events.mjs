import { check, encode, required } from './store.mjs'

export function journal({get,all,run,create}) {
  function append(meta, type, targets, payload, snapshot = null) {
    const id = create('event')
    run(`INSERT INTO events(id,type,actor,device,session,occurred,snapshot,payload)
         VALUES (?,?,?,?,?,?,?,?)`, id,required(type),meta.actor,meta.device,meta.session,
         meta.occurred,snapshot,encode(payload))
    for (const {id:target,version = null} of targets)
      run('INSERT INTO event_targets VALUES (?,?,?)',id,target,version)
    return id
  }

  function events({after = 0,target = null,limit = 100} = {}) {
    check(Number.isSafeInteger(after) && after >= 0 && Number.isInteger(limit) && limit > 0 && limit <= 500)
    const filter = target === null ? '' : 'AND e.id IN (SELECT event FROM event_targets WHERE target=?)'
    return all(`SELECT e.*,o.created AS received FROM events e JOIN objects o ON o.id=e.id
        WHERE e.seq>? ${filter} ORDER BY e.seq LIMIT ?`,
        after,...(target === null ? [] : [required(target)]),limit).map(row => ({
      ...row, payload:JSON.parse(row.payload),
      targets:all('SELECT target AS id,version FROM event_targets WHERE event=?',row.id)
    }))
  }

  // Internal, synchronous projections only. External effects need a durable job.
  function project(consumer, apply, limit = 100) {
    required(consumer)
    check(apply.constructor.name === 'Function','ASYNC_TRANSACTION')
    const after = get('SELECT seq FROM checkpoints WHERE consumer=?',consumer)?.seq ?? 0
    const batch = events({after,limit})
    for (const event of batch) check(!apply(event)?.then,'ASYNC_TRANSACTION')
    if (batch.length) run('INSERT OR REPLACE INTO checkpoints VALUES (?,?)',consumer,batch.at(-1).seq)
    return batch.length
  }

  return {append,events,project}
}
