/**
 * Charon refuses a cluster file field over its SSZ limit (cluster/ssz.go,
 * putByteList / putK1SigList). `@chainsafe/ssz` would hash it anyway, so the
 * SDK must refuse it too, measuring strings in UTF-8 bytes.
 */
import {
  computeConfigHash,
  computeDefinitionHash,
  computeLockHash,
  prepareDefinition,
  verifyLock,
} from '../../src/cluster/index.js';
import {
  ByteListType,
  ListCompositeType,
} from '../../src/internal/sszLists.js';
import {
  SszLimitError,
  assertDefinitionSszLimits,
} from '../../src/internal/verification/limits.js';
import { ByteVectorType } from '@chainsafe/ssz';
import { clusterLockV1X10, clusterLockV1X11 } from '../fixtures.js';
import { prepareInput } from './fixtures.js';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const definition = (): any => clone(clusterLockV1X11.cluster_definition);

const thrown = (fn: () => unknown): any => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
};

const expectLimit = (fn: () => unknown, path: string): void => {
  const error = thrown(fn);
  expect(error.code).toBe('PAYLOAD_INVALID');
  expect(error.details.issues).toEqual([
    expect.objectContaining({ path, issue: 'ssz_limit_exceeded' }),
  ]);
};

describe('SSZ field limits', () => {
  it.each([
    ['name', 256],
    ['uuid', 64],
    ['timestamp', 32],
    ['dkg_algorithm', 32],
    ['consensus_protocol', 256],
  ])('%s: %i bytes is hashed, one more is refused', (field, limit) => {
    const atLimit = definition();
    atLimit[field] = 'a'.repeat(limit);
    expect(computeConfigHash(atLimit)).toMatch(/^0x[0-9a-f]{64}$/);
    const over = definition();
    over[field] = 'a'.repeat(limit + 1);
    expectLimit(() => computeConfigHash(over), `definition.${field}`);
    expectLimit(() => computeDefinitionHash(over), `definition.${field}`);
  });

  it('version: 16 bytes (a supported version never reaches it)', () => {
    const over = definition();
    over.version = 'v'.repeat(17);
    expect(() => assertDefinitionSszLimits(over, true)).toThrow(
      expect.objectContaining({ path: 'version', limit: 16, length: 17 }),
    );
  });

  it('measures strings in UTF-8 bytes, not characters', () => {
    const ok = definition();
    ok.name = '€'.repeat(85); // 255 bytes
    expect(computeConfigHash(ok)).toMatch(/^0x/);
    const over = definition();
    over.name = '€'.repeat(86); // 86 characters, 258 bytes
    expectLimit(() => computeConfigHash(over), 'definition.name');
    const emoji = definition();
    emoji.uuid = '\u{1F600}'.repeat(17); // 34 UTF-16 units, 68 bytes
    expectLimit(() => computeConfigHash(emoji), 'definition.uuid');
  });

  it('refuses more than 256 operators', () => {
    const over = definition();
    over.operators = Array.from({ length: 257 }, () => over.operators[0]);
    expectLimit(() => computeConfigHash(over), 'definition.operators');
  });

  it('refuses more than 256 deposit amounts', () => {
    const over = definition();
    over.deposit_amounts = Array.from({ length: 257 }, () => '1000000000');
    expectLimit(() => computeConfigHash(over), 'definition.deposit_amounts');
  });

  it('checks an operator ENR (1024 bytes) only where it is hashed', () => {
    const over = definition();
    over.operators[1].enr = 'enr:-' + 'a'.repeat(1020);
    // The config hash does not cover ENRs.
    expect(computeConfigHash(over)).toBe(
      computeConfigHash(clusterLockV1X11.cluster_definition),
    );
    expectLimit(
      () => computeDefinitionHash(over),
      'definition.operators[1].enr',
    );
  });

  it('applies the v1.11.0 limits to v1.12.0 too', () => {
    const v12 = (): any => ({ ...definition(), version: 'v1.12.0' });
    const amounts = v12();
    amounts.deposit_amounts = Array.from({ length: 257 }, () => '1000000000');
    expectLimit(() => computeConfigHash(amounts), 'definition.deposit_amounts');
    const protocol = v12();
    protocol.consensus_protocol = 'a'.repeat(257);
    expectLimit(
      () => computeConfigHash(protocol),
      'definition.consensus_protocol',
    );
    const signatures = v12();
    signatures.operators[0].enr_signature = '0x' + '11'.repeat(65 * 33);
    expectLimit(
      () => computeDefinitionHash(signatures),
      'definition.operators[0].enr_signature',
    );
  });

  it('refuses more than 32 signatures in a v1.11.0 signature list', () => {
    const over = definition();
    over.creator.config_signature = '0x' + '11'.repeat(65 * 33);
    expectLimit(
      () => computeDefinitionHash(over),
      'definition.creator.config_signature',
    );
  });

  it('refuses a lock with more than 256 public shares in a validator', () => {
    const lock: any = clone(clusterLockV1X10);
    const dv = lock.distributed_validators[0];
    dv.public_shares = Array.from({ length: 257 }, () => dv.public_shares[0]);
    expectLimit(
      () => computeLockHash(lock),
      'lock.distributed_validators[0].public_shares',
    );
  });

  it('refuses a lock whose definition has an oversized field', () => {
    const lock: any = clone(clusterLockV1X10);
    lock.cluster_definition.name = 'n'.repeat(257);
    expectLimit(() => computeLockHash(lock), 'lock.cluster_definition.name');
  });

  it('verifyLock reports hash_mismatch / ssz_limit_exceeded', async () => {
    const lock: any = clone(clusterLockV1X10);
    lock.cluster_definition.name = 'n'.repeat(257);
    const result = await verifyLock(lock, { level: 'attested' });
    expect(result.ok).toBe(false);
    // Signatures over the stored config_hash still verify; the hash step refuses the file.
    expect(result).toMatchObject({
      step: 'hash_mismatch',
      issue: 'ssz_limit_exceeded',
    });
  });

  it('prepareDefinition refuses a name over 256 bytes', () => {
    expectLimit(
      () => prepareDefinition(prepareInput({ name: 'é'.repeat(129) })),
      'definition.name',
    );
  });

  it('the list types refuse a value over their limit (backstop)', () => {
    expect(() => new ByteListType(16).hashTreeRoot(new Uint8Array(17))).toThrow(
      SszLimitError,
    );
    expect(new ByteListType(16).hashTreeRoot(new Uint8Array(16))).toHaveLength(
      32,
    );
    const list = new ListCompositeType(new ByteVectorType(32), 2);
    expect(() =>
      list.hashTreeRoot([
        new Uint8Array(32),
        new Uint8Array(32),
        new Uint8Array(32),
      ]),
    ).toThrow(SszLimitError);
  });
});
