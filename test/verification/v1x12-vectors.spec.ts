// v1.12.0 hashing against charon's own vectors (charon v2.0.0-rc7):
// - the golden roots of `TestHashDefinitionV1x12` (cluster/ssz_internal_test.go,
//   cluster/testdata/TestHashDefinitionV1x12.golden), and
// - the hashes in cluster/testdata/cluster_{definition,lock}_v1_12_0.json,
//   copied to test/fixtures/charon/.
// charon generates these itself; the SDK reproducing them byte for byte is the
// first independent check of the v1.12 format.
import { readFileSync } from 'fs';
import {
  clusterConfigOrDefinitionHash,
  clusterLockHash,
} from '../../src/verification/common.js';
import type { ClusterDefinition, ClusterLock } from '../../src/types.js';

const fixture = <T>(name: string): T =>
  JSON.parse(
    readFileSync(`${process.cwd()}/test/fixtures/charon/${name}`, 'utf8'),
  ) as T;

// charon `baseDef(v1_12)`: 3 operators with an ENR and no signatures.
const baseDef = (): ClusterDefinition =>
  ({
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
  }) as unknown as ClusterDefinition;

describe('v1.12.0 hashing matches charon', () => {
  describe('TestHashDefinitionV1x12 golden roots', () => {
    it('config hash without builders', () => {
      expect(clusterConfigOrDefinitionHash(baseDef(), true)).toEqual(
        '0x19dda8c120dc5dfac60ab3574f834cd89035e49976f7d152003d3efa30830933',
      );
    });

    it('config hash: missing builders hashes like an empty list', () => {
      const def = { ...baseDef(), builders: [] };
      expect(clusterConfigOrDefinitionHash(def, true)).toEqual(
        clusterConfigOrDefinitionHash(baseDef(), true),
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
      expect(clusterConfigOrDefinitionHash(def, true)).toEqual(
        '0x1aab0511976cdf8ccdc1096401eb3f47e2572a910ae2b17608bfdc89de919709',
      );
    });

    it('builder order is hashed as written', () => {
      const def = {
        ...baseDef(),
        builders: [
          { url: 'https://builder-b.example' },
          { url: 'https://builder-a.example' },
        ],
      };
      expect(clusterConfigOrDefinitionHash(def, true)).not.toEqual(
        '0x1aab0511976cdf8ccdc1096401eb3f47e2572a910ae2b17608bfdc89de919709',
      );
    });

    it('full definition hash with one builder', () => {
      const def = {
        ...baseDef(),
        builders: [{ url: 'https://builder-a.example' }],
        config_hash: '0x' + '0f'.repeat(32),
      };
      expect(clusterConfigOrDefinitionHash(def, false)).toEqual(
        '0x46b8fdfd17fa72f3bdb22028acd6f8b8f358e28f4043f56140cc45109b46cf08',
      );
    });
  });

  describe('cluster/testdata v1.12.0 files', () => {
    const def = fixture<ClusterDefinition>('cluster_definition_v1_12_0.json');
    const lock = fixture<ClusterLock>('cluster_lock_v1_12_0.json');

    it('definition config_hash', () => {
      expect(clusterConfigOrDefinitionHash(def, true)).toEqual(def.config_hash);
    });

    it('definition definition_hash', () => {
      expect(clusterConfigOrDefinitionHash(def, false)).toEqual(
        def.definition_hash,
      );
    });

    it('lock definition hashes', () => {
      const lockDef = lock.cluster_definition;
      expect(clusterConfigOrDefinitionHash(lockDef, true)).toEqual(
        lockDef.config_hash,
      );
      expect(clusterConfigOrDefinitionHash(lockDef, false)).toEqual(
        lockDef.definition_hash,
      );
    });

    it('lock_hash', () => {
      expect(clusterLockHash(lock)).toEqual(lock.lock_hash);
    });

    it('a changed builder URL changes the config hash', () => {
      const changed = {
        ...def,
        builders: [{ url: 'https://builder-c.example' }],
      };
      expect(clusterConfigOrDefinitionHash(changed, true)).not.toEqual(
        def.config_hash,
      );
    });
  });
});
