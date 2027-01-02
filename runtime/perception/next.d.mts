import type { Event, Id, Json, Meta, Node, Ref } from '../index.d.mts'

export type ActivityStore = {
  get(sql: string, ...args: unknown[]): Record<string, any> | undefined
  all(sql: string, ...args: unknown[]): Record<string, any>[]
  run(sql: string, ...args: unknown[]): { changes: number | bigint }
  command<T>(name: string, meta: Meta, input: unknown, fn: () => T): T
  atomic<T>(fn: () => T): T
}

export type ActivityDeps = {
  store: ActivityStore
  append(
    meta: Meta,
    type: string,
    targets: { id: Id; version?: number | null }[],
    payload: Json,
    snapshot?: Id | null
  ): Id
  project(consumer: string, apply: (event: Event) => void, limit?: number): number
  read(ref: { id: Id; version?: number }): Node
}

export type BranchOpenedPayload = {
  topic: string
  from?: Ref
  mode?: 'inline' | 'split' | 'full'
  reason?: string
}

export type HintRequestedPayload = {
  level: 1 | 2 | 3 | 4 | 5
  scope: 'selection' | 'step' | 'concept' | 'question'
  prompt?: string
  anchor?: Id
}

export type AttemptSubmittedPayload = {
  prompt: string
  response: string
  outcome: 'correct' | 'incorrect' | 'partial' | 'ungraded'
  independent: boolean
  hintsUsed?: number
  anchor?: Id
  note?: string
}

export type ActivityInput =
  | { type: 'branch.opened'; target: Ref; workspace: string; payload: BranchOpenedPayload }
  | { type: 'hint.requested'; target: Ref; workspace: string; payload: HintRequestedPayload }
  | { type: 'attempt.submitted'; target: Ref; workspace: string; payload: AttemptSubmittedPayload }

export type ActivityReceipt = {
  event: Id
  type: ActivityInput['type']
  target: Ref
}

export type EvidenceCategory = 'contact' | 'hint' | 'assisted_attempt' | 'independent_attempt'

export type EvidenceRecord = {
  event: Id
  seq: number
  target: Ref
  type: ActivityInput['type']
  category: EvidenceCategory
  workspace: string
  actor: string
  device: string
  session: string
  occurred: number
  payload: BranchOpenedPayload | HintRequestedPayload | AttemptSubmittedPayload
}

export type EvidenceSummary = {
  target: Id
  versions: number[]
  counts: {
    contact: number
    hint: number
    assistedAttempt: number
    independentAttempt: number
  }
  contacts: EvidenceRecord[]
  hints: EvidenceRecord[]
  attempts: {
    independent: EvidenceRecord[]
    assisted: EvidenceRecord[]
  }
  timeline: EvidenceRecord[]
}

export interface Activity {
  record(meta: Meta, input: ActivityInput): ActivityReceipt
  advance(limit?: number): number
  evidence(id: Id): EvidenceSummary
}

export declare const ACTIVITY_SAMPLES: {
  readonly 'branch.opened': { readonly type: 'branch.opened'; readonly workspace: string; readonly payload: BranchOpenedPayload }
  readonly 'hint.requested': { readonly type: 'hint.requested'; readonly workspace: string; readonly payload: HintRequestedPayload }
  readonly 'attempt.submitted': { readonly type: 'attempt.submitted'; readonly workspace: string; readonly payload: AttemptSubmittedPayload }
}

export function createActivity(deps: ActivityDeps): Activity
