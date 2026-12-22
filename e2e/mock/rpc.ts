/** Answers for database functions; anything not listed answers null. */
export type RpcReplies = Record<string, (args: Record<string, unknown>) => unknown>;

export const REPLIES: RpcReplies = {
  // Another browser holds the automation lease, so this one never runs the simulation.
  claim_automation_lease: () => false,
};
