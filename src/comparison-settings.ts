import type { LocalComparison } from './app.ts';
import type { SourceMode } from './contract.ts';
import { createComparisonAdvisor } from './comparison-ai.ts';
import { createLiveComparison, fixtureComparison } from './comparison.ts';

export function comparisonSettings(env: NodeJS.ProcessEnv, mode: SourceMode, local: boolean): LocalComparison | undefined {
  const research = env.COMPARISON_MODE || (local && mode === 'fixture' ? 'fixture' : 'off');
  const ai = env.COMPARISON_AI || 'off';
  if (ai !== 'off' && ai !== 'claude') throw new Error('COMPARISON_AI must be off or claude');
  if (research !== 'off' && research !== 'fixture' && research !== 'live') {
    throw new Error('COMPARISON_MODE must be off, fixture or live');
  }
  if (ai !== 'off' && research !== 'live') throw new Error('COMPARISON_AI requires COMPARISON_MODE=live');
  if (research === 'off') return undefined;
  if (!local || research !== mode) throw new Error('Research requires loopback and COMPARISON_MODE matching DEALS_MODE');
  if (research === 'fixture') return { mode: research, lookup: fixtureComparison };
  const key = env.SERPER_API_KEY?.trim();
  if (!key) throw new Error('SERPER_API_KEY is required for live comparison');
  return {
    mode: research,
    lookup: createLiveComparison(key),
    ...(ai === 'claude' ? { recommend: createComparisonAdvisor() } : {}),
  };
}
