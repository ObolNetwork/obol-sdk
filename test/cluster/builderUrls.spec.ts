/**
 * v1.12.0 builders: the URL checks (`builderUrlProblem`, `builderUrlIssues`),
 * `prepareDefinition` by version, and `cluster.create` with a prepared
 * definition built elsewhere.
 */
import {
  builderUrlIssues,
  builderUrlProblem,
  computeConfigHash,
  createClusterModule,
  DEFAULT_DEFINITION_VERSION,
  MAX_BUILDERS,
  MAX_BUILDER_URL_BYTES,
  prepareDefinition,
  SUPPORTED_DEFINITION_VERSIONS,
} from '../../src/cluster/index.js';
import { cluster as rootCluster } from '../../src/index.js';
import type { ObolError } from '../../src/errors.js';
import { fakeApi, fakeChain } from '../helpers/fakeChain.js';
import { prepareInput } from './fixtures.js';
import { KEYS, localWallet, withWallet } from './wallet.js';

const PUBKEY = '0x' + 'ab'.repeat(48);

const caught = (fn: () => unknown): ObolError => {
  try {
    fn();
  } catch (e) {
    return e as ObolError;
  }
  throw new Error('expected a throw');
};

const rejection = async (promise: Promise<unknown>): Promise<ObolError> =>
  await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as ObolError,
  );

describe('builderUrlProblem', () => {
  it.each([
    'https://relay.example',
    'http://relay.example',
    'https://relay.example:18550',
    'http://relay.example:443',
    'https://relay.example:80',
    `https://${PUBKEY}@relay.example`,
    `https://${PUBKEY}@relay.example:18550`,
    'http://[2001:db8::1]',
    'http://127.0.0.1:18550',
    'http://[::1]:18550',
    'https://boost-relay.flashbots.net',
  ])('accepts %s', url => {
    expect(builderUrlProblem(url)).toBeNull();
  });

  it.each([
    [undefined, 'non-empty'],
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
    [
      `https://relay.example/${'a'.repeat(MAX_BUILDER_URL_BYTES)}`,
      '2048 bytes',
    ],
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

  it('is exported on the root cluster namespace', () => {
    expect(rootCluster.builderUrlIssues).toBe(builderUrlIssues);
    expect(rootCluster.builderUrlProblem).toBe(builderUrlProblem);
  });
});

describe('cluster.prepareDefinition builders by version', () => {
  it('supports and creates v1.12.0, but still defaults to v1.11.0', () => {
    expect(SUPPORTED_DEFINITION_VERSIONS).toContain('v1.12.0');
    expect(DEFAULT_DEFINITION_VERSION).toBe('v1.11.0');
    expect(prepareDefinition(prepareInput()).definition.version).toBe(
      'v1.11.0',
    );
  });

  it('v1.12.0 writes builders [] and the 200M gas limit by default', () => {
    const { definition, configHash } = prepareDefinition(
      prepareInput({ version: 'v1.12.0' }),
    );
    expect(definition.version).toBe('v1.12.0');
    expect(definition.builders).toEqual([]);
    expect(definition.target_gas_limit).toBe(200_000_000);
    expect(configHash).toBe(computeConfigHash(definition));
  });

  it('v1.12.0 hashes the given builders and keeps an explicit gas limit', () => {
    const builders = [
      { url: 'https://relay-b.example' },
      { url: `https://${PUBKEY}@relay-a.example:18550` },
    ];
    const { definition, configHash } = prepareDefinition(
      prepareInput({
        version: 'v1.12.0',
        builders,
        targetGasLimit: 60_000_000,
      }),
    );
    expect(definition.builders).toEqual(builders);
    expect(definition.target_gas_limit).toBe(60_000_000);
    expect(configHash).toBe(computeConfigHash(definition));
    expect(configHash).not.toBe(
      computeConfigHash({ ...definition, builders: [] }),
    );
  });

  it('before v1.12.0 has no builders field', () => {
    for (const version of ['v1.10.0', 'v1.11.0']) {
      const { definition } = prepareDefinition(
        prepareInput({ version, builders: [] }),
      );
      expect('builders' in definition).toBe(false);
    }
  });

  it('refuses builders before v1.12.0 (builders_unsupported)', () => {
    const error = caught(() =>
      prepareDefinition(
        prepareInput({
          version: 'v1.11.0',
          builders: [{ url: 'https://relay.example' }],
        }),
      ),
    );
    expect(error.code).toBe('PAYLOAD_INVALID');
    expect(error.details.issues).toEqual([
      expect.objectContaining({
        path: 'builders',
        issue: 'builders_unsupported',
      }),
    ]);
  });

  it('refuses every bad builder URL with its path (builder_url_invalid)', () => {
    const error = caught(() =>
      prepareDefinition(
        prepareInput({
          version: 'v1.12.0',
          builders: [
            { url: 'https://relay.example' },
            { url: 'https://a:b@relay.example' },
            { url: 'https://relay.example/?api_key=1' },
            { url: 'https://relay.example' },
          ],
        }),
      ),
    );
    expect(error.code).toBe('PAYLOAD_INVALID');
    expect(error.details.issues).toEqual([
      {
        path: 'builders[1].url',
        message: 'must NOT have a password',
        issue: 'builder_url_invalid',
      },
      {
        path: 'builders[2].url',
        message: 'must NOT have a query string',
        issue: 'builder_url_invalid',
      },
      {
        path: 'builders[3].url',
        message: 'is a duplicate',
        issue: 'builder_url_invalid',
      },
    ]);
    expect(error.message).not.toContain('a:b@');
  });

  it.each<[string, unknown, string]>([
    [
      'an unknown builder field',
      [{ url: 'https://r.example', boost: 1 }],
      'builders[0].boost',
    ],
    ['a builder without url', [{}], 'builders[0].url'],
    [
      'more than 32 builders',
      Array.from({ length: 33 }, (_, i) => ({
        url: `https://relay-${i}.example`,
      })),
      'builders',
    ],
  ])('refuses %s in the schema', (_name, builders, path) => {
    const error = caught(() =>
      prepareDefinition(prepareInput({ version: 'v1.12.0', builders })),
    );
    expect(error.code).toBe('PAYLOAD_INVALID');
    expect(
      (error.details.issues as Array<{ path: string }>).map(i => i.path),
    ).toContain(path);
  });
});

describe('cluster.create with builders', () => {
  const setup = () => {
    const api = fakeApi({ 'POST /v1/definition': body => body });
    const ctx = withWallet(fakeChain().context(api), localWallet(KEYS.creator));
    let signed = 0;
    const wallet = ctx.walletClient as any;
    const sign = wallet.signTypedData.bind(wallet);
    wallet.signTypedData = async (args: any) => {
      signed++;
      return await sign(args);
    };
    return { api, cluster: createClusterModule(ctx), signed: () => signed };
  };

  it('posts a v1.12.0 definition with its builders', async () => {
    const { api, cluster } = setup();
    const builders = [{ url: 'https://relay.example' }];
    const { creator: _creator, ...input } = prepareInput({
      version: 'v1.12.0',
      builders,
    });
    const hash = await cluster.create(input as any);
    expect(api.calls[0].body).toMatchObject({ version: 'v1.12.0', builders });
    expect(hash).toBe(computeConfigHash(api.calls[0].body));
  });

  it.each<[string, string, unknown, string, string]>([
    [
      'a credential in a builder URL',
      'v1.12.0',
      [{ url: 'https://user:secret@relay.example' }],
      'definition.builders[0].url',
      'builder_url_invalid',
    ],
    [
      'a builder entry with a key besides url',
      'v1.12.0',
      [{ url: 'https://relay.example', URL: 'https://other.example' }],
      'definition.builders[0]',
      'builder_url_invalid',
    ],
    [
      'builders on v1.11.0',
      'v1.11.0',
      [{ url: 'https://relay.example' }],
      'definition.builders',
      'builders_unsupported',
    ],
  ])(
    'refuses %s in a prepared definition before signing',
    async (_name, version, builders, path, issue) => {
      const { api, cluster, signed } = setup();
      const prepared = prepareDefinition(prepareInput({ version }));
      const definition: any = { ...prepared.definition, builders };
      definition.config_hash = computeConfigHash(definition);
      const error = await rejection(
        cluster.create({ definition, configHash: definition.config_hash }),
      );
      expect(error.code).toBe('PAYLOAD_INVALID');
      expect(error.details.issues).toEqual([
        expect.objectContaining({ path, issue }),
      ]);
      expect(signed()).toBe(0);
      expect(api.calls).toHaveLength(0);
    },
  );
});
