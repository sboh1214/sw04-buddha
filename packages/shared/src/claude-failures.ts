// Why a call to Claude gave no answer. Only the kind is kept, never the provider's message.
export const CLAUDE_FAILURES = [
  /** 401 or 403: the key is wrong, or may not use the model. */
  'auth',
  /** 402: the account has no credit left. */
  'billing',
  /** Any other 4xx: the provider refuses the request as it stands. */
  'request',
  'rate_limited',
  'server',
  'timeout',
  /** No connection, or an answer that is not the documented shape. */
  'network',
  /** This worker stopped before the answer came. Says nothing about the provider. */
  'stopped',
] as const;
export type ClaudeFailure = (typeof CLAUDE_FAILURES)[number];

/** Kinds that do not get better by themselves, so one of them already stops the calls. */
export const CLAUDE_LASTING_FAILURES = [
  'auth',
  'billing',
  'request',
] as const satisfies readonly ClaudeFailure[];

/** After this many failed calls in a row the calls stop too, whatever the kinds are. */
export const CLAUDE_OUTAGE_FAILURES = 3;

/** How long the calls stop, in minutes. Each failed try after a stop takes the next step. */
export const CLAUDE_OUTAGE_WAITS = [30, 60, 120, 240] as const;
