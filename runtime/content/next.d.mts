import type { Id, Node, Selection } from '../index.d.mts'

export type ResolverDeps = {
  read(ref: { id: Id; version?: number }): Node
  children(parent: Id): Node[]
  lexicon?: string[]
}

export type SelectionWithContext = Selection & {
  prefix?: string
  suffix?: string
}

export type SelectionCandidate = {
  selection: Selection
  reason: string
}

export type ResolvedSelection = {
  raw: Selection
  candidates: SelectionCandidate[]
}

export type RelocatedCandidate = Selection & {
  prefix: string
  suffix: string
  reason: string
}

export type RelocateStatus = 'exact' | 'ambiguous' | 'missing'

export type RelocateResult = {
  status: RelocateStatus
  candidates: RelocatedCandidate[]
}

export interface Resolver {
  resolveSelection(selection: Selection, options?: { lexicon?: string[] }): ResolvedSelection
  relocate(selection: SelectionWithContext, toVersion: number): RelocateResult
}

export function createResolver(deps: ResolverDeps): Resolver
