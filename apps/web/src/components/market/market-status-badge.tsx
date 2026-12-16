import { Badge } from '@chakra-ui/react';
import { MARKET_STATUS_PALETTE } from '@/lib/market-admin';
import { type LabelledMarket, marketStatusLabel } from '@/lib/market-status';

/** The server flags for disputes and delayed judgement take precedence over the ordinary label. */
export function MarketStatusBadge({
  market,
  compact = false,
  'data-testid': testId,
}: {
  market: LabelledMarket;
  compact?: boolean;
  'data-testid'?: string;
}) {
  return (
    <Badge
      colorPalette={MARKET_STATUS_PALETTE[market.status]}
      variant="subtle"
      flexShrink={compact ? '0' : undefined}
      data-testid={testId}
    >
      {marketStatusLabel(market)}
    </Badge>
  );
}
