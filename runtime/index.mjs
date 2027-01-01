import {openStore} from './core/store.mjs'
import {journal} from './core/events.mjs'
import {content} from './content/index.mjs'
import {knowledge} from './knowledge/index.mjs'
import {perception,exposureIndex} from './perception/index.mjs'

export function openRuntime({path = ':memory:',learner}) {
  const store = openStore(path,learner)
  const {append,events,project} = journal(store)
  const nodes = content(store,append)
  return Object.freeze({
    ...nodes,
    ...knowledge(store,append),
    ...perception(store,append,nodes.read),
    ...exposureIndex(store,project),
    events,
    close:store.close
  })
}
