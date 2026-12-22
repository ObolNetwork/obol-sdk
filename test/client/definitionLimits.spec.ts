// @ts-nocheck
import { jest, describe, test, expect, afterEach } from '@jest/globals';
import {
  Client,
  PayloadValidationError,
  validateClusterLock,
} from '../../src/index';
import {
  clusterConfigOrDefinitionHash,
  clusterLockHash,
} from '../../src/verification/common.js';
import { SSZ_LIMITS, SszLimitError } from '../../src/verification/sszLimits.js';
import { clusterConfigV1X10, clusterLockV1X10 } from '../fixtures.js';

const baseUrl = 'https://obol-api-nonprod-dev.dev.obol.tech';
const CONFIG_HASH =
  '0x1f6c94e6c070393a68c1aa6073a21cb1fd57f0e14d2a475a2958990ab728c2fd';
const ETH = '32000000000';
const ONE_ETH = '1000000000';

const mockSigner = (address: string) => ({
  getAddress: jest.fn().mockResolvedValue(address),
  signTypedData: jest.fn().mockResolvedValue('0xsigned'),
  sendTransaction: jest.fn(),
  provider: {
    getNetwork: jest.fn().mockResolvedValue({ chainId: 560048n }),
  },
});

const setup = () => {
  const signer = mockSigner(clusterConfigV1X10.operators[0].address);
  const client = new Client({ baseUrl, chainId: 560048 }, signer);
  const request = jest.fn().mockResolvedValue({ config_hash: CONFIG_HASH });
  client['request'] = request;
  return { client, signer, request };
};

/** A fresh copy of the fixture payload with `overrides` applied. */
const payload = (overrides: Record<string, unknown> = {}) => ({
  ...structuredClone(clusterConfigV1X10),
  ...overrides,
});

const operators = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    address: '0x' + (i + 1).toString(16).padStart(40, '0'),
  }));

const validators = (n: number) =>
  Array.from({ length: n }, () => ({
    ...clusterConfigV1X10.validators[0],
  }));

/** `createClusterDefinition` is refused before anything is signed or sent. */
const expectRefused = async (
  input: Record<string, unknown>,
  message: string | RegExp,
) => {
  const { client, signer, request } = setup();
  const call = client.createClusterDefinition(input);
  await expect(call).rejects.toThrow(PayloadValidationError);
  await expect(call).rejects.toThrow(message);
  expect(signer.signTypedData).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
};

const expectAccepted = async (input: Record<string, unknown>) => {
  const { client, signer, request } = setup();
  await expect(client.createClusterDefinition(input)).resolves.toBe(
    CONFIG_HASH,
  );
  expect(signer.signTypedData).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  return JSON.parse(request.mock.calls[0][1].body);
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('createClusterDefinition deposit_amounts', () => {
  test('accepts amounts totalling 32 ETH (1 + 31 x 1 ETH)', async () => {
    const amounts = Array(32).fill(ONE_ETH);
    const body = await expectAccepted(
      payload({ deposit_amounts: amounts, compounding: false }),
    );
    expect(body.deposit_amounts).toEqual(amounts);
  });

  test('accepts a single 32 ETH amount', async () => {
    await expectAccepted(
      payload({ deposit_amounts: [ETH], compounding: false }),
    );
  });

  test('refuses amounts totalling less than 32 ETH', async () => {
    await expectRefused(
      payload({ deposit_amounts: [ONE_ETH], compounding: false }),
      'Validation failed: /deposit_amounts must total at least 32 ETH (32000000000 gwei), totals 1000000000 gwei',
    );
    await expectRefused(
      payload({ deposit_amounts: [ONE_ETH, '8000000000'], compounding: true }),
      /must total at least 32 ETH/,
    );
    await expectRefused(
      payload({ deposit_amounts: Array(31).fill(ONE_ETH), compounding: false }),
      /must total at least 32 ETH/,
    );
  });

  test('refuses an empty list', async () => {
    await expectRefused(
      payload({ deposit_amounts: [], compounding: false }),
      'Validation failed: /deposit_amounts must NOT be empty',
    );
  });

  test('omitted or null keeps the default', async () => {
    const omitted = payload({ compounding: false });
    delete omitted.deposit_amounts;
    await expectAccepted(omitted);
    await expectAccepted(payload({ deposit_amounts: null }));
  });

  test('reports an AJV-shaped error', async () => {
    const { client } = setup();
    const err = await client
      .createClusterDefinition(payload({ deposit_amounts: [] }))
      .catch(e => e);
    expect(err.code).toBe('PAYLOAD_INVALID');
    expect(err.errors).toEqual([
      expect.objectContaining({
        instancePath: '/deposit_amounts',
        keyword: 'minItems',
      }),
    ]);
  });
});

describe('createClusterDefinition SSZ limits', () => {
  test('accepts a name of exactly 256 bytes', async () => {
    await expectAccepted(payload({ name: 'a'.repeat(256) }));
    // 85 x 3-byte characters + 1 = 256 UTF-8 bytes
    await expectAccepted(payload({ name: '€'.repeat(85) + 'a' }));
  });

  test('refuses a name over 256 bytes', async () => {
    await expectRefused(
      payload({ name: 'a'.repeat(257) }),
      'Validation failed: /name must NOT be longer than 256 bytes (UTF-8), is 257 bytes',
    );
  });

  test('measures the name in UTF-8 bytes, not characters', async () => {
    // 86 characters, 258 bytes
    await expectRefused(
      payload({ name: '€'.repeat(86) }),
      /\/name must NOT be longer than 256 bytes \(UTF-8\), is 258 bytes/,
    );
    // 65 characters, 260 bytes (4-byte emoji are 2 UTF-16 units each)
    await expectRefused(
      payload({ name: '\u{1F600}'.repeat(65) }),
      /is 260 bytes/,
    );
  });

  test('accepts 256 operators and refuses 257', async () => {
    await expectAccepted(payload({ operators: operators(256) }));
    await expectRefused(
      payload({ operators: operators(257) }),
      'Validation failed: /operators must NOT have more than 256 items, has 257',
    );
  });

  test('refuses more than 65536 validators', async () => {
    await expectRefused(
      payload({ validators: validators(65537) }),
      '/validators must NOT have more than 65536 items, has 65537',
    );
  });

  test('refuses more than 256 deposit amounts', async () => {
    await expectAccepted(
      payload({ deposit_amounts: Array(256).fill(ONE_ETH) }),
    );
    await expectRefused(
      payload({ deposit_amounts: Array(257).fill(ONE_ETH) }),
      '/deposit_amounts must NOT have more than 256 items, has 257',
    );
  });
});

describe('acceptClusterDefinition ENR limit', () => {
  const pendingDefinition = () => {
    const def = structuredClone(clusterLockV1X10.cluster_definition);
    def.operators = def.operators.map(o => ({ address: o.address }));
    return def;
  };

  const accept = async (enr: string) => {
    const def = pendingDefinition();
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => ({ ok: true, json: async () => def }));
    const signer = mockSigner(def.operators[0].address);
    const client = new Client({ baseUrl, chainId: 560048 }, signer);
    const result = client.acceptClusterDefinition({ enr }, def.config_hash);
    return { result, signer, fetchSpy };
  };

  test('accepts an ENR of exactly 1024 bytes', async () => {
    const { result, signer } = await accept('e'.repeat(1024));
    await expect(result).resolves.toBeDefined();
    expect(signer.signTypedData).toHaveBeenCalledTimes(2);
  });

  test('refuses an ENR over 1024 bytes before signing', async () => {
    const { result, signer, fetchSpy } = await accept('e'.repeat(1025));
    await expect(result).rejects.toThrow(PayloadValidationError);
    await expect(result).rejects.toThrow(
      'Validation failed: /enr must NOT be longer than 1024 bytes (UTF-8), is 1025 bytes',
    );
    expect(signer.signTypedData).not.toHaveBeenCalled();
    expect(
      fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT'),
    ).toHaveLength(0);
  });
});

describe('cluster file hashing SSZ limits', () => {
  const definition = () => structuredClone(clusterLockV1X10.cluster_definition);
  const lock = () => structuredClone(clusterLockV1X10);

  const expectLimit = (fn: () => unknown, path: string) => {
    let error: unknown;
    try {
      fn();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SszLimitError);
    expect((error as SszLimitError).path).toBe(path);
  };

  test.each([
    ['uuid', SSZ_LIMITS.uuid],
    ['name', SSZ_LIMITS.name],
    ['version', SSZ_LIMITS.version],
    ['timestamp', SSZ_LIMITS.timestamp],
    ['dkg_algorithm', SSZ_LIMITS.dkg_algorithm],
    ['consensus_protocol', SSZ_LIMITS.consensus_protocol],
  ])('%s: at the limit hashes, one byte over is refused', (field, limit) => {
    const def = definition();
    def[field] = 'a'.repeat(limit);
    if (field !== 'version') {
      expect(clusterConfigOrDefinitionHash(def, true)).toMatch(
        /^0x[0-9a-f]{64}$/,
      );
    }
    def[field] = 'a'.repeat(limit + 1);
    expectLimit(() => clusterConfigOrDefinitionHash(def, true), field);
    expectLimit(() => clusterConfigOrDefinitionHash(def, false), field);
    const l = lock();
    l.cluster_definition[field] = def[field];
    expectLimit(() => clusterLockHash(l), `cluster_definition.${field}`);
  });

  test('a multi-byte name over the byte limit is refused', () => {
    const def = definition();
    def.name = '€'.repeat(85) + 'a';
    expect(() => clusterConfigOrDefinitionHash(def, true)).not.toThrow();
    def.name = '€'.repeat(86);
    expectLimit(() => clusterConfigOrDefinitionHash(def, true), 'name');
  });

  test('an operator ENR over 1024 bytes is refused by the definition and lock hash', () => {
    const def = definition();
    def.operators[1].enr = 'e'.repeat(1024);
    expect(() => clusterConfigOrDefinitionHash(def, false)).not.toThrow();
    def.operators[1].enr = 'e'.repeat(1025);
    // The config hash does not cover ENRs.
    expect(() => clusterConfigOrDefinitionHash(def, true)).not.toThrow();
    expectLimit(
      () => clusterConfigOrDefinitionHash(def, false),
      'operators[1].enr',
    );
    const l = lock();
    l.cluster_definition.operators[1].enr = def.operators[1].enr;
    expectLimit(
      () => clusterLockHash(l),
      'cluster_definition.operators[1].enr',
    );
  });

  test('lists over their limit are refused', () => {
    const def = definition();
    def.operators = Array(257).fill(def.operators[0]);
    expectLimit(() => clusterConfigOrDefinitionHash(def, true), 'operators');

    const def2 = definition();
    def2.validators = Array(65537).fill(def2.validators[0]);
    expectLimit(() => clusterConfigOrDefinitionHash(def2, true), 'validators');

    const def3 = definition();
    def3.deposit_amounts = Array(257).fill(ONE_ETH);
    expectLimit(
      () => clusterConfigOrDefinitionHash(def3, true),
      'deposit_amounts',
    );

    const l = lock();
    l.distributed_validators[0].public_shares = Array(257).fill(
      l.distributed_validators[0].public_shares[0],
    );
    expectLimit(
      () => clusterLockHash(l),
      'distributed_validators[0].public_shares',
    );
  });

  test('the unchanged fixture still hashes to its recorded values', () => {
    const l = lock();
    expect(clusterConfigOrDefinitionHash(l.cluster_definition, true)).toBe(
      l.cluster_definition.config_hash,
    );
    expect(clusterLockHash(l)).toBe(l.lock_hash);
  });

  test('validateClusterLock returns false for a lock over a limit', async () => {
    const l = lock();
    l.cluster_definition.name = 'a'.repeat(257);
    await expect(validateClusterLock(l)).resolves.toBe(false);
  });
});
