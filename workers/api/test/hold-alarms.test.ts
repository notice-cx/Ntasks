// hold-alarms.ts wraps the platform's own classes, which a Cloudflare tools
// update can change. Without this test, that would show only as other tests
// failing now and then.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { store } from './store.ts';

it('leaves a due alarm for the test to run, set in or out of a transaction', async () => {
  const stub = store(crypto.randomUUID());
  const due = Date.now() - 60_000;
  for (const inTransaction of [false, true]) {
    const set = await runInDurableObject(stub, async (_instance, { storage }) => {
      if (inTransaction) await storage.transaction((transaction) => transaction.setAlarm(due));
      else await storage.setAlarm(due);
      // The platform runs a due alarm within a few milliseconds.
      await scheduler.wait(100);
      return storage.transaction(async (transaction) => [await storage.getAlarm(), await transaction.getAlarm()]);
    });
    expect(set).toEqual([due, due]);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  }
});
