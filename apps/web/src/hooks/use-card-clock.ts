'use client';

import { useEffect, useRef, useState } from 'react';
import { tickingNow } from '@/lib/datetime';
import { cardChangeWait, type CardLabelsInput } from '@/lib/market-card';

/** Keep the countdown's original server instant through price patches and
 * scheduled → open. Client-only cards start without relative labels. */
export function useCardClock(market: CardLabelsInput, now: number | undefined) {
  const [anchor] = useState(now);
  const [clock, setClock] = useState(now);
  const origin = useRef<number | undefined>(undefined);
  const { status, openAt, closeAt } = market;
  const expiresAt = market.operatorRecommendation?.expiresAt;
  useEffect(() => {
    origin.current ??= performance.now();
    if (status !== 'open') return;
    const start = origin.current;
    const check = () => {
      const current = tickingNow(anchor, performance.now() - start, Date.now());
      setClock(current);
      const wait = cardChangeWait(openAt, closeAt, expiresAt, current);
      if (wait !== null) timer = setTimeout(check, wait);
    };
    let timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, [anchor, status, openAt, closeAt, expiresAt]);
  return clock;
}
