import type { Edge, Event, Id, Node, Ref } from '../index.d.mts'

export type RetrievalStore = {
  get(sql: string, ...args: unknown[]): Record<string, any> | undefined
  all(sql: string, ...args: unknown[]): Record<string, any>[]
  run(sql: string, ...args: unknown[]): { changes: number | bigint }
  atomic<T>(fn: () => T): T
}

export type RetrievalDeps = {
  store: RetrievalStore
  project(consumer: string, apply: (event: Event) => void, limit?: number): number
  read(ref: { id: Id; version?: number }): Node
  links(id: Id): Edge[]
}

export type SearchReason =
  | { kind: 'match'; terms: string[]; summary: string }
  | { kind: 'related'; via: Ref; edge: Edge; summary: string }

export type SearchHit = {
  ref: Ref
  excerpt: string
  reason: SearchReason
}

export interface Retrieval {
  advance(limit?: number): number
  search(input: { query: string; limit?: number }): SearchHit[]
}

export function createRetrieval(deps: RetrievalDeps): Retrieval
