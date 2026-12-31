export type IssueCode =
  'duplicate' | 'large-tool' | 'base64-text' | 'over-budget' | 'unknown-cost' | 'growth'

export interface GuardIssue {
  code: IssueCode
  path: string
  relatedPath?: string
  bytes?: number
  tokens?: number
}

export interface GuardField {
  path: string
  /** Size of a serialized field or the UTF-8 text it contains. */
  bytes: number
  /** null for file and media parts without a local cost model. */
  tokens: number | null
  deltaTokens?: number
}

export interface GuardReport {
  status: 'ok' | 'warning' | 'over' | 'unknown'
  estimation: 'heuristic' | 'custom'
  /** UTF-8 size of the compact JSON representation. */
  bytes: number
  inputTokens: number
  reservedTokens: number
  contextWindow: number
  remainingTokens: number
  deltaTokens?: number
  fields: GuardField[]
  issues: GuardIssue[]
}

export interface GuardOptions {
  contextWindow: number
  /** Overrides the request's output limit. */
  reserveTokens?: number
  /** Previous report for the same conversation or a prepared request. */
  previous?: GuardReport
  /** Local counter called for each text segment, including serialized metadata. */
  countTokens?: (text: string) => number
  /** Minimum size for repeated text. Default 512 bytes. Media references match at any size. */
  duplicateMinBytes?: number
  /** Warn above this many estimated tokens per tool result. Default 2048. */
  largeToolTokens?: number
}
