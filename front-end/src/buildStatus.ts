import type { BuildSummary } from '@cdk/contract';

export const BUILD_STATES: Record<BuildSummary['status'], string> = { checking: 'Being checked', ready: 'Ready', failed: 'QA needs attention' };
