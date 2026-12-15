import type { LookupAddress, LookupAllOptions } from 'node:dns';
import { EventEmitter } from 'node:events';
import type { IncomingHttpHeaders, RequestOptions } from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertPublicAddress,
  CollectionError,
  fetchKeyedDocument,
  fetchPublicDocument,
  probePublicUrl,
  publicUrl,
} from './public-http.js';

// No resolver or socket in these tests. Keep the response a real stream for byte and abort checks.
type Get = (url: URL, options: RequestOptions, respond: (stream: Readable) => void) => EventEmitter;
const { dns, http, https } = vi.hoisted(() => ({
  dns: vi.fn<(name: string, options: LookupAllOptions) => Promise<LookupAddress[]>>(),
  http: vi.fn<Get>(),
  https: vi.fn<Get>(),
}));
vi.mock('node:dns/promises', () => ({ lookup: dns }));
vi.mock('node:http', () => ({ get: http }));
vi.mock('node:https', () => ({ get: https }));

const feed = 'https://news.example.org/feed';
const ipv4 = { address: '93.184.216.34', family: 4 };
const ipv6 = { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 };
const unsafe = new CollectionError('unsafe_url');

function reply(statusCode = 200, headers: IncomingHttpHeaders = {}, chunks = [Buffer.from('ok')]) {
  const contentType = headers['content-type'] ?? 'application/rss+xml';
  const stream = Object.assign(Readable.from(chunks), {
    statusCode,
    headers: { 'content-type': contentType, ...headers },
    headersDistinct: {
      'content-type': [contentType],
      location: headers.location ? [headers.location] : [],
    },
    complete: true,
  });
  return {
    stream,
    send: ((_url, _options, respond) => {
      respond(stream);
      return new EventEmitter();
    }) satisfies Get,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  dns.mockResolvedValue([ipv4]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('public destinations (#436)', () => {
  it('normalizes default ports and removes fragments, with the source domain checked by label', () => {
    expect(publicUrl('HTTPS://NEWS.example.org:443/feed#top', 'example.org').href).toBe(feed);
    expect(publicUrl('http://example.org:80/', 'example.org').href).toBe('http://example.org/');
    expect(() => publicUrl('https://otherexample.org/feed', 'example.org')).toThrow(unsafe);
    expect(() => publicUrl('https://example.org/', 'news.example.org')).toThrow(unsafe);
  });

  it.each([
    'file:///etc/hosts',
    'https:example.org',
    'https://example.org:80/feed',
    'http://example.org:8080/',
    'https://user:pass@example.org',
    'https://example.org/?service%4Bey=value',
    'https://example.org/?X-Amz-Credential=temporary',
    'https://example.org/?X-Amz-%53ignature=temporary',
    'https://example.org/?x-goog-signature=temporary',
    'https://example.org/?sig=temporary',
    'https://example.org/?Signature=temporary',
    'https://example.org/?Key-Pair-Id=temporary',
    'https://example.org/?sessionid=private',
    'https://example.org/?page=2&PHPSESSID=private',
    'https://example.org/?Asp.Net_SessionId=private',
    'https://example.org/article;jsessionid=private?public=1',
    'https://example.org/article%3Bj%73essionId%3Dprivate',
    'https://example.org/?type=1;sess_id=private',
    'https://example.org/article;access_token=temporary',
    'https://example.org/item%3Baccess%5Ftoken%3Dtemporary',
    'https://example.org/?item=1;serviceKey=temporary',
    'https://example.org/article/clientSecret=temporary',
    'https://example.org/?key={key}',
    'https://example.org/{key}/list',
    'https://example.org/%7b%6Bey%7d/',
    'http://localhost',
    'http://mail.localhost.',
    'http://host.internal',
    'http://host.local',
    'http://0/',
    'http://127.1/',
    'http://0x7f000001/',
    'http://169.254.169.254/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fe80::1]/',
  ])('rejects %s before DNS or GET', async (input) => {
    await expect(fetchPublicDocument(input)).rejects.toThrow(unsafe);
    expect(dns).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
    expect(https).not.toHaveBeenCalled();
  });

  it('accepts global unicast literals only outside a source domain, without another lookup', async () => {
    for (const host of [ipv4.address, `[${ipv6.address}]`]) {
      const url = `https://${host}/`;
      expect(() => publicUrl(url, 'example.org')).toThrow(unsafe);
      await assertPublicAddress(publicUrl(url), new AbortController().signal);
    }
    expect(dns).not.toHaveBeenCalled();
    expect(https).not.toHaveBeenCalled();
  });

  it.each([
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '192.0.2.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::127.0.0.1',
    '::ffff:10.1.2.3',
    'fd00::1',
    'fe80::1',
    '64:ff9b::a00:1',
    '2001:db8::1',
    '2002:7f00:1::1',
    'ff02::1',
  ])('rejects the entire answer if it also contains %s', async (address) => {
    dns.mockResolvedValue([ipv4, { address, family: address.includes(':') ? 6 : 4 }]);
    await expect(fetchPublicDocument(feed)).rejects.toThrow(unsafe);
    expect(https).not.toHaveBeenCalled();
  });

  it('validates article DNS without a GET and honors caller cancellation', async () => {
    const controller = new AbortController();
    dns.mockResolvedValueOnce([ipv6]);
    await assertPublicAddress(new URL(feed), controller.signal);
    expect(dns).toHaveBeenCalledWith('news.example.org', expect.objectContaining({ all: true }));
    dns.mockResolvedValueOnce([{ address: '192.168.0.1', family: 4 }]);
    await expect(assertPublicAddress(new URL(feed), controller.signal)).rejects.toThrow(unsafe);
    controller.abort();
    await expect(assertPublicAddress(new URL(feed), controller.signal)).rejects.toThrow('timeout');
    expect(dns).toHaveBeenCalledTimes(2);
    expect(https).not.toHaveBeenCalled();
  });
});

describe('public source reachability (#437)', () => {
  it('checks a redirected source without reading its body or sending credentials', async () => {
    const redirect = reply(302, {
      location: 'https://cdn.example.org/report.pdf#page=2',
      'set-cookie': ['sid=test'],
    });
    const pdf = reply(200, { 'content-type': 'application/pdf', 'content-length': '5000000' }, [
      Buffer.from([0xff]),
    ]);
    pdf.stream.complete = false;
    https.mockImplementationOnce(redirect.send).mockImplementationOnce(pdf.send);

    await expect(probePublicUrl(feed)).resolves.toBe(true);
    expect(dns.mock.calls.map(([name]) => name)).toEqual(['news.example.org', 'cdn.example.org']);
    expect(https.mock.calls[1]![0].href).toBe('https://cdn.example.org/report.pdf');
    for (const [, options] of https.mock.calls) {
      expect(options.agent).toBe(false);
      expect(options.headers).toEqual({ 'Accept-Encoding': 'identity' });
    }
    for (const { stream } of [redirect, pdf]) {
      expect(stream.readableDidRead).toBe(false);
      expect(stream.destroyed).toBe(true);
    }
  });

  it('accepts a successful empty response for a probe only', async () => {
    https.mockImplementationOnce(reply(204).send).mockImplementationOnce(reply(204).send);
    await expect(probePublicUrl(feed)).resolves.toBe(true);
    await expect(fetchPublicDocument(feed)).rejects.toThrow('unavailable');
  });

  it('refuses unsafe URLs before DNS and rechecks all addresses at every hop', async () => {
    await expect(probePublicUrl('http://127.0.0.1/')).resolves.toBe(false);
    await expect(probePublicUrl(feed + '?access_token=value')).resolves.toBe(false);
    expect(dns).not.toHaveBeenCalled();
    dns
      .mockResolvedValueOnce([ipv4])
      .mockResolvedValueOnce([ipv4, { family: 4, address: '10.0.0.1' }]);
    https.mockImplementationOnce(reply(307, { location: '/again' }).send);
    await expect(probePublicUrl(feed)).resolves.toBe(false);
    expect(https).toHaveBeenCalledTimes(1);
    expect(http).not.toHaveBeenCalled();
  });

  it('returns only false on DNS errors, socket errors and unsuccessful status codes', async () => {
    dns.mockRejectedValueOnce(new Error('resolver details'));
    const failure = reply(503);
    https
      .mockImplementationOnce(() => {
        const request = new EventEmitter();
        queueMicrotask(() => request.emit('error', new Error('network details')));
        return request;
      })
      .mockImplementationOnce(failure.send);
    for (let i = 0; i < 3; i++) await expect(probePublicUrl(feed)).resolves.toBe(false);
    expect(failure.stream.readableDidRead).toBe(false);
    expect(failure.stream.destroyed).toBe(true);
  });

  it('expires while waiting for redirected headers using the original deadline', async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<LookupAddress[]>();
    dns.mockReturnValueOnce(first.promise);
    https
      .mockImplementationOnce(reply(301, { location: '/next' }).send)
      .mockImplementationOnce((_url, options) => {
        const request = new EventEmitter();
        options.signal!.addEventListener('abort', () =>
          request.emit('error', new Error('aborted')),
        );
        return request;
      });
    const result = probePublicUrl(feed);
    await vi.advanceTimersByTimeAsync(9_999);
    first.resolve([ipv4]);
    await vi.advanceTimersByTimeAsync(0);
    expect(https).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('approved keyed sources (#438)', () => {
  const key = 'test+key/=?&%#';
  const encoded = 'test%2Bkey%2F%3D%3F%26%25%23';
  const domain = 'example.org';
  const query = feed + '?page=1&serviceKey={key}&type=json';
  const path = feed + '/{key}/json/kr/1/10';

  it.each([query, path])('sends one encoded value over pinned HTTPS for %s', async (template) => {
    https.mockImplementationOnce(reply().send);
    await expect(fetchKeyedDocument(template, domain, key)).resolves.toEqual({
      url: template,
      redirectedFrom: [],
      text: 'ok',
      contentType: 'application/rss+xml',
    });
    expect(dns).toHaveBeenCalledTimes(1);
    expect(dns).toHaveBeenCalledWith('news.example.org', expect.objectContaining({ all: true }));
    expect(http).not.toHaveBeenCalled();
    expect(https).toHaveBeenCalledTimes(1);
    const [url, options] = https.mock.calls[0]!;
    expect(url.href).toBe(template.replace('{key}', encoded));
    expect(options).toMatchObject({ agent: false, rejectUnauthorized: true });
    expect(options.headers).toEqual({ 'Accept-Encoding': 'identity' });
    const callback = vi.fn();
    options.lookup!(url.hostname, {}, callback);
    expect(callback).toHaveBeenCalledWith(null, ipv4.address, 4);
  });

  it.each([
    feed,
    query.replace('https:', 'http:'),
    query.replace('news.example.org', 'badexample.org'),
    query.replace('news.example.org', 'news.example.org:8443'),
    query.replace('news.example.org', 'user@news.example.org'),
    query + '#section',
    query + '&apiKey={key}',
    query + '&serviceKey=another',
    query + '&s%69g=another',
    query + '&value=%7bkey%7d',
    feed + '/{key}/?token=another',
    feed + '/{key};suffix',
    feed + '/prefix-{key}',
    feed + '/%7Bkey%7D',
    feed + '/{key}/../other',
    feed + '/%2e/{key}',
    feed + '/%2E./{key}',
    feed + '?q={key}',
    feed + '?serviceKey=prefix{key}',
    feed + '?serviceKey={key}=',
    feed + '?{key}=value',
    feed + '?serviceKey={key}&value=' + encoded,
    'https://{key}.example.org/feed',
  ])('rejects an unsafe or ambiguous template before DNS for %s', async (template) => {
    await expect(fetchKeyedDocument(template, domain, key)).rejects.toThrow(unsafe);
    expect(dns).not.toHaveBeenCalled();
    expect(http).not.toHaveBeenCalled();
    expect(https).not.toHaveBeenCalled();
  });

  it.each(['', ' ', '.', '..', '%2E.', '../other', '\n', '\ud800'])(
    'refuses an invalid key before DNS',
    async (invalid) => {
      await expect(fetchKeyedDocument(path, domain, invalid)).rejects.toThrow(unsafe);
      expect(dns).not.toHaveBeenCalled();
      expect(https).not.toHaveBeenCalled();
    },
  );

  it('keeps the same destination checks and refuses slots on the public transport', async () => {
    for (const input of [query, path, query.replace('{key}', encoded)]) {
      await expect(fetchPublicDocument(input, domain)).rejects.toThrow(unsafe);
      await expect(probePublicUrl(input)).resolves.toBe(false);
    }
    expect(dns).not.toHaveBeenCalled();
    dns.mockResolvedValueOnce([ipv4, { address: '10.0.0.1', family: 4 }]);
    await expect(fetchKeyedDocument(path, domain, key)).rejects.toThrow(unsafe);
    expect(https).not.toHaveBeenCalled();
  });

  it.each([300, 301, 302, 303, 307, 308])('refuses even same-host redirects (%i)', async (code) => {
    const redirect = reply(code, { location: '/next/' + encoded });
    https.mockImplementationOnce(redirect.send);
    await expect(fetchKeyedDocument(query, domain, key)).rejects.toThrow(unsafe);
    expect(redirect.stream.destroyed).toBe(true);
    expect(dns).toHaveBeenCalledTimes(1);
    expect(https).toHaveBeenCalledTimes(1);
    expect(http).not.toHaveBeenCalled();
  });

  it.each([
    key,
    encoded,
    encoded.toLowerCase(),
    '%74' + encoded.slice(1),
    encodeURIComponent(encoded),
  ])('rejects a reflected credential in the body or media type', async (echo) => {
    https
      .mockImplementationOnce(reply(200, {}, [Buffer.from('100% ' + echo)]).send)
      .mockImplementationOnce(reply(200, { 'content-type': 'text/plain; id=' + echo }).send);
    for (const template of [query, path]) {
      await expect(fetchKeyedDocument(template, domain, key)).rejects.toThrow('invalid_content');
    }
  });

  it('finds a partially encoded Unicode key next to an unrelated percent sign', async () => {
    https.mockImplementationOnce(reply(200, {}, [Buffer.from('100% 키%2Btoken')]).send);
    await expect(fetchKeyedDocument(query, domain, '키+token')).rejects.toThrow('invalid_content');
  });

  it('discards request error details and refuses partial responses', async () => {
    https
      .mockImplementationOnce((url) => {
        throw new Error(url.href);
      })
      .mockImplementationOnce(reply(206).send);
    for (const template of [query, path]) {
      const failure = await fetchKeyedDocument(template, domain, key).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(CollectionError);
      expect(failure).toMatchObject({ code: 'unavailable', message: 'unavailable' });
      expect(failure).not.toHaveProperty('cause');
      expect(JSON.stringify(failure)).not.toContain(encoded);
    }
  });
});

describe('one bounded document (#436)', () => {
  it('keeps the TLS hostname and pins only a verified address on a fresh connection', async () => {
    dns.mockResolvedValueOnce([ipv6, ipv4]);
    const type = 'application/rss+xml; charset="UTF-8"';
    const bytes = Buffer.from('발표');
    https.mockImplementationOnce(
      reply(200, { 'content-type': type }, [bytes.subarray(0, 1), bytes.subarray(1)]).send,
    );
    await expect(fetchPublicDocument(feed, 'example.org')).resolves.toEqual({
      url: feed,
      redirectedFrom: [],
      contentType: type,
      text: '발표',
    });
    const [url, options] = https.mock.calls[0]!;
    expect(url.href).toBe(feed);
    expect(options).toMatchObject({ agent: false, family: 6 });
    expect(options.headers).toEqual({ 'Accept-Encoding': 'identity' });
    const callback = vi.fn();
    options.lookup!(url.hostname, {}, callback);
    expect(callback).toHaveBeenCalledWith(null, ipv6.address, 6);
    options.lookup!(url.hostname, { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, [ipv6]);
    expect(dns).toHaveBeenCalledTimes(1);
  });

  it('follows three checked redirects, discards bodies and returns the final URL', async () => {
    const first = reply(301, { location: feed, 'set-cookie': ['sid=test'] });
    http.mockImplementationOnce(first.send);
    https
      .mockImplementationOnce(reply(303, { location: '/next' }).send)
      .mockImplementationOnce(reply(307, { location: '//cdn.example.org/final#section' }).send)
      .mockImplementationOnce(reply().send);
    await expect(fetchPublicDocument('http://example.org/', 'example.org')).resolves.toEqual({
      url: 'https://cdn.example.org/final',
      redirectedFrom: ['http://example.org/', feed, 'https://news.example.org/next'],
      text: 'ok',
      contentType: 'application/rss+xml',
    });
    expect(first.stream.destroyed).toBe(true);
    expect(dns.mock.calls.map(([name]) => name)).toEqual([
      'example.org',
      'news.example.org',
      'news.example.org',
      'cdn.example.org',
    ]);
    expect(https.mock.calls[0]![1].headers).toEqual({ 'Accept-Encoding': 'identity' });
  });

  it.each([
    '//outside.example/feed',
    'http://news.example.org/',
    'https://127.0.0.1/',
    '/?authToken=test',
    '/?PHPSESSID=private',
    '/story;jsessionid=private',
    '/{key}/',
    'https://news.example.org:8080/',
    'https://[',
  ])('refuses a redirect to %s before connecting', async (location) => {
    https.mockImplementationOnce(reply(302, { location }).send);
    await expect(fetchPublicDocument(feed, 'example.org')).rejects.toThrow(unsafe);
    expect(https).toHaveBeenCalledTimes(1);
    expect(http).not.toHaveBeenCalled();
    expect(dns).toHaveBeenCalledTimes(1);
  });

  it('rejects ambiguous redirects, partial documents and duplicate media types', async () => {
    const redirect = reply(302, { location: '/next' });
    redirect.stream.headersDistinct.location.push('/other');
    const document = reply();
    document.stream.headersDistinct['content-type'].push('text/html; charset=euc-kr');
    https
      .mockImplementationOnce(redirect.send)
      .mockImplementationOnce(document.send)
      .mockImplementationOnce(reply(200, { 'content-range': 'bytes 0-1/3' }).send);
    await expect(fetchPublicDocument(feed)).rejects.toThrow(unsafe);
    await expect(fetchPublicDocument(feed)).rejects.toThrow('invalid_content');
    await expect(fetchPublicDocument(feed)).rejects.toThrow('invalid_content');
  });

  it('closes an unexpected protocol upgrade without waiting for another response', async () => {
    const socket = new PassThrough();
    https.mockImplementationOnce(() => {
      const request = new EventEmitter();
      queueMicrotask(() => request.emit('upgrade', {}, socket));
      return request;
    });
    await expect(fetchPublicDocument(feed)).rejects.toThrow('invalid_content');
    expect(socket.destroyed).toBe(true);
  });

  it('checks DNS again even on a relative redirect to the same host', async () => {
    dns.mockResolvedValueOnce([ipv4]).mockResolvedValueOnce([{ address: '10.0.0.1', family: 4 }]);
    https.mockImplementationOnce(reply(308, { location: '/next' }).send);
    await expect(fetchPublicDocument(feed)).rejects.toThrow(unsafe);
    expect(https).toHaveBeenCalledTimes(1);
    expect(dns).toHaveBeenCalledTimes(2);
  });

  it('stops after three redirects', async () => {
    for (let i = 0; i < 4; i++) https.mockImplementationOnce(reply(302, { location: '/' }).send);
    await expect(fetchPublicDocument(feed)).rejects.toThrow(unsafe);
    expect(https).toHaveBeenCalledTimes(4);
  });

  it('counts bytes through the final chunk, with and without a declared length', async () => {
    const max = Buffer.alloc(1024 * 1024, 'a');
    const oversized = reply(200, { 'content-length': String(max.length + 1) });
    const extra = reply(200, {}, [max, Buffer.from('끝')]);
    https
      .mockImplementationOnce(reply(200, {}, [max]).send)
      .mockImplementationOnce(oversized.send)
      .mockImplementationOnce(extra.send);
    expect((await fetchPublicDocument(feed)).text.length).toBe(max.length);
    await expect(fetchPublicDocument(feed)).rejects.toThrow('too_large');
    await expect(fetchPublicDocument(feed)).rejects.toThrow('too_large');
    expect(oversized.stream.destroyed).toBe(true);
    expect(extra.stream.destroyed).toBe(true);
  });

  it('rejects encoded, wrongly declared and malformed UTF-8 content', async () => {
    for (const response of [
      reply(200, { 'content-encoding': 'gzip' }),
      reply(200, { 'transfer-encoding': 'gzip, chunked' }),
      reply(200, { 'content-type': 'application/json; charset=iso-8859-1' }),
      reply(200, { 'content-type': 'text/html; charset=' }),
      reply(200, { 'content-type': 'text/html; charset=utf-8; charset=euc-kr' }),
      reply(200, {}, [Buffer.from([0xc3])]),
    ]) {
      https.mockImplementationOnce(response.send);
      await expect(fetchPublicDocument(feed)).rejects.toThrow('invalid_content');
    }
  });

  it('never exposes DNS or network failure details, error responses or incomplete bodies', async () => {
    dns.mockRejectedValueOnce(new Error('private resolver details')).mockResolvedValueOnce([]);
    const incomplete = reply();
    incomplete.stream.complete = false;
    https
      .mockImplementationOnce(() => {
        const req = new EventEmitter();
        queueMicrotask(() => req.emit('error', new Error('private request details')));
        return req;
      })
      .mockImplementationOnce(reply(503).send)
      .mockImplementationOnce(incomplete.send);
    for (let i = 0; i < 5; i++) {
      const failure = await fetchPublicDocument(feed).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CollectionError);
      expect(failure).toMatchObject({ message: 'unavailable', code: 'unavailable' });
      expect(failure).not.toHaveProperty('cause');
    }
  });

  it('times out pending DNS and ignores a late answer', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<LookupAddress[]>();
    dns.mockReturnValueOnce(pending.promise);
    const result = expect(fetchPublicDocument(feed)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
    pending.resolve([ipv4]);
    await vi.advanceTimersByTimeAsync(0);
    expect(https).not.toHaveBeenCalled();
  });

  it('shares one deadline across DNS, redirects and the response body', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<LookupAddress[]>();
    dns.mockReturnValueOnce(pending.promise);
    const body = Object.assign(new PassThrough(), {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      headersDistinct: { 'content-type': ['application/json'] },
    });
    https
      .mockImplementationOnce(reply(302, { location: '/next' }).send)
      .mockImplementationOnce((_url, options, respond) => {
        options.signal!.addEventListener('abort', () => body.destroy(new Error('aborted')));
        respond(body);
        return new EventEmitter();
      });
    const result = expect(fetchPublicDocument(feed)).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(9_999);
    pending.resolve([ipv4]);
    await vi.advanceTimersByTimeAsync(0);
    expect(https).toHaveBeenCalledTimes(2);
    expect(body.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(body.destroyed).toBe(true);
  });
});
