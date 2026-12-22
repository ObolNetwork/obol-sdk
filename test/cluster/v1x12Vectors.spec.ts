/**
 * v1.12.0 hashing against Charon's own vectors (Charon v2.0.0-rc7):
 * - the golden roots of `TestHashDefinitionV1x12` (cluster/ssz_internal_test.go,
 *   cluster/testdata/TestHashDefinitionV1x12.golden), and
 * - the hashes in cluster/testdata/cluster_{definition,lock}_v1_12_0.json,
 *   copied to test/fixtures/charon/.
 * Charon generates these itself; the SDK reproducing them byte for byte is the
 * independent check of the v1.12 format. The public `compute*Hash` functions
 * decode the file first, so this also covers the definition schema.
 */
import { readFileSync } from 'node:fs';
import {
  computeConfigHash,
  computeDefinitionHash,
  computeLockHash,
} from '../../src/cluster/index.js';
import { lockHash } from '../../src/cluster/hash.js';
import { clusterLockHashSliced } from '../../src/internal/verification/common.js';

const fixture = (name: string): any =>
  JSON.parse(readFileSync(`test/fixtures/charon/${name}`, 'utf8'));

const WITH_BUILDERS =
  '0x1aab0511976cdf8ccdc1096401eb3f47e2572a910ae2b17608bfdc89de919709';
const WITHOUT_BUILDERS =
  '0x19dda8c120dc5dfac60ab3574f834cd89035e49976f7d152003d3efa30830933';
const FULL_ONE_BUILDER =
  '0x46b8fdfd17fa72f3bdb22028acd6f8b8f358e28f4043f56140cc45109b46cf08';

// Charon `baseDef(v1_12)`: 3 operators with an ENR and no signatures.
const baseDef = (): any => ({
  uuid: 'f4c00e58-1a54-4e55-8d76-2b2a6d4c3f9a',
  name: 'test-cluster-3of4',
  version: 'v1.12.0',
  timestamp: '2024-06-15T12:00:00Z',
  num_validators: 2,
  threshold: 3,
  dkg_algorithm: 'default',
  fork_version: '0x00001020',
  operators: [
    {
      address: '0x1111111111111111111111111111111111111111',
      enr: 'enr:-Iu4QNHNMf',
      config_signature: '0x',
      enr_signature: '0x',
    },
    {
      address: '0x2222222222222222222222222222222222222222',
      enr: 'enr:-Iu4QABCDef',
      config_signature: '0x',
      enr_signature: '0x',
    },
    {
      address: '0x3333333333333333333333333333333333333333',
      enr: 'enr:-Iu4QXYZghi',
      config_signature: '0x',
      enr_signature: '0x',
    },
  ],
  creator: {
    address: '0x1111111111111111111111111111111111111111',
    config_signature: '0x',
  },
  validators: [
    {
      fee_recipient_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      withdrawal_address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    },
    {
      fee_recipient_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      withdrawal_address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    },
  ],
  deposit_amounts: null,
  config_hash: '',
});

describe('v1.12.0 hashing matches Charon', () => {
  describe('TestHashDefinitionV1x12 golden roots', () => {
    it('config hash without builders', () => {
      expect(computeConfigHash(baseDef())).toBe(WITHOUT_BUILDERS);
    });

    it('config hash: missing, null and empty builders hash alike', () => {
      expect(computeConfigHash({ ...baseDef(), builders: [] })).toBe(
        WITHOUT_BUILDERS,
      );
      expect(computeConfigHash({ ...baseDef(), builders: null })).toBe(
        WITHOUT_BUILDERS,
      );
    });

    it('config hash with two builders', () => {
      const def = {
        ...baseDef(),
        builders: [
          { url: 'https://builder-a.example' },
          { url: 'https://builder-b.example' },
        ],
      };
      expect(computeConfigHash(def)).toBe(WITH_BUILDERS);
    });

    it('builder order is hashed as written', () => {
      const def = {
        ...baseDef(),
        builders: [
          { url: 'https://builder-b.example' },
          { url: 'https://builder-a.example' },
        ],
      };
      expect(computeConfigHash(def)).not.toBe(WITH_BUILDERS);
    });

    it('full definition hash with one builder', () => {
      const def = {
        ...baseDef(),
        builders: [{ url: 'https://builder-a.example' }],
        config_hash: '0x' + '0f'.repeat(32),
      };
      expect(computeDefinitionHash(def)).toBe(FULL_ONE_BUILDER);
    });

    it.each<[string, unknown[], string]>([
      [
        'a builder URL over 2048 bytes',
        [{ url: `https://r.example/${'a'.repeat(2048)}` }],
        'definition.builders[0].url',
      ],
      [
        'more than 32 builders',
        Array.from({ length: 33 }, (_, i) => ({
          url: `https://r${i}.example`,
        })),
        'definition.builders',
      ],
    ])('refuses %s (ssz_limit_exceeded)', (_name, builders, path) => {
      let error: any;
      try {
        computeConfigHash({ ...baseDef(), builders });
      } catch (e) {
        error = e;
      }
      expect(error?.code).toBe('PAYLOAD_INVALID');
      expect(error.details.issues).toEqual([
        expect.objectContaining({ path, issue: 'ssz_limit_exceeded' }),
      ]);
    });

    it('v1.13.0 is not supported (exact allowlist, not >= v1.12.0)', () => {
      let error: any;
      try {
        computeConfigHash({ ...baseDef(), version: 'v1.13.0' });
      } catch (e) {
        error = e;
      }
      expect(error?.code).toBe('DEFINITION_INVALID');
      expect(error.details.issues).toEqual([
        expect.objectContaining({ code: 'version_unsupported' }),
      ]);
    });

    it('a v1.11.0 definition ignores builders, as Charon does', () => {
      const v11 = { ...baseDef(), version: 'v1.11.0' };
      expect(
        computeConfigHash({
          ...v11,
          builders: [{ url: 'https://builder-a.example' }],
        }),
      ).toBe(computeConfigHash(v11));
    });
  });

  describe('cluster/testdata v1.12.0 files', () => {
    const def = fixture('cluster_definition_v1_12_0.json');
    const lock = fixture('cluster_lock_v1_12_0.json');

    it('definition config_hash and definition_hash', () => {
      expect(computeConfigHash(def)).toBe(def.config_hash);
      expect(computeDefinitionHash(def)).toBe(def.definition_hash);
    });

    it('lock definition hashes', () => {
      const lockDef = lock.cluster_definition;
      expect(computeConfigHash(lockDef)).toBe(lockDef.config_hash);
      expect(computeDefinitionHash(lockDef)).toBe(lockDef.definition_hash);
    });

    it('lock_hash, one-shot and sliced', async () => {
      expect(computeLockHash(lock)).toBe(lock.lock_hash);
      const definitionRoot = Uint8Array.from(
        Buffer.from(lock.cluster_definition.definition_hash.slice(2), 'hex'),
      );
      expect(
        await clusterLockHashSliced(lock, definitionRoot, async () => {}),
      ).toBe(lockHash(lock));
    });

    it('a changed builder URL changes the config hash', () => {
      const changed = {
        ...def,
        builders: [{ url: 'https://builder-c.example' }],
      };
      expect(computeConfigHash(changed)).not.toBe(def.config_hash);
    });
  });
});
