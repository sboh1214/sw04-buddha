import { Button, Container, Heading, Stack, Text } from '@chakra-ui/react';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { copy } from '@/copy';

const TITLE = `${copy.notFoundTitle} | ${copy.appName}`;

export const metadata: Metadata = { title: TITLE };

/**
 * The one page of every address that is not there and of every `notFound()`, whichever route threw
 * it: no route has a not-found of its own. It never says what was hidden (ADR-0049).
 */
export default function NotFound() {
  return (
    <Container maxW="1320px" px="6" py="16" data-testid="not-found">
      {/* `metadata` titles the HTML as sent. In the browser the route that threw brings its own
          title (/charge's would name what is closed), and this one, drawn after it, stands. */}
      <title>{TITLE}</title>
      <Stack gap="4" align="center" textAlign="center" wordBreak="keep-all">
        <Heading as="h2" textStyle="headline">
          {copy.notFoundTitle}
        </Heading>
        <Text color="fg.muted">{copy.notFoundBody}</Text>
        <Button asChild size="sm" variant="outline">
          <NextLink href="/">{copy.navExplore}</NextLink>
        </Button>
      </Stack>
    </Container>
  );
}
