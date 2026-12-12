'use client';

import { Box, Card, Heading, Link as ChakraLink, Stack, Text } from '@chakra-ui/react';
import { copy } from '@/copy';
import { useMarket } from '@/hooks/use-markets';
import { type Market } from '@/lib/api';
import {
  type DetailWidth,
  backgroundLinksShown,
  backgroundText,
  copyTestId,
} from '@/lib/market-detail';

/**
 * 배경 (N02 §4 질문·배경·규칙…, #122): the market's `description`, which the public DTO has always
 * carried and no screen drew. Plain text on a `pre-wrap` block exactly like 규칙 (rules-section.tsx):
 * no markdown renderer exists in this repo, and one for a paragraph would be a dependency plus an
 * HTML-injection surface. Under it, since #401 (ADR-0222; N07 §4.1 '배경 | … 근거 링크 포함'), its
 * 근거 링크: each address as its own text, opening in a new tab with no referrer, no opener and no
 * follow (`rel`), as 규칙's sources do; only an http(s) one is drawn (`backgroundLinksShown`). A
 * market with neither a description nor a link has no 배경 section at all (`backgroundText`); one
 * without links shows no list.
 *
 * Live for the reason `LiveRulesSection` is: the description changes while a market is open — by
 * an approved supplement since #80 (ADR-0101) — and the rest of the screen follows the
 * `['market', id]` row. The server's row is the fallback,
 * and this renders inside the page's `HydrationBoundary`, so the text is in the server's HTML.
 *
 * The detail draws 배경 in a different place at each width, so it renders one copy per width
 * (`DETAIL_SLOTS`), and `width` names this one: the card is `market-background-<width>`, its text
 * that with `-text` (`copyTestId`) and its list that with `-links`.
 */
export function LiveBackgroundSection({
  fallback,
  width,
}: {
  fallback: Market;
  width: DetailWidth;
}) {
  const market = useMarket(fallback.id).data ?? fallback;
  return <BackgroundSection market={market} testId={copyTestId('market-background', width)} />;
}

/**
 * 배경 as drawn from a market already in hand: the detail's live copy above, and the admin's 질문
 * 검토 화면 (#403, ADR-0225), whose 사용자 노출 미리보기 draws the stored row before it is public — the
 * member's own markup, never a copy of it. `testId` names the card; its text and its list take it
 * with `-text` and `-links`. Nothing when the market has neither a description nor a link.
 * `headingAs` is the card's heading level, `h2` on the member's detail and `h4` under the 질문 검토
 * 화면's `h3` preview heading, as `RulesSection`'s.
 */
export function BackgroundSection({
  market,
  testId,
  headingAs = 'h2',
}: {
  market: Pick<Market, 'description' | 'backgroundLinks'>;
  testId: string;
  headingAs?: 'h2' | 'h3' | 'h4';
}) {
  const description = backgroundText(market.description);
  const links = backgroundLinksShown(market.backgroundLinks);
  if (description === null && links.length === 0) return null;
  return (
    <Card.Root data-testid={testId}>
      <Card.Header>
        <Heading as={headingAs} size="md">
          {copy.marketBackground}
        </Heading>
      </Card.Header>
      <Card.Body>
        <Stack gap="3">
          {description !== null && (
            <Text whiteSpace="pre-wrap" wordBreak="break-word" data-testid={`${testId}-text`}>
              {description}
            </Text>
          )}
          {links.length > 0 && (
            <Box as="section" aria-label={copy.marketBackgroundLinks}>
              <Text fontSize="sm" fontWeight="medium" color="fg.muted">
                {copy.marketBackgroundLinks}
              </Text>
              <BackgroundLinkList links={links} testId={`${testId}-links`} />
            </Box>
          )}
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}

/**
 * 근거 링크 as a list (#401): each address as its own text, opening in a new tab with no referrer,
 * no opener and no follow, as 규칙's sources do. `links` must be `backgroundLinksShown`'s: http(s)
 * alone. 배경 draws it, and so does a rule version's 배경 근거 링크 (rule-versions-section.tsx).
 */
export function BackgroundLinkList({
  links,
  testId,
}: {
  links: readonly string[];
  testId: string;
}) {
  return (
    <Box as="ul" ps="5" listStyleType="disc" data-testid={testId}>
      {links.map((link) => (
        // The API refuses a link given twice, so the address is the item's identity.
        <Box as="li" key={link} fontSize="sm">
          <ChakraLink
            href={link}
            target="_blank"
            rel="noopener noreferrer nofollow"
            colorPalette="brand"
            color="colorPalette.fg"
            textDecoration="underline"
            wordBreak="break-all"
          >
            {link}
          </ChakraLink>
        </Box>
      ))}
    </Box>
  );
}
