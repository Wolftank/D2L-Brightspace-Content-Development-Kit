import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SDKSessionInfo } from '@anthropic-ai/claude-agent-sdk';

const sdk = vi.hoisted(() => ({
  listSessions: vi.fn<() => Promise<SDKSessionInfo[]>>(),
  deleteSession: vi.fn<() => Promise<void>>(),
}));

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  listSessions: sdk.listSessions,
  deleteSession: sdk.deleteSession,
}));

const { createClaudeAgentDriver } = await import('./claude.js');

const WORKSPACE = 'C:\\data\\projects\\project-1\\workspace';

function session(sessionId: string): SDKSessionInfo {
  return { sessionId } as SDKSessionInfo;
}

beforeEach(() => {
  sdk.listSessions.mockReset().mockResolvedValue([]);
  sdk.deleteSession.mockReset().mockResolvedValue();
});

describe('ClaudeAgentDriver.deleteSessions', () => {
  it('deletes every session listed for the workspace, not only the latest, and returns how many', async () => {
    sdk.listSessions.mockResolvedValue([session('first'), session('fresh-after-resume-failed')]);

    const deleted = await createClaudeAgentDriver().deleteSessions(WORKSPACE);

    expect(deleted).toBe(2);
    expect(sdk.listSessions).toHaveBeenCalledWith({ dir: WORKSPACE, includeWorktrees: false });
    expect(sdk.deleteSession.mock.calls).toEqual([
      ['first', { dir: WORKSPACE }],
      ['fresh-after-resume-failed', { dir: WORKSPACE }],
    ]);
  });

  it('deletes nothing for a workspace with no sessions', async () => {
    expect(await createClaudeAgentDriver().deleteSessions(WORKSPACE)).toBe(0);
    expect(sdk.deleteSession).not.toHaveBeenCalled();
  });

  it('rejects when a session cannot be deleted', async () => {
    sdk.listSessions.mockResolvedValue([session('first')]);
    sdk.deleteSession.mockRejectedValue(new Error('EPERM: operation not permitted'));

    await expect(createClaudeAgentDriver().deleteSessions(WORKSPACE)).rejects.toThrow('EPERM');
  });
});
