/**
 * Shares one in-flight read between identical concurrent calls: while a read
 * for `key` on the same owners (a viem client, an Obol API client) is
 * pending, a second call gets the same promise instead of sending its own
 * requests. Nothing is cached: the entry is removed when the read settles,
 * so a later call reads again. A UI that renders the same OVM in several
 * places at once sends one set of requests instead of one per component.
 */
const NONE = {};

type Flights = Map<string, Promise<unknown>>;
const flights = new WeakMap<object, WeakMap<object, Flights>>();

export const shareInFlight = async <T>(
  owner: object,
  secondOwner: object | null | undefined,
  key: string,
  run: () => Promise<T>,
): Promise<T> => {
  const second = secondOwner ?? NONE;
  let byOwner = flights.get(owner);
  if (byOwner === undefined) {
    byOwner = new WeakMap();
    flights.set(owner, byOwner);
  }
  let pending = byOwner.get(second);
  if (pending === undefined) {
    pending = new Map();
    byOwner.set(second, pending);
  }
  const existing = pending.get(key);
  if (existing !== undefined) return await (existing as Promise<T>);
  const map = pending;
  const promise = run().finally(() => {
    if (map.get(key) === promise) map.delete(key);
  });
  map.set(key, promise);
  return await promise;
};
