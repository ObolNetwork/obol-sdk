import { describe, it, expect } from '@jest/globals';
import {
  builderUrlIssues,
  builderUrlProblem,
  MAX_BUILDERS,
} from '../../src/builderUrls.js';
import {
  checkDefinitionBuilders,
  definitionHasBuilders,
} from '../../src/definitionChecks.js';
import { PayloadValidationError } from '../../src/errors.js';

const PUBKEY = '0x' + 'ab'.repeat(48);

describe('builderUrlProblem', () => {
  it.each([
    'https://relay.example',
    'http://relay.example',
    'https://relay.example:18550',
    'http://relay.example:443',
    'https://relay.example:80',
    `https://${PUBKEY}@relay.example`,
    `https://${PUBKEY}@relay.example:18550`,
    'http://127.0.0.1:18550',
    'http://[::1]:18550',
    'http://[2001:db8::1]',
    'https://boost-relay.flashbots.net',
  ])('accepts %s', url => {
    expect(builderUrlProblem(url)).toBeNull();
  });

  it.each([
    ['', 'non-empty'],
    ['relay.example', 'http:// or https://'],
    ['ftp://relay.example', 'http:// or https://'],
    ['https:relay.example', 'http:// or https://'],
    ['HTTPS://relay.example', 'http:// or https://'],
    ['https://', 'must have a host'],
    ['https:///path', 'must NOT have a path'],
    ['https://:443', 'must have a host'],
    ['https://user:pass@relay.example', 'password'],
    [`https://${PUBKEY}:pass@relay.example`, 'password'],
    ['https://alice@relay.example', 'username'],
    ['https://0xabcd@relay.example', 'username'],
    ['https://relay.example/?api_key=secret', 'query'],
    ['https://relay.example?x', 'query'],
    ['https://relay.example#frag', 'fragment'],
    // Canonical form: one builder, one string.
    ['https://relay.example/', 'must NOT end with a slash'],
    ['https://relay.example/relay/v1', 'must NOT have a path'],
    ['https://relay.example/a%2Fb', 'must NOT have a path'],
    ['https://relay.example/%ZZ', 'must NOT have a path'],
    ['https://Relay.example', 'must be lowercase'],
    [
      `https://${PUBKEY.toUpperCase().replace('0X', '0x')}@relay.example`,
      'must be lowercase',
    ],
    ['https://relay.example:443', 'default port 443'],
    ['http://relay.example:80', 'default port 80'],
    ['https://relay.example:0', 'port'],
    ['https://relay.example:0443', 'port'],
    ['http://[0:0:0:0:0:0:0:1]', 'compressed lowercase'],
    ['http://[2001:DB8::1]', 'compressed lowercase'],
    ['https://relay .example', 'ASCII'],
    ['https://relay.example\n', 'ASCII'],
    ['https://réla.example', 'ASCII'],
    ['https://relay.example:99999', 'port'],
    ['https://relay.example:abc', 'port'],
    ['https://[::1', 'IPv6'],
    ['https://[nope]', 'IPv6'],
    ['https://relay_.example!', 'host'],
    [`https://relay.example/${'a'.repeat(2048)}`, '2048 bytes'],
  ])('refuses %j (%s)', (url, reason) => {
    expect(builderUrlProblem(url)).toContain(reason);
  });

  it('does not repeat the URL in the reason', () => {
    expect(
      builderUrlProblem('https://user:hunter2@relay.example'),
    ).not.toContain('hunter2');
  });
});

describe('builderUrlIssues', () => {
  it('accepts an empty list', () => {
    expect(builderUrlIssues([])).toEqual([]);
  });

  it('reports the holes of a sparse array', () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(builderUrlIssues([, 'https://relay.example'])).toEqual([
      { index: 0, reason: 'must be a non-empty string' },
    ]);
  });

  it('refuses duplicates, which the canonical form makes exact', () => {
    expect(
      builderUrlIssues([
        'https://relay.example',
        'https://relay-b.example',
        'https://relay.example',
      ]),
    ).toEqual([{ index: 2, reason: 'is a duplicate' }]);
  });

  it(`refuses more than ${MAX_BUILDERS} builders`, () => {
    const urls = Array.from(
      { length: MAX_BUILDERS + 1 },
      (_, i) => `https://relay-${i}.example`,
    );
    expect(builderUrlIssues(urls.slice(0, MAX_BUILDERS))).toEqual([]);
    expect(builderUrlIssues(urls)[0].reason).toContain('more than 32');
  });
});

describe('checkDefinitionBuilders', () => {
  it('knows which versions have builders', () => {
    expect(definitionHasBuilders('v1.11.0')).toBe(false);
    expect(definitionHasBuilders('v1.12.0')).toBe(true);
  });

  it('defaults to [] on v1.12.0', () => {
    expect(checkDefinitionBuilders(undefined, 'v1.12.0')).toEqual([]);
  });

  it('copies only the url of each builder', () => {
    expect(
      checkDefinitionBuilders(
        [{ url: 'https://relay.example', extra: 1 } as any],
        'v1.12.0',
      ),
    ).toEqual([{ url: 'https://relay.example' }]);
  });

  it('leaves the field out before v1.12.0', () => {
    expect(checkDefinitionBuilders(undefined, 'v1.11.0')).toBeUndefined();
    expect(checkDefinitionBuilders([], 'v1.11.0')).toBeUndefined();
  });

  it('refuses builders before v1.12.0', () => {
    expect(() =>
      checkDefinitionBuilders([{ url: 'https://relay.example' }], 'v1.11.0'),
    ).toThrow(PayloadValidationError);
  });

  it('refuses an invalid URL with its JSON pointer', () => {
    try {
      checkDefinitionBuilders(
        [
          { url: 'https://relay.example' },
          { url: 'https://a:b@relay.example' },
        ],
        'v1.12.0',
      );
      throw new Error('expected a throw');
    } catch (err) {
      expect(err).toBeInstanceOf(PayloadValidationError);
      expect((err as PayloadValidationError).errors?.[0].instancePath).toBe(
        '/builders/1/url',
      );
    }
  });
});
