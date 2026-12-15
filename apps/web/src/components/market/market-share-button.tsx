'use client';

import { IconButton } from '@chakra-ui/react';
import { useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';

type MarketShareProps = { slug: string; title: string };

/** Only the public detail URL belongs in a share, even when the visitor opened a personal tab. */
export async function shareMarket({ slug, title }: MarketShareProps): Promise<void> {
  const url = new URL(`/markets/${encodeURIComponent(slug)}`, window.location.origin).href;
  const data = { title, url };
  try {
    if (
      typeof navigator.share === 'function' &&
      (typeof navigator.canShare !== 'function' || navigator.canShare(data))
    ) {
      await navigator.share(data);
      return;
    }
  } catch (error) {
    // Dismissing the native sheet must leave the clipboard untouched.
    if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError')
      return;
  }

  try {
    await navigator.clipboard.writeText(url);
  } catch {
    toaster.create({ type: 'error', title: copy.marketShareFailed });
    return;
  }
  toaster.create({ type: 'success', title: copy.marketShareCopied });
}

export function MarketShareButton(props: MarketShareProps) {
  const [sharing, setSharing] = useState(false);
  const press = () => {
    if (sharing) return;
    setSharing(true);
    // Start synchronously while the click still grants user activation.
    void shareMarket(props).finally(() => setSharing(false));
  };

  return (
    <IconButton
      type="button"
      size="xs"
      boxSize="32px"
      borderRadius="pill"
      variant="outline"
      colorPalette="gray"
      aria-label={copy.marketShare}
      title={copy.marketShare}
      aria-busy={sharing || undefined}
      data-testid="market-share"
      onClick={press}
    >
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 15V3m-4 4 4-4 4 4M6 10H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-1" />
      </svg>
    </IconButton>
  );
}
