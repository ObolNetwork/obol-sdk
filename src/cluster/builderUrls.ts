/**
 * Builder URL checks for v1.12.0 cluster definitions.
 *
 * Charon (v2.0.0-rc7, `proposerconfig.ValidateBuilderURLs`) refuses, at
 * create and DKG time: more than 32 URLs, a URL that is not http(s) with a
 * host, an exact duplicate, a URL over 2048 bytes, and a host it cannot derive
 * builder auth data from (`eth2util.BuilderAuthData`: non-ASCII or empty).
 *
 * The definition is public and its config hash covers each URL as written, so
 * on top of Charon's rules a URL must be in canonical form:
 *
 *     http(s)://[0x<relay BLS public key>@]<host>[:<port>]
 *
 * all lowercase, with no path (not even a trailing slash), query string,
 * fragment or password, and no default port (443 for https, 80 for http).
 * That keeps credentials out of the public definition (a token can't hide in
 * a path) and makes one builder one string, so duplicates are exact matches.
 */
import { SSZ_LIMITS } from '../internal/verification/limits.js';

/** At most this many builders in a definition (Charon `sszMaxBuilders`). */
export const MAX_BUILDERS = SSZ_LIMITS.builders;

/** At most this many bytes per builder URL (Charon `MaxBuilderURLSize`). */
export const MAX_BUILDER_URL_BYTES = SSZ_LIMITS.builder_url;

const encoder = new TextEncoder();

// scheme, authority (up to the first /, ? or #), rest.
const URL_PARTS = /^(https?):\/\/([^/?#]*)(.*)$/;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const RELAY_PUBKEY = /^0x[0-9a-fA-F]{96}$/;
const HOSTNAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const PORT = /^[1-9][0-9]{0,4}$/;
const DEFAULT_PORT: Record<string, string> = { http: '80', https: '443' };

/**
 * Why `url` cannot be a cluster definition builder URL, or `null` if it can:
 * the canonical form `http(s)://[0x<relay BLS public key>@]<host>[:<port>]`,
 * printable ASCII, all lowercase, at most `MAX_BUILDER_URL_BYTES` bytes, with
 * no path (not even a trailing slash), query string, fragment, password or
 * default port.
 * The reason does not repeat the URL, which may hold a credential.
 *
 * Tag: `pure`.
 */
export const builderUrlProblem = (url: unknown): string | null => {
  if (typeof url !== 'string' || url === '') {
    return 'must be a non-empty string';
  }
  if (encoder.encode(url).length > MAX_BUILDER_URL_BYTES) {
    return `must NOT be longer than ${MAX_BUILDER_URL_BYTES} bytes`;
  }
  if (!PRINTABLE_ASCII.test(url)) {
    return 'must be printable ASCII without spaces (encode an internationalised host as punycode)';
  }
  const parts = URL_PARTS.exec(url);
  if (parts === null) {
    return 'must start with http:// or https://';
  }
  const [, scheme, authority, rest] = parts;
  if (rest.includes('?')) {
    return 'must NOT have a query string';
  }
  if (rest.includes('#')) {
    return 'must NOT have a fragment';
  }
  if (rest === '/') {
    return 'must NOT end with a slash';
  }
  if (rest !== '') {
    return 'must NOT have a path';
  }

  let hostPort = authority;
  const at = authority.lastIndexOf('@');
  if (at >= 0) {
    const userinfo = authority.slice(0, at);
    hostPort = authority.slice(at + 1);
    if (userinfo.includes(':')) {
      return 'must NOT have a password';
    }
    if (!RELAY_PUBKEY.test(userinfo)) {
      return "must NOT have a username other than the relay's 0x-prefixed BLS public key";
    }
    if (userinfo !== userinfo.toLowerCase()) {
      return 'must be lowercase';
    }
  }

  let host: string;
  let port: string | undefined;
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close < 0) return 'has an unterminated IPv6 literal';
    host = hostPort.slice(0, close + 1);
    const after = hostPort.slice(close + 1);
    if (after !== '') {
      if (!after.startsWith(':')) return 'has an invalid host';
      port = after.slice(1);
    }
    if (host.includes('%')) return 'must NOT have an IPv6 zone';
    let parsed: string;
    try {
      // The URL parser checks the literal and writes it in its compressed,
      // lowercase form, as Charon's BuilderAuthData does.
      parsed = new URL(`http://${host}/`).hostname;
    } catch {
      return 'has an invalid IPv6 literal';
    }
    if (parsed !== host) {
      return 'must write its IPv6 address in compressed lowercase form';
    }
  } else {
    const colon = hostPort.indexOf(':');
    host = colon >= 0 ? hostPort.slice(0, colon) : hostPort;
    port = colon >= 0 ? hostPort.slice(colon + 1) : undefined;
    if (host === '') return 'must have a host';
    if (!HOSTNAME.test(host)) return 'has an invalid host';
    if (host !== host.toLowerCase()) return 'must be lowercase';
  }
  if (port !== undefined) {
    if (!PORT.test(port) || Number(port) > 65535) {
      return 'has an invalid port';
    }
    if (port === DEFAULT_PORT[scheme]) {
      return `must NOT give the default port ${port}`;
    }
  }
  return null;
};

/** A builder list entry that cannot go into a definition. */
export interface BuilderUrlIssue {
  /** Index in the builders list. */
  index: number;
  /** What is wrong with it; never repeats the URL. */
  reason: string;
}

/**
 * Every problem with a definition's builder URLs: the list length (at most
 * `MAX_BUILDERS`), each URL (`builderUrlProblem`) and exact
 * duplicates. Empty when the list can go into a v1.12.0 definition. Order is
 * free: Charon sorts the URLs when it builds the proposer config, but hashes
 * them as listed.
 *
 * Tag: `pure`.
 */
export const builderUrlIssues = (
  urls: readonly unknown[],
): BuilderUrlIssue[] => {
  const issues: BuilderUrlIssue[] = [];
  if (urls.length > MAX_BUILDERS) {
    issues.push({
      index: MAX_BUILDERS,
      reason: `must NOT have more than ${MAX_BUILDERS} builders, has ${urls.length}`,
    });
  }
  const seen = new Set<string>();
  // By index, not forEach: a sparse array's holes are entries too (JSON
  // writes them as null).
  for (let index = 0; index < urls.length; index++) {
    const url = urls[index];
    const reason = builderUrlProblem(url);
    if (reason !== null) {
      issues.push({ index, reason });
      continue;
    }
    if (seen.has(url as string)) {
      issues.push({ index, reason: 'is a duplicate' });
    }
    seen.add(url as string);
  }
  return issues;
};
