// @ts-nocheck
import { jest } from '@jest/globals';
import { ethers, JsonRpcProvider, ZeroAddress } from 'ethers';
import { Client, validateClusterLock, type SignerType } from '../../src/index';
import {
  clusterConfigV1X10,
  clusterLockV1X10,
  clusterLockV1X11,
  clusterLockWithCompoundingWithdrawals,
  clusterLockWithSafe,
  nullDepositAmountsClusterLockV1X8,
  clusterLockSoloV1X10,
  charonCreateClusterLockV1X10,
  charonCreateDkgLockV1X10,
} from '../fixtures.js';
import { SDK_VERSION, CONFIG_VERSION } from '../../src/constants.js';
import { Base } from '../../src/base.js';
import {
  hasUniqueDistributedKeys,
  isSupportedClusterVersion,
} from '../../src/verification/common.js';
import { clusterConfigOrDefinitionHash } from '../../src/verification/common.js';
import {
  blsRecoverDistributedPubkeyFromShares,
  blsVerifyExtraShares,
} from '../../src/blsUtils.js';
import { fromHexString } from '@chainsafe/ssz';

jest.setTimeout(20000);

const mnemonic = ethers.Wallet.createRandom().mnemonic?.phrase ?? '';
const privateKey = ethers.Wallet.fromPhrase(mnemonic).privateKey;
const provider = new JsonRpcProvider(
  process.env.RPC_HOODI || 'https://ethereum-hoodi-rpc.publicnode.com',
  560048,
  { staticNetwork: true },
);
const wallet = new ethers.Wallet(privateKey, provider);
const mockSigner = wallet.connect(provider) as unknown as SignerType;

// /* eslint no-new: 0 */
describe('Cluster Client', () => {
  const mockConfigHash =
    '0x1f6c94e6c070393a68c1aa6073a21cb1fd57f0e14d2a475a2958990ab728c2fd';

  const clientInstance = new Client(
    { baseUrl: 'https://obol-api-nonprod-dev.dev.obol.tech', chainId: 560048 },
    mockSigner,
  );

  test('createTermsAndConditions should return "successful authorization"', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(
        Promise.resolve({ message: 'successful authorization' }),
      );

    const isAuthorized =
      await clientInstance.acceptObolLatestTermsAndConditions();
    expect(isAuthorized).toEqual('successful authorization');
  });

  test('createClusterDefinition should return config_hash', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));

    const configHash =
      await clientInstance.createClusterDefinition(clusterConfigV1X10);
    expect(configHash).toEqual(mockConfigHash);
  });

  test('createClusterDefinition stamps the requested version (default CONFIG_VERSION)', async () => {
    const requestMock = jest
      .fn()
      .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));
    clientInstance['request'] = requestMock as never;

    const postBodies = () =>
      requestMock.mock.calls
        .filter(([, init]) => init?.method === 'POST')
        .map(([, init]) => JSON.parse((init as { body: string }).body));

    // Explicit older version (e.g. while charon prod is pre-v1.11).
    await clientInstance.createClusterDefinition(clusterConfigV1X10, 'v1.10.0');
    expect(postBodies()[0].version).toEqual('v1.10.0');

    // Omitting the arg defaults to the SDK's CONFIG_VERSION.
    await clientInstance.createClusterDefinition(clusterConfigV1X10);
    expect(postBodies()[1].version).toEqual(CONFIG_VERSION);
  });

  describe('createClusterDefinition builders and gas limit by version', () => {
    const postBody = async (
      payload: typeof clusterConfigV1X10,
      version: string,
    ): Promise<Record<string, any>> => {
      const requestMock = jest
        .fn()
        .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));
      clientInstance['request'] = requestMock as never;
      await clientInstance.createClusterDefinition(payload, version);
      const [, init] = requestMock.mock.calls[0] as [string, { body: string }];
      return JSON.parse(init.body);
    };

    test('v1.12.0 sends builders [] and a 200M gas limit by default', async () => {
      const { target_gas_limit: _gas, ...payload } = clusterConfigV1X10 as any;
      const body = await postBody(payload, 'v1.12.0');
      expect(body.builders).toEqual([]);
      expect(body.target_gas_limit).toEqual(200_000_000);
      expect(body.config_hash).toEqual(
        clusterConfigOrDefinitionHash(body as any, true),
      );
    });

    test('v1.12.0 hashes the given builders and keeps an explicit gas limit', async () => {
      const builders = [
        { url: 'https://relay-b.example' },
        { url: 'https://relay-a.example' },
      ];
      const body = await postBody(
        { ...clusterConfigV1X10, builders, target_gas_limit: 60_000_000 },
        'v1.12.0',
      );
      expect(body.builders).toEqual(builders);
      expect(body.target_gas_limit).toEqual(60_000_000);
      const withoutBuilders = { ...body, builders: [] };
      expect(body.config_hash).toEqual(
        clusterConfigOrDefinitionHash(body as any, true),
      );
      expect(body.config_hash).not.toEqual(
        clusterConfigOrDefinitionHash(withoutBuilders as any, true),
      );
    });

    test('v1.11.0 has no builders field and a 36M gas limit by default', async () => {
      const { target_gas_limit: _gas, ...payload } = clusterConfigV1X10 as any;
      const body = await postBody(payload, 'v1.11.0');
      expect('builders' in body).toBe(false);
      expect(body.target_gas_limit).toEqual(36_000_000);
    });

    test('v1.11.0 refuses builders before signing', async () => {
      const requestMock = jest.fn();
      clientInstance['request'] = requestMock as never;
      await expect(
        clientInstance.createClusterDefinition(
          { ...clusterConfigV1X10, builders: [{ url: 'https://r.example' }] },
          'v1.11.0',
        ),
      ).rejects.toThrow('has no builders');
      expect(requestMock).not.toHaveBeenCalled();
    });

    test('v1.12.0 refuses a builder URL with a credential before signing', async () => {
      const requestMock = jest.fn();
      clientInstance['request'] = requestMock as never;
      await expect(
        clientInstance.createClusterDefinition(
          {
            ...clusterConfigV1X10,
            builders: [{ url: 'https://relay.example/?api_key=1' }],
          },
          'v1.12.0',
        ),
      ).rejects.toThrow('/builders/0/url must NOT have a query string');
      expect(requestMock).not.toHaveBeenCalled();
    });

    test('refuses an unknown builder field', async () => {
      await expect(
        clientInstance.createClusterDefinition(
          {
            ...clusterConfigV1X10,
            builders: [{ url: 'https://r.example', boost: 1 } as any],
          },
          'v1.12.0',
        ),
      ).rejects.toThrow('must NOT have additional properties');
    });
  });

  test('createClusterDefinition gives each definition a fresh v4 uuid', async () => {
    const requestMock = jest
      .fn()
      .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));
    clientInstance['request'] = requestMock as never;

    await clientInstance.createClusterDefinition(clusterConfigV1X10);
    await clientInstance.createClusterDefinition(clusterConfigV1X10);
    const uuids = requestMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse((init as { body: string }).body).uuid);

    for (const uuid of uuids) {
      expect(uuid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    expect(uuids[0]).not.toEqual(uuids[1]);
  });

  test('acceptClusterDefinition should return cluster definition', async () => {
    // The signer must be an operator of the (verified) definition.
    const definition = structuredClone(clusterLockV1X10.cluster_definition);
    definition.operators = definition.operators.map((o, i) =>
      i === 0 ? { address: wallet.address } : { address: o.address },
    );
    definition.config_hash = clusterConfigOrDefinitionHash(definition, true);
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve(definition));

    const clusterDefinition = await clientInstance.acceptClusterDefinition(
      {
        enr: clusterLockV1X10.cluster_definition.operators[0].enr,
        version: clusterLockV1X10.cluster_definition.version,
      },
      definition.config_hash,
    );
    expect(clusterDefinition).toEqual(definition);
  });

  test('createClusterDefinition should throw an error on invalid operators', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));
    try {
      await clientInstance.createClusterDefinition({
        ...clusterConfigV1X10,
        operators: [],
      });
    } catch (error: any) {
      expect(error.message).toEqual(
        'Validation failed: /operators must pass "validateUniqueAddresses" keyword validation, /operators must NOT have fewer than 4 items',
      );
    }
  });

  test('createClusterDefinition rejects versions the SDK cannot hash', async () => {
    const requestMock = jest
      .fn()
      .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));
    clientInstance['request'] = requestMock as never;

    // v1.6.0 to v1.8.0 can be hashed but are below the minimum version.
    for (const version of [
      'v1.6.0',
      'v1.7.0',
      'v1.8.0',
      'v1.9.0',
      '1.10.0',
      'v1.13.0',
      'v2.0.0',
      '',
    ]) {
      await expect(
        clientInstance.createClusterDefinition(clusterConfigV1X10, version),
      ).rejects.toThrow('Unsupported cluster definition version');
    }
    expect(requestMock).not.toHaveBeenCalled();
  });

  test('createClusterDefinition rejects unknown payload fields', async () => {
    const requestMock = jest
      .fn()
      .mockReturnValue(Promise.resolve({ config_hash: mockConfigHash }));
    clientInstance['request'] = requestMock as never;

    await expect(
      clientInstance.createClusterDefinition({
        ...clusterConfigV1X10,
        dkg_algorithm: 'other',
      } as any),
    ).rejects.toThrow('must NOT have additional properties');
    expect(requestMock).not.toHaveBeenCalled();
  });

  test('createClusterDefinition rejects a zero withdrawal address', async () => {
    const requestMock = jest.fn();
    clientInstance['request'] = requestMock as never;

    await expect(
      clientInstance.createClusterDefinition({
        ...clusterConfigV1X10,
        validators: [
          {
            ...clusterConfigV1X10.validators[0],
            withdrawal_address: ZeroAddress,
          },
        ],
      }),
    ).rejects.toThrow('/validators/0/withdrawal_address must NOT be valid');
    expect(requestMock).not.toHaveBeenCalled();
  });

  test.each([
    ['getClusterDefinition', 'configHash'],
    ['getClusterLock', 'configHash'],
    ['getClusterLockByHash', 'lockHash'],
  ])(
    '%s rejects malformed hashes before making a request',
    async (method, name) => {
      const requestMock = jest.fn();
      clientInstance['request'] = requestMock as never;

      for (const hash of [
        '../lock/0x00',
        mockConfigHash.slice(2),
        `${mockConfigHash}?x=1`,
        `${mockConfigHash}00`,
      ]) {
        await expect(clientInstance[method](hash)).rejects.toThrow(
          `Invalid ${name}`,
        );
      }
      expect(requestMock).not.toHaveBeenCalled();
    },
  );

  test('acceptClusterDefinition rejects a malformed config hash before signing', async () => {
    const requestMock = jest.fn();
    clientInstance['request'] = requestMock as never;
    const signSpy = jest.spyOn(mockSigner, 'signTypedData');

    await expect(
      clientInstance.acceptClusterDefinition(
        {
          enr: clusterLockV1X10.cluster_definition.operators[0].enr,
          version: clusterLockV1X10.cluster_definition.version,
        },
        '0x1234/../../lock',
      ),
    ).rejects.toThrow('Invalid configHash');
    expect(signSpy).not.toHaveBeenCalled();
    expect(requestMock).not.toHaveBeenCalled();
    signSpy.mockRestore();
  });

  test('getClusterLockByHash requests the lock hash path', async () => {
    const requestMock = jest
      .fn()
      .mockReturnValue(Promise.resolve(clusterLockV1X10));
    clientInstance['request'] = requestMock as never;

    await clientInstance.getClusterLockByHash(clusterLockV1X10.lock_hash);
    expect(requestMock).toHaveBeenCalledWith(
      `/v1/lock/${clusterLockV1X10.lock_hash}`,
      { method: 'GET' },
    );
  });

  test('getClusterdefinition should return cluster definition if config hash exist', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve(clusterLockV1X10.cluster_definition));

    const clusterDefinition = await clientInstance.getClusterDefinition(
      clusterLockV1X10.cluster_definition.config_hash,
    );

    expect(clusterDefinition.deposit_amounts).toBeDefined();

    expect(clusterDefinition.config_hash).toEqual(
      clusterLockV1X10.cluster_definition.config_hash,
    );

    // Test for new fields
    expect(clusterDefinition.compounding).toBeDefined();
    expect(clusterDefinition.target_gas_limit).toBeDefined();
    expect(clusterDefinition.consensus_protocol).toBeDefined();
  });

  test('getClusterLock should return lockFile if exist', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve(clusterLockV1X10));

    const clusterLock = await clientInstance.getClusterLock(
      clusterLockV1X10.cluster_definition.config_hash,
    );
    expect(clusterLock.lock_hash).toEqual(clusterLockV1X10.lock_hash);
  });

  test('request method should set user agent header', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ message: 'user-agent header exist' }),
    } as Response);

    class TestBase extends Base {
      async callProtectedRequest<T>(
        endpoint: string,
        options?: RequestInit,
      ): Promise<T> {
        return await this['request'](endpoint, options);
      }
    }
    const testBaseInstance = new TestBase({
      baseUrl: 'https://api.obol.tech',
    });

    const result: { message: string } =
      await testBaseInstance.callProtectedRequest('/v1/test', {
        method: 'GET',
      });
    expect(result?.message).toEqual('user-agent header exist');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.obol.tech/v1/test',
      expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': `Obol-SDK/${SDK_VERSION}`,
        }),
      }),
    );
    fetchSpy.mockRestore();
  });
});

describe('Cluster Client without a signer', () => {
  const clientInstance = new Client({
    baseUrl: 'https://obol-api-nonprod-dev.dev.obol.tech',
    chainId: 560048,
  });

  beforeAll(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    jest.resetModules();
  });

  test('createClusterDefinition should throw an error without signer', async () => {
    try {
      await clientInstance.createClusterDefinition(clusterConfigV1X10);
    } catch (err: any) {
      expect(err.message).toEqual(
        'Signer is required in createClusterDefinition',
      );
    }
  });

  test('acceptClusterDefinition should throw an error without signer', async () => {
    try {
      await clientInstance.acceptClusterDefinition(
        {
          enr: clusterLockV1X10.cluster_definition.operators[0].enr,
          version: clusterLockV1X10.cluster_definition.version,
        },
        clusterLockV1X10.cluster_definition.config_hash,
      );
    } catch (err: any) {
      expect(err.message).toEqual(
        'Signer is required in acceptClusterDefinition',
      );
    }
  });

  test('getClusterdefinition should return cluster definition if config hash exist', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve(clusterLockV1X10.cluster_definition));

    const clusterDefinition = await clientInstance.getClusterDefinition(
      clusterLockV1X10.cluster_definition.config_hash,
    );
    expect(clusterDefinition.config_hash).toEqual(
      clusterLockV1X10.cluster_definition.config_hash,
    );
  });

  test('getClusterLock should return lockFile if exist', async () => {
    clientInstance['request'] = jest
      .fn()
      .mockReturnValue(Promise.resolve(clusterLockV1X10));

    const clusterLock = await clientInstance.getClusterLock(
      clusterLockV1X10.cluster_definition.config_hash,
    );
    expect(clusterLock.lock_hash).toEqual(clusterLockV1X10.lock_hash);
  });

  /**
   * IMPORTANT: These tests use REAL validation logic, NOT mocked functions!
   *
   * validateClusterLock performs the following REAL cryptographic validations:
   * 1. BLS signature verification (@chainsafe/bls) - verifies deposit data signatures
   * 2. ECDSA signature verification (secp256k1) - verifies operator signatures
   * 3. SSZ hashing (@chainsafe/ssz) - hashes cluster definitions and locks
   * 4. ENR validation (@chainsafe/enr) - validates Ethereum Node Records
   * 5. Safe wallet signature verification (via RPC) - for Safe multisig addresses
   *
   * Therefore, when these tests return true, it's a REAL validation result!
   */
  // The Safe-operator cases below make a real eth_call to read the Safe's owners.
  // Public endpoints do not reliably serve it (publicnode, llamarpc and drpc all
  // return an empty response), and silently falling back to one makes
  // validateClusterLock return false, which looks like a validation bug rather
  // than a missing RPC. Skip those cases instead when RPC_MAINNET is not set.
  const mainnetSafeRpcUrl = process.env.RPC_MAINNET;
  const safeTest = mainnetSafeRpcUrl ? test : test.skip;

  test.each([
    { version: 'v1.10.0 solo', clusterLock: clusterLockSoloV1X10 },
    {
      version: 'null deposit_amounts v1.8.0',
      clusterLock: nullDepositAmountsClusterLockV1X8,
    },
    { version: 'v1.10.0', clusterLock: clusterLockV1X10 },
    {
      version: 'v1.10.0 with compounding withdrawals',
      clusterLock: clusterLockWithCompoundingWithdrawals,
    },
    {
      version: 'v1.10.0 charon create cluster',
      clusterLock: charonCreateClusterLockV1X10,
    },
    {
      version: 'v1.10.0 charon create dkg --operator-enrs',
      clusterLock: charonCreateDkgLockV1X10,
    },
    // Only run the Safe-operator case when a real mainnet RPC is available.
    ...(mainnetSafeRpcUrl
      ? [
          {
            version: 'Cluster with safe address v1.10.0',
            clusterLock: clusterLockWithSafe,
            safeRpcUrl: mainnetSafeRpcUrl,
          },
        ]
      : []),
  ])(
    "$version: 'should return true on verified cluster lock'",
    async ({ clusterLock, safeRpcUrl }) => {
      const isValidLock: boolean = await validateClusterLock(
        clusterLock,
        safeRpcUrl,
      );
      expect(isValidLock).toEqual(true);
    },
  );

  safeTest(
    'should return true on verified cluster lock with Safe wallet and safe rpc url',
    async () => {
      process.env.RPC_HOODI = undefined;

      // Mainnet cluster - fourth operator 0x4d6c432b7E2F326B4DDf524ea9E56649e5A7C298 is the Safe wallet
      const isValidLock: boolean = await validateClusterLock(
        clusterLockWithSafe,
        mainnetSafeRpcUrl,
      );
      expect(isValidLock).toEqual(true);
    },
  );

  test.each([
    ['v1.10.0', true],
    ['v1.11.0', true],
    ['v1.12.0', true],
    ['v1.8.0', false],
    ['v1.9.0', false],
    ['v1.6.0', false],
    ['', false],
    ['not-a-version', false],
    [undefined, false],
  ])('isSupportedClusterVersion(%p) is %p', (version, expected) => {
    expect(isSupportedClusterVersion(version)).toBe(expected);
  });

  test('validateCluster should return false for cluster with null deposit_amounts and incorrect partial_deposits', async () => {
    const partialDeposit =
      nullDepositAmountsClusterLockV1X8.distributed_validators[0]
        .partial_deposit_data[0];
    const isValidLock: boolean = await validateClusterLock({
      ...nullDepositAmountsClusterLockV1X8,
      distributed_validators: [
        {
          ...nullDepositAmountsClusterLockV1X8.distributed_validators[0],
          partial_deposit_data: [partialDeposit, partialDeposit],
        },
      ],
    });
    expect(isValidLock).toEqual(false);
  });

  test('clusterConfigOrDefinitionHash supports v1.11.0 signature lists', () => {
    // Real v1.11 cluster whose creator config_signature is a 2-of-N Safe multisig
    // (130 bytes = two 65-byte chunks), so this exercises the List[Bytes65,32]
    // splitting logic rather than a single-chunk Bytes65 value.
    const def = clusterLockV1X11.cluster_definition;

    const configHash = clusterConfigOrDefinitionHash(def, true);
    const definitionHash = clusterConfigOrDefinitionHash(def, false);

    // Golden values produced by charon + the dev API for this exact cluster.
    expect(configHash).toEqual(def.config_hash);
    expect(definitionHash).toEqual(def.definition_hash);

    // The v1.11 root must differ from the v1.10 hashing of the same-shaped data.
    expect(definitionHash).not.toEqual(
      clusterLockV1X10.cluster_definition.definition_hash,
    );
  });

  // Unit tests of the new lock-binding validators. These target the pure
  // helpers directly rather than driving through validateClusterLock —
  // tampered locks short-circuit at either the lock_hash integrity check or
  // the downstream signature_aggregate / node_signatures checks, so they
  // can't isolate the new branches without the original signing keys.

  describe('hasUniqueDistributedKeys', () => {
    const mkLock = (keys: string[]) =>
      ({
        distributed_validators: keys.map(k => ({ distributed_public_key: k })),
      }) as any;

    test('returns true for unique distributed public keys', () => {
      expect(hasUniqueDistributedKeys(mkLock(['0xaa', '0xbb']))).toBe(true);
    });

    test('returns false for duplicate keys', () => {
      expect(hasUniqueDistributedKeys(mkLock(['0xaa', '0xaa']))).toBe(false);
    });

    test('treats mixed-case hex as the same key', () => {
      expect(hasUniqueDistributedKeys(mkLock(['0xAA', '0xaa']))).toBe(false);
    });

    test('returns true for an empty validator list', () => {
      expect(hasUniqueDistributedKeys(mkLock([]))).toBe(true);
    });
  });

  describe('blsRecoverDistributedPubkeyFromShares', () => {
    const validator0 = clusterLockV1X10.distributed_validators[0];
    const threshold = clusterLockV1X10.cluster_definition.threshold;
    const sharesBytes = validator0!.public_shares.map(s => fromHexString(s));
    const dkBytes = fromHexString(validator0!.distributed_public_key);

    test('reconstructs the distributed public key from the first threshold shares', () => {
      const recovered = blsRecoverDistributedPubkeyFromShares(
        sharesBytes,
        threshold,
      );
      expect(recovered).not.toBeNull();
      expect(Buffer.from(recovered!).equals(Buffer.from(dkBytes))).toBe(true);
    });

    test('returns a different key when shares are reversed', () => {
      // Wrong positional indices for the same shares => different polynomial.
      const reversed = [...sharesBytes].reverse();
      const recovered = blsRecoverDistributedPubkeyFromShares(
        reversed,
        threshold,
      );
      expect(recovered).not.toBeNull();
      expect(Buffer.from(recovered!).equals(Buffer.from(dkBytes))).toBe(false);
    });

    test('returns null when threshold > shares.length', () => {
      expect(
        blsRecoverDistributedPubkeyFromShares(
          sharesBytes,
          sharesBytes.length + 1,
        ),
      ).toBeNull();
    });

    test('returns null when threshold <= 0', () => {
      expect(blsRecoverDistributedPubkeyFromShares(sharesBytes, 0)).toBeNull();
    });
  });

  describe('blsVerifyExtraShares', () => {
    const validator0 = clusterLockV1X10.distributed_validators[0];
    const threshold = clusterLockV1X10.cluster_definition.threshold;
    const sharesBytes = validator0!.public_shares.map(s => fromHexString(s));
    const dkBytes = fromHexString(validator0!.distributed_public_key);

    test('returns true when every extra share lies on the polynomial', () => {
      expect(blsVerifyExtraShares(sharesBytes, threshold, dkBytes)).toBe(true);
    });

    test('returns false when an extra share is not on the polynomial', () => {
      // Replace share at index `threshold` (first extra) with the DV key:
      // a valid G1 point that does not lie on the share polynomial.
      const tampered = [...sharesBytes.slice(0, threshold), dkBytes];
      // Pad back up to the original length so the loop iterates the extra.
      while (tampered.length < sharesBytes.length) tampered.push(dkBytes);
      expect(blsVerifyExtraShares(tampered, threshold, dkBytes)).toBe(false);
    });

    test('returns true vacuously when there are no extras (threshold == n)', () => {
      expect(
        blsVerifyExtraShares(sharesBytes, sharesBytes.length, dkBytes),
      ).toBe(true);
    });

    test('returns false when shares.length < threshold (precondition guard)', () => {
      expect(
        blsVerifyExtraShares(sharesBytes, sharesBytes.length + 1, dkBytes),
      ).toBe(false);
    });

    test('returns false when threshold <= 0 (precondition guard)', () => {
      expect(blsVerifyExtraShares(sharesBytes, 0, dkBytes)).toBe(false);
    });
  });
});

/**
 * Note: Tests for createObolRewardsSplit and createObolTotalSplit are in the e2e test suite
 * See: test/sdk-package/cluster.spec.ts
 *
 * These methods require real blockchain interactions (contract deployments) which cannot be
 * effectively mocked in unit tests with Jest 29 + ESM. The e2e tests cover:
 *
 * createObolRewardsSplit:
 * - Deploy OWR and splitter with various configurations
 * - Tests: signer validation, chainId validation, recipient validation, ObolRAFSplit validation,
 *   contract deployment, address prediction, and tranches retrieval
 *
 * createObolTotalSplit:
 * - Deploy splitter contracts with various configurations
 * - Tests: same recipients return same addresses, different configs return different addresses,
 *   distributorFee and controllerAddress parameters
 */
