/**
 * What the owner is told about a subscription running out — the stages and the words.
 *
 * Pure, so it runs without a database. Writing the alert, staying silent on a second run
 * and clearing it on renewal are in subscriptions.test.ts, against a real one.
 */

import { describe, expect, it } from 'vitest';
import {
  expiryAlertText,
  expiryStage,
  subscriptionExpiryPush,
  type ExpiringSubscription,
} from '../src/services/subscriptionAlerts.service.js';

const sub = (over: Partial<ExpiringSubscription> = {}): ExpiringSubscription => ({
  id: 's',
  name: 'Company domain',
  expiryDate: '2027-01-05',
  daysLeft: 6,
  autoRenew: false,
  ...over,
});

describe('how close it is', () => {
  it('is a threshold, so a morning the server was down is caught the next day', () => {
    expect([30, 8, 7, 5, 2, 1, 0, -1, -90].map(expiryStage)).toEqual([
      'month',
      'month',
      'week',
      'week',
      'week',
      'tomorrow',
      'today',
      'expired',
      'expired',
    ]);
  });
});

describe('what it says', () => {
  it('gives the date, never a countdown that is wrong by tomorrow', () => {
    const { title, body } = expiryAlertText(sub());
    expect(title).toBe('Company domain expires on 05-01-2027');
    expect(`${title} ${body}`).not.toMatch(/\bdays?\b/);
  });

  it('asks for something different when it renews by itself, and once it has gone', () => {
    expect(expiryAlertText(sub({ autoRenew: true })).body).toContain('card on file');
    expect(expiryAlertText(sub({ daysLeft: -1 })).title).toBe('Company domain expired on 05-01-2027');
  });

  it('is one push however many there are, and opens Subscriptions', () => {
    const one = subscriptionExpiryPush([sub()]);
    expect(one).toMatchObject({
      title: 'Company domain expires on 05-01-2027',
      url: '/owner/subscriptions',
    });
    expect(subscriptionExpiryPush([sub(), sub({ id: 't' })]).title).toBe(
      '2 subscriptions need attention',
    );
  });
});
