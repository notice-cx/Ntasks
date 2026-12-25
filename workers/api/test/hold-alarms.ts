import { runInDurableObject } from 'cloudflare:test';
import { store } from './store.ts';

// A test runs a store's alarm itself, with runDurableObjectAlarm(). The
// platform also runs an alarm once it is due, which on a slow machine falls
// between two steps of a test: the alarm the test then runs is gone, or its
// work is done twice. So in every test file the platform holds each alarm a
// century later than the store set it, and getAlarm() still answers with the
// time the store set.
const HELD_MS = 100 * 365 * 24 * 60 * 60 * 1000;

function holdAlarms(storage: DurableObjectStorage | DurableObjectTransaction): void {
  const prototype = Object.getPrototypeOf(storage) as typeof storage;
  const { getAlarm, setAlarm } = prototype;
  prototype.setAlarm = function (this: typeof storage, at, options) {
    return setAlarm.call(this, Number(at) + HELD_MS, options);
  };
  prototype.getAlarm = async function (this: typeof storage, options) {
    const at = await getAlarm.call(this, options);
    return at === null ? null : at - HELD_MS;
  };
}

await runInDurableObject(store(crypto.randomUUID()), async (_instance, { storage }) => {
  await storage.transaction(async (transaction) => holdAlarms(transaction));
  holdAlarms(storage);
});
