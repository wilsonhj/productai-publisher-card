import type { Hosted, Pilot } from './app.ts';
import type { SourceMode } from './contract.ts';
import { PilotBudget } from './deals/budget.ts';

function wholeNumber(env: NodeJS.ProcessEnv, name: string, minimum: number, fallback?: number): number {
  const raw = env[name];
  if (raw === undefined && fallback !== undefined) return fallback;
  const value = Number(raw);
  if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(name + ' must be a whole number of at least ' + minimum);
  }
  return value;
}

export function pilotSettings(env: NodeJS.ProcessEnv, mode: SourceMode, hosted?: Hosted): {
  pilot?: Pilot; budget?: PilotBudget;
} {
  if (env.PILOT_MODE === undefined) {
    // Pilot settings without the switch would start a hosted server with no request ceiling and no guest cap.
    const stray = ['PILOT_REQUEST_LIMIT', 'PILOT_FEEDBACK_LIMIT', 'PILOT_GRANT_LIMIT', 'PILOT_OPERATOR_TOKEN'].find(name => env[name]);
    if (stray) throw new Error(stray + ' is set but PILOT_MODE is not. Set PILOT_MODE=1 for a pilot run, or PILOT_MODE=0 to run without it');
    return {};
  }
  if (env.PILOT_MODE === '0') return {};
  if (env.PILOT_MODE !== '1') throw new Error('PILOT_MODE must be 0 or 1');
  if (!hosted) throw new Error('Pilot mode requires PUBLIC_HOST and ACCESS_TOKEN');
  if (hosted.token !== hosted.token.trim()) throw new Error('ACCESS_TOKEN must have no surrounding whitespace in pilot mode');
  const operatorToken = env.PILOT_OPERATOR_TOKEN;
  if (operatorToken && operatorToken !== operatorToken.trim()) {
    throw new Error('PILOT_OPERATOR_TOKEN must have no surrounding whitespace');
  }
  if (!operatorToken || operatorToken.length < 24 || operatorToken === hosted.token) {
    throw new Error('PILOT_OPERATOR_TOKEN must be distinct from ACCESS_TOKEN and at least 24 characters');
  }
  const grantLimit = wholeNumber(env, 'PILOT_GRANT_LIMIT', 1, 25);
  if (mode === 'fixture') return { pilot: { operatorToken, grantLimit, feedbackEnabled: false } };

  const key = env.AXIOMS_API_KEY?.trim();
  if (!key || key === hosted.token || key === operatorToken) {
    throw new Error('Live pilot requires a separate AXIOMS_API_KEY');
  }
  const limit = wholeNumber(env, 'PILOT_REQUEST_LIMIT', 0);
  const feedbackLimit = wholeNumber(env, 'PILOT_FEEDBACK_LIMIT', 0, Math.min(5, limit));
  if (feedbackLimit > limit) throw new Error('PILOT_FEEDBACK_LIMIT must not exceed PILOT_REQUEST_LIMIT');
  const budget = new PilotBudget(limit, feedbackLimit);
  return {
    budget,
    pilot: { operatorToken, grantLimit, feedbackEnabled: feedbackLimit > 0, budgetSnapshot: () => budget.snapshot() },
  };
}
