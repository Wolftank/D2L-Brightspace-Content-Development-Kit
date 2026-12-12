import type { AgentDriver, AgentName } from './AgentDriver.js';
import { createClaudeAgentDriver } from './claude.js';
import { createScriptedAgentDriver } from './scripted.js';

/** The drivers this back end can run. */
export const AGENT_DRIVERS = ['claude', 'scripted'] as const satisfies readonly AgentName[];

/** The name of a driver this back end can run. */
export type DriverName = (typeof AGENT_DRIVERS)[number];

/** Builds the driver `name` names. */
export function createAgentDriver(name: DriverName): AgentDriver {
  switch (name) {
    case 'claude':
      return createClaudeAgentDriver();
    case 'scripted':
      return createScriptedAgentDriver();
  }
}
