import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pilotSettings } from '../src/pilot.ts';

const hosted = { host: 'pilot.example', token: 'guest passphrase for tests' };
const env = {
  PILOT_MODE: '1', PILOT_OPERATOR_TOKEN: 'operator credential for tests',
  AXIOMS_API_KEY: 'offline-test', PILOT_REQUEST_LIMIT: '10',
};

test('startup leaves the ordinary hosted and local profiles available', () => {
  assert.deepEqual(pilotSettings({}, 'fixture'), {});
  assert.deepEqual(pilotSettings({ PILOT_MODE: '0' }, 'live'), {});
  assert.throws(() => pilotSettings({ PILOT_MODE: 'yes' }, 'fixture'), /PILOT_MODE/);
});

test('pilot startup validates the host and distinct reader, operator and live credentials', () => {
  assert.throws(() => pilotSettings(env, 'fixture'), /PUBLIC_HOST/);
  assert.throws(() => pilotSettings(env, 'fixture', { ...hosted, token: hosted.token + ' ' }), /ACCESS_TOKEN/);
  for (const token of [undefined, 'short', hosted.token, ' ' + env.PILOT_OPERATOR_TOKEN]) {
    assert.throws(() => pilotSettings({ ...env, PILOT_OPERATOR_TOKEN: token }, 'fixture', hosted), /PILOT_OPERATOR_TOKEN/);
  }
  for (const key of [undefined, ' ', hosted.token, env.PILOT_OPERATOR_TOKEN]) {
    assert.throws(() => pilotSettings({ ...env, AXIOMS_API_KEY: key }, 'live', hosted), /AXIOMS_API_KEY/);
  }
});

test('pilot startup requires bounded whole numbers and enforces the feedback ceiling', () => {
  for (const value of [undefined, '', '-1', '0.5', '9007199254740992']) {
    assert.throws(() => pilotSettings({ ...env, PILOT_REQUEST_LIMIT: value }, 'live', hosted), /PILOT_REQUEST_LIMIT/);
  }
  for (const value of ['-1', '1.2', '11', '']) {
    assert.throws(() => pilotSettings({ ...env, PILOT_FEEDBACK_LIMIT: value }, 'live', hosted), /PILOT_FEEDBACK_LIMIT/);
  }
  for (const value of ['0', '1.5']) {
    assert.throws(() => pilotSettings({ ...env, PILOT_GRANT_LIMIT: value }, 'fixture', hosted), /PILOT_GRANT_LIMIT/);
  }
  for (const limit of [0, 1, 10]) {
    const { pilot, budget } = pilotSettings({ ...env, PILOT_REQUEST_LIMIT: String(limit) }, 'live', hosted);
    assert.equal(pilot.grantLimit, 25);
    assert.equal(pilot.feedbackEnabled, limit > 0);
    assert.deepEqual(pilot.budgetSnapshot(), budget.snapshot());
    assert.equal(budget.snapshot().feedbackLimit, Math.min(limit, 5));
  }
  const { pilot } = pilotSettings({ ...env, PILOT_FEEDBACK_LIMIT: '0', PILOT_GRANT_LIMIT: '4' }, 'live', hosted);
  assert.equal(pilot.grantLimit, 4);
  assert.equal(pilot.feedbackEnabled, false);
});

test('fixture pilot needs no key or allowance and issues no real feedback', () => {
  const { pilot, budget } = pilotSettings({
    PILOT_MODE: '1', PILOT_OPERATOR_TOKEN: env.PILOT_OPERATOR_TOKEN, PILOT_FEEDBACK_LIMIT: 'ignored',
  }, 'fixture', hosted);
  assert.equal(pilot.feedbackEnabled, false);
  assert.equal(budget, undefined);
});

test('pilot settings left behind without PILOT_MODE stop startup instead of starting an uncapped server', () => {
  // A missing PILOT_MODE line would otherwise start a plain hosted live server: no request ceiling, no guest cap,
  // the access link back on and metrics open to every guest.
  for (const name of ['PILOT_REQUEST_LIMIT', 'PILOT_FEEDBACK_LIMIT', 'PILOT_GRANT_LIMIT', 'PILOT_OPERATOR_TOKEN']) {
    assert.throws(() => pilotSettings({ [name]: '5' }, 'live', hosted), new RegExp(name + ' is set but PILOT_MODE is not'), name);
    assert.throws(() => pilotSettings({ [name]: '5' }, 'fixture'), new RegExp(name + ' is set but PILOT_MODE is not'), name);
  }
  // An explicit 0 is the operator's own choice to run without the pilot profile, and an empty value counts as unset.
  assert.deepEqual(pilotSettings({ PILOT_MODE: '0', PILOT_REQUEST_LIMIT: '5' }, 'live', hosted), {});
  assert.deepEqual(pilotSettings({ PILOT_REQUEST_LIMIT: '' }, 'live', hosted), {});
  assert.deepEqual(pilotSettings({}, 'live', hosted), {});
});
