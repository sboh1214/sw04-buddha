import { hashKey, type QueryClient } from '@tanstack/react-query';

// The detail, stars and alert switches share a target. A live grid redraw
// publishes mutation observer option changes. Listening to the whole mutation
// cache from every target would make each redraw quadratic (see use-likes).
interface WatchPresses {
  listeners: Map<string, Set<() => void>>;
  targets: Map<string, number>;
  accounts: Map<string, number>;
}
const presses = new WeakMap<QueryClient, WatchPresses>();
function pressesOf(client: QueryClient): WatchPresses {
  let store = presses.get(client);
  if (!store) {
    store = { listeners: new Map(), targets: new Map(), accounts: new Map() };
    presses.set(client, store);
  }
  return store;
}

const target = (marketId: string, accountId?: string) =>
  hashKey([accountId, marketId.toLowerCase()]);

export function watchPressesOnTheWire(client: QueryClient, marketId: string, accountId?: string) {
  const key = target(marketId, accountId);
  return {
    pending: () => presses.get(client)?.targets.has(key) ?? false,
    subscribe: (notify: () => void) => {
      const { listeners } = pressesOf(client);
      const buttons = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, buttons);
      buttons.add(notify);
      return () => {
        buttons.delete(notify);
        if (!buttons.size) listeners.delete(key);
      };
    },
  };
}

interface Press {
  marketId: string;
  expectedAccountId: string;
}
export function beginWatchPress(client: QueryClient, { marketId, expectedAccountId }: Press) {
  const { targets, listeners, accounts } = pressesOf(client);
  const key = target(marketId, expectedAccountId);
  accounts.set(expectedAccountId, (accounts.get(expectedAccountId) ?? 0) + 1);
  targets.set(key, (targets.get(key) ?? 0) + 1);
  if (targets.get(key) === 1) listeners.get(key)?.forEach((notify) => notify());
}

/** Only the last overlapping write for this account owes a list refresh. */
export function finishWatchPress(
  client: QueryClient,
  { marketId, expectedAccountId }: Press,
): boolean {
  const { targets, listeners, accounts } = pressesOf(client);
  const key = target(marketId, expectedAccountId);
  const left = (targets.get(key) ?? 1) - 1;
  if (left) targets.set(key, left);
  else {
    targets.delete(key);
    listeners.get(key)?.forEach((notify) => notify());
  }
  const pending = (accounts.get(expectedAccountId) ?? 1) - 1;
  if (pending) accounts.set(expectedAccountId, pending);
  else accounts.delete(expectedAccountId);
  return pending === 0;
}
