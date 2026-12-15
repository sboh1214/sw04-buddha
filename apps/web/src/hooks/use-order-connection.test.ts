import { expect, it } from 'vitest';
import { orderConnectionReady } from './use-order-connection';

it('waits for the first connection, then requires an online socket of the current identity', () => {
  const socket = { identity: 'buyer', isConnected: () => true };
  expect(orderConnectionReady(null, 'buyer', true)).toBe(false);
  expect(orderConnectionReady(socket, 'buyer', false)).toBe(false);
  expect(orderConnectionReady(socket, undefined, true)).toBe(false);
  expect(orderConnectionReady(socket, null, true)).toBe(false);
  expect(orderConnectionReady(socket, 'other', true)).toBe(false);
  expect(orderConnectionReady(socket, 'buyer', true)).toBe(true);
  expect(orderConnectionReady({ ...socket, identity: null }, null, true)).toBe(true);
});
