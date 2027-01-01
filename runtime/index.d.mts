export type Id = `kf://${string}/${string}`
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type Kind = 'document' | 'section' | 'block' | 'concept'
export type Ref = { id: Id; version: number }
export type Body = { text: string; [key: string]: Json }
export type Node = Ref & {
  parent: Id | null; position: number; kind: Kind
  author: string; created: number; body: Body
}
export type Meta = {
  key: string; actor: string; device: string; session: string; occurred: number
}
export type Edge = { source: Id; target: Id; predicate: string; evidence: Id }
export type Selection = Ref & { start: number; end: number; exact: string }
export type Scene = { workspace: string; visible: Ref[]; selection: Selection }
export type Event = {
  id: Id; seq: number; type: string; schema_version: number
  actor: string; device: string; session: string; occurred: number; received: number
  snapshot: Id | null; payload: Json; targets: { id: Id; version: number | null }[]
}
export interface Runtime {
  add(meta: Meta, input: {kind: Kind; parent?: Id | null; body: Body}): Ref
  revise(meta: Meta, input: Ref & {body: Body}): Ref
  read(ref: {id: Id; version?: number}): Node
  children(parent: Id): Node[]
  link(meta: Meta, edge: Edge): {added: boolean}
  links(id: Id): Edge[]
  ask(meta: Meta, input: Scene & {question: string}): {anchor: Id; snapshot: Id; event: Id}
  restore(snapshot: Id): {
    workspace: string; visible: Node[]
    selection: Selection & {type:'text'; prefix:string; suffix:string}
  }
  events(query?: {after?: number; target?: Id; limit?: number}): Event[]
  advance(limit?: number): number
  exposures(id: Id): {version:number; event:Id; snapshot:Id; occurred:number}[]
  close(): void
}
export function openRuntime(options: {learner: string; path?: string}): Runtime
