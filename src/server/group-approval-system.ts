// Group approval and pending-member restriction workflows have been removed.
// Groups and members are automatically activated without manual registration or approval gates.

export const APPROVAL_COMMAND_NAMES = new Set<string>();

export async function isUserApprovedInGroup(): Promise<boolean> {
  return true;
}

export async function enforceGroupApprovalModeration(): Promise<boolean> {
  return true;
}

export async function handleApprovalCommand(params: {
  updateId: number;
  command: string;
  rawArgsText: string;
  args: string[];
  message: unknown;
  ensureGroupRegistered: (chat: unknown) => Promise<unknown>;
}): Promise<{ handled: boolean; failed: boolean; reason: string; command?: string }> {
  return {
    handled: false,
    failed: false,
    reason: 'approval_system_removed',
    command: params.command,
  };
}
