import { required, check } from '../core/store.mjs'

export function knowledge({all,run,command},append) {
  function link(meta,input) {
    return command('link',meta,input,() => {
      const {source,predicate,target,evidence} = input
      check(source !== target)
      const result = run('INSERT INTO relations VALUES (?,?,?,?) ON CONFLICT DO NOTHING',
        required(source),required(predicate),required(target),required(evidence))
      if (!result.changes) return {added:false}
      append(meta,'relation.added',[{id:source},{id:target}],input)
      return {added:true}
    })
  }
  function links(id) {
    return all('SELECT * FROM relations WHERE source=? OR target=?',required(id),id)
  }
  return {link,links}
}
