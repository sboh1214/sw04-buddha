import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import { unescape as decodePercent } from 'node:querystring';
import ipaddr from 'ipaddr.js';
import {
  FEED_URL_KEY_SLOT,
  feedUrlAllowed,
  feedUrlCarriesCredential,
  feedUrlOnDomain,
  isFeedCredentialParam,
  normalizeSourceDomain,
} from './allowed-sources.js';
import { postLinkHref } from './post-document.js';

const MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const DEADLINE_MS = 10_000;
const GLOBAL_V6 = ipaddr.IPv6.parseCIDR('2000::/3');

type Failure = 'unsafe_url' | 'unavailable' | 'timeout' | 'too_large' | 'invalid_content';

/** Only this code can leave the collector. URL, resolver and stream errors can contain source data. */
export class CollectionError extends Error {
  readonly code: Failure;

  constructor(code: Failure) {
    super(code);
    this.name = 'CollectionError';
    this.code = code;
  }
}

function hostname(url: URL): string {
  return url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
}

function assertUnicast({ address, family }: LookupAddress): void {
  if ((family !== 4 && family !== 6) || address.includes('%') || isIP(address) !== family) {
    throw new CollectionError('unsafe_url');
  }
  const ip = ipaddr.parse(address);
  // Exclude special-purpose ranges, mapped addresses and IPv6 outside global unicast.
  if (ip.range() !== 'unicast' || (ip instanceof ipaddr.IPv6 && !ip.match(GLOBAL_V6))) {
    throw new CollectionError('unsafe_url');
  }
}

// Reject temporary credentials instead of stripping them and recording a different resource.
// Session ids also travel as path parameters (e.g. servlet URL rewriting). Inspect the
// decoded separators as well as the decoded field names before the first request or insert.
function hasAccessParameters(decoded: string): boolean {
  for (const part of decoded.split(/[?&;/#]/)) {
    const equals = part.indexOf('=');
    if (equals < 1) continue;
    const key = part.slice(0, equals).toLowerCase().replace(/[-_.]/g, '');
    if (
      isFeedCredentialParam(key) ||
      /^(?:(?:xamz|xgoog)?(?:signature|credential)|sig|keypairid|googleaccessid|awsaccesskeyid|authorization|auth|(?:j|aspnet|aspnetcore)?session(?:id)?|(?:php)?sessid|sid)$/.test(
        key,
      )
    )
      return true;
  }
  return false;
}

/** The same checks apply to the original link, every redirect and every article in a feed. */
export function publicUrl(input: string, domain?: string): URL {
  const href = postLinkHref(input);
  if (!href || !/^https?:\/\/[^\s/?#@\\]+(?:[/?#][^\s\\]*)?$/i.test(input)) {
    throw new CollectionError('unsafe_url');
  }
  const url = new URL(href);
  let decoded: string;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    throw new CollectionError('unsafe_url');
  }
  if (
    url.port ||
    decoded.toLowerCase().includes(FEED_URL_KEY_SLOT) ||
    feedUrlCarriesCredential(href) ||
    hasAccessParameters(decoded) ||
    (domain !== undefined && !feedUrlOnDomain(href, domain))
  ) {
    throw new CollectionError('unsafe_url');
  }
  const address = hostname(url);
  const family = isIP(address);
  if (family) {
    assertUnicast({ address, family });
  } else {
    const host = normalizeSourceDomain(href);
    if (!host || /\.(localhost|local|localdomain|internal|arpa|onion)$/.test(host)) {
      throw new CollectionError('unsafe_url');
    }
  }
  url.hash = '';
  return url;
}

// Decode percent escapes without interpreting literal '+' as space or failing on an
// unrelated '%' elsewhere in a document.
export function containsFeedKey(value: string, key: string): boolean {
  // API responses can embed percent-encoded URLs inside another encoded value.
  // Bound the work even on a deeply wrapped value and refuse unresolved nesting.
  for (let depth = 0; depth <= 3; depth++) {
    if (value.includes(key)) return true;
    if (!/%[0-9a-f]{2}/i.test(value)) return false;
    // Decode only percent runs. If an unrelated literal '%' is present,
    // querystring's byte-oriented fallback corrupts adjacent Unicode.
    value = value.replaceAll(/(?:%[0-9a-f]{2})+/gi, (encoded) => decodePercent(encoded));
  }
  return true;
}

// The worker has already matched the source and exact template to its allowlist. Validate
// the public part independently, before putting any secret into a URL. In particular, look
// for dot segments before the URL constructor has a chance to silently remove them.
function keyedUrl(template: string, domain: string, key: string): URL {
  try {
    const match = /^(https:\/\/[^/?#@\\\s]+)(\/[^?#\\\s]*)?(?:\?([^#\\\s]*))?$/i.exec(template);
    if (
      !match ||
      !feedUrlAllowed(template, domain) ||
      template.split(FEED_URL_KEY_SLOT).length !== 2 ||
      !key.trim() ||
      /\p{Cc}/u.test(key) ||
      containsFeedKey(template, key)
    ) {
      throw new CollectionError('unsafe_url');
    }
    const [, origin, path = '', query = ''] = match;
    const dotSegment = /(?:^|[/\\])\.{1,2}(?:[/\\]|$)/;
    if (dotSegment.test(decodeURIComponent(path)) || dotSegment.test(decodePercent(key))) {
      throw new CollectionError('unsafe_url');
    }

    let publicPart: string;
    if (path.split('/').includes(FEED_URL_KEY_SLOT)) {
      publicPart = template.replace(FEED_URL_KEY_SLOT, 'placeholder');
    } else {
      const fields = query.split('&');
      const slot = fields.findIndex((field) => field.includes(FEED_URL_KEY_SLOT));
      const [name, value, ...rest] = (fields[slot] ?? '').split('=');
      if (
        !name ||
        !/^[a-z0-9_-]+$/i.test(name) ||
        !isFeedCredentialParam(name) ||
        value !== FEED_URL_KEY_SLOT ||
        rest.length
      ) {
        throw new CollectionError('unsafe_url');
      }
      fields.splice(slot, 1);
      publicPart = origin + path + '?' + fields.join('&');
    }
    const checked = publicUrl(publicPart, domain);
    const request = new URL(template.replace(FEED_URL_KEY_SLOT, encodeURIComponent(key)));
    if (request.origin !== checked.origin) throw new CollectionError('unsafe_url');
    return request;
  } catch {
    // URL and encoding exceptions may contain the input.
    throw new CollectionError('unsafe_url');
  }
}

// The OS lookup cannot be cancelled. Stop waiting when the caller aborts and never use a late reply.
async function resolvePublic(url: URL, signal: AbortSignal): Promise<LookupAddress> {
  if (signal.aborted) throw new CollectionError('timeout');
  const address = hostname(url);
  const family = isIP(address);
  if (family) return { address, family }; // Checked by publicUrl.
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(new CollectionError('timeout'));
  signal.addEventListener('abort', abort, { once: true });
  let answers: LookupAddress[];
  try {
    answers = await Promise.race([
      lookup(address, { all: true, order: 'ipv4first' }),
      cancelled.promise,
    ]);
  } catch {
    throw new CollectionError(signal.aborted ? 'timeout' : 'unavailable');
  } finally {
    signal.removeEventListener('abort', abort);
  }
  if (!answers[0]) throw new CollectionError('unavailable');
  answers.forEach(assertUnicast);
  return answers[0];
}

/** Check an article link without visiting the page. */
export async function assertPublicAddress(url: URL, signal: AbortSignal): Promise<void> {
  await resolvePublic(publicUrl(url.href), signal);
}

function get(url: URL, pinned: LookupAddress, signal: AbortSignal): Promise<IncomingMessage> {
  const send = url.protocol === 'https:' ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    // A fresh connection with no ambient proxy or pool. Preserve Host, SNI and TLS verification,
    // but give the socket exactly the address we checked, even if DNS has since changed.
    const request = send(
      url,
      {
        agent: false,
        rejectUnauthorized: true,
        signal,
        family: pinned.family,
        lookup: (_host, options, callback) => {
          if (options.all) callback(null, [pinned]);
          else callback(null, pinned.address, pinned.family);
        },
        headers: { 'Accept-Encoding': 'identity' },
      },
      resolve,
    );
    request.on('error', reject);
    request.once('upgrade', (_response, socket) => {
      socket.destroy();
      reject(new CollectionError('invalid_content'));
    });
  });
}

async function readDocument(response: IncomingMessage, url: string, redirectedFrom: string[]) {
  if (response.statusCode !== 200) throw new CollectionError('unavailable');
  const { headers } = response;
  const contentType = headers['content-type'];
  // Node normally discards duplicate Content-Type and Location fields in response.headers.
  if (
    !contentType ||
    response.headersDistinct['content-type']?.length !== 1 ||
    headers['content-range']
  ) {
    throw new CollectionError('invalid_content');
  }
  const charset = contentType
    .split(';')
    .slice(1)
    .filter((part) => /^\s*charset\b/i.test(part));
  if (
    (headers['content-encoding'] ?? 'identity').toLowerCase() !== 'identity' ||
    (headers['transfer-encoding'] ?? 'chunked').toLowerCase() !== 'chunked' ||
    charset.length > 1 ||
    (charset[0] !== undefined && !/^\s*charset\s*=\s*(?:utf-?8|"utf-?8")\s*$/i.test(charset[0]))
  ) {
    throw new CollectionError('invalid_content');
  }
  if (Number(headers['content-length']) > MAX_BYTES) throw new CollectionError('too_large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new CollectionError('too_large');
    chunks.push(chunk);
  }
  if (!response.complete) throw new CollectionError('unavailable');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
    return { url, redirectedFrom, contentType, text };
  } catch {
    throw new CollectionError('invalid_content');
  }
}

/** One bounded GET chain. Each redirect and the final response are closed here. */
async function visitPublicUrl<T>(
  request:
    | { url: string; domain?: string | undefined }
    | { template: string; domain: string; key: string },
  onSuccess: (
    response: IncomingMessage,
    finalUrl: string,
    redirectedFrom: string[],
  ) => T | Promise<T>,
): Promise<T> {
  let current =
    'template' in request
      ? keyedUrl(request.template, request.domain, request.key)
      : publicUrl(request.url, request.domain);
  const redirectedFrom: string[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEADLINE_MS);
  try {
    for (let redirects = 0; ; redirects++) {
      const pinned = await resolvePublic(current, controller.signal);
      const response = await get(current, pinned, controller.signal);
      try {
        const { statusCode, headers } = response;
        if (statusCode !== undefined && statusCode >= 200 && statusCode < 300) {
          // The collector finishes reading before the finally block destroys the stream.
          return await onSuccess(
            response,
            'template' in request ? request.template : current.href,
            redirectedFrom,
          );
        }
        // Never parse or follow a Location for a request containing a key, even on the same host.
        if ('template' in request && statusCode && statusCode >= 300 && statusCode < 400) {
          throw new CollectionError('unsafe_url');
        }
        if (!statusCode || ![301, 302, 303, 307, 308].includes(statusCode) || !headers.location) {
          throw new CollectionError('unavailable');
        }
        const next = URL.parse(headers.location, current.href);
        if (
          redirects >= MAX_REDIRECTS ||
          response.headersDistinct.location?.length !== 1 ||
          !next ||
          (current.protocol === 'https:' && next.protocol !== 'https:')
        ) {
          throw new CollectionError('unsafe_url');
        }
        redirectedFrom.push(current.href);
        current = publicUrl(next.href, request.domain);
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw new CollectionError('timeout');
    if (error instanceof CollectionError) throw error;
    throw new CollectionError('unavailable');
  } finally {
    clearTimeout(timer);
  }
}

/** The collector (#436) only accepts a complete, bounded document on a 200 response. */
export async function fetchPublicDocument(
  url: string,
  domain?: string,
): Promise<{ url: string; redirectedFrom: string[]; contentType: string; text: string }> {
  return visitPublicUrl({ url, domain }, readDocument);
}

/** A single HTTPS request (#438). Only the unexpanded template may leave this boundary. */
export async function fetchKeyedDocument(
  template: string,
  domain: string,
  key: string,
): Promise<{ url: string; redirectedFrom: string[]; contentType: string; text: string }> {
  const document = await visitPublicUrl({ template, domain, key }, readDocument);
  if (containsFeedKey(document.text, key) || containsFeedKey(document.contentType, key)) {
    throw new CollectionError('invalid_content');
  }
  return document;
}

/**
 * Source reachability (#437). Some publishers reject HEAD. Stop the GET at the
 * final 2xx headers, without reading, decoding or logging any part of the body.
 * Neither addresses nor resolver or request errors leave this boundary.
 */
export async function probePublicUrl(url: string): Promise<boolean> {
  try {
    return await visitPublicUrl({ url }, () => true);
  } catch {
    return false;
  }
}
