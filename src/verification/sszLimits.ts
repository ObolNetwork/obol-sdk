/**
 * SSZ size limits of the cluster file fields, as Charon applies them
 * (`cluster/ssz.go`: `sszMaxName`, `sszMaxUUID`, ...; `putByteList` and
 * `putK1SigList` in `cluster/helpers.go`). The same limits apply to every
 * definition version; a field only counts if that version hashes it.
 *
 * `@chainsafe/ssz` hashes a byte list or list longer than its limit without
 * complaint, so the SDK would compute a hash for a cluster file Charon
 * refuses. The hashing functions refuse such a value instead.
 */
import * as semver from 'semver';
import type {
  ClusterDefinition,
  ClusterLock,
  DistributedValidator,
} from '../types.js';

/** Charon's limits: bytes for byte lists (UTF-8 for strings), items for lists. */
export const SSZ_LIMITS = {
  uuid: 64,
  name: 256,
  version: 16,
  timestamp: 32,
  dkg_algorithm: 32,
  /** Charon uses `sszMaxName` for it. */
  consensus_protocol: 256,
  enr: 1024,
  operators: 256,
  validators: 65536,
  deposit_amounts: 256,
  /** v1.11.0 signature lists (65-byte signatures). */
  k1_signatures: 32,
  distributed_validators: 65536,
  /** `sszMaxOperators` in Charon. */
  public_shares: 256,
  /** `sszMaxDepositAmounts` in Charon. */
  partial_deposit_data: 256,
  /** v1.12.0 `builders` (`sszMaxBuilders`). */
  builders: 32,
  /** Bytes of one v1.12.0 builder URL (`core.MaxBuilderURLSize`). */
  builder_url: 2048,
} as const;

/** A cluster file field that exceeds its SSZ limit, so it has no hash. */
export class SszLimitError extends Error {
  name = 'SszLimitError';

  constructor(
    /** Path of the field in the definition or lock (`name`, `operators[2].enr`). */
    readonly path: string,
    readonly limit: number,
    readonly length: number,
    readonly unit: 'bytes' | 'items',
  ) {
    super(
      `${path} is ${length} ${unit}, more than the SSZ limit of ${limit} ${unit} that Charon accepts`,
    );
    Object.setPrototypeOf(this, SszLimitError.prototype);
  }
}

const encoder = new TextEncoder();

const checkBytes = (path: string, value: unknown, limit: number): void => {
  if (typeof value !== 'string') return;
  // A UTF-16 code unit encodes to at most three UTF-8 bytes.
  if (value.length * 3 <= limit) return;
  const length = encoder.encode(value).length;
  if (length > limit) throw new SszLimitError(path, limit, length, 'bytes');
};

const checkItems = (path: string, list: unknown, limit: number): void => {
  if (Array.isArray(list) && list.length > limit) {
    throw new SszLimitError(path, limit, list.length, 'items');
  }
};

/** Number of 65-byte signatures in a v1.11.0 concatenated signature hex. */
const checkK1Signatures = (path: string, hex: unknown): void => {
  if (typeof hex !== 'string') return;
  const bytes = (hex.length - (hex.startsWith('0x') ? 2 : 0)) / 2;
  const count = Math.floor(bytes / 65);
  if (count > SSZ_LIMITS.k1_signatures) {
    throw new SszLimitError(path, SSZ_LIMITS.k1_signatures, count, 'items');
  }
};

const versionAtLeast = (version: unknown, min: string): boolean =>
  typeof version === 'string' &&
  semver.valid(version) !== null &&
  semver.gte(version, min);

/**
 * Throws {@link SszLimitError} for a definition field that the config hash
 * (`configOnly`) or definition hash covers and that exceeds Charon's limit.
 */
export const assertDefinitionSszLimits = (
  cluster: ClusterDefinition,
  configOnly: boolean,
  prefix = '',
): void => {
  const at = (path: string): string => `${prefix}${path}`;
  checkBytes(at('uuid'), cluster.uuid, SSZ_LIMITS.uuid);
  checkBytes(at('name'), cluster.name, SSZ_LIMITS.name);
  checkBytes(at('version'), cluster.version, SSZ_LIMITS.version);
  checkBytes(at('timestamp'), cluster.timestamp, SSZ_LIMITS.timestamp);
  checkBytes(
    at('dkg_algorithm'),
    cluster.dkg_algorithm,
    SSZ_LIMITS.dkg_algorithm,
  );
  checkItems(at('operators'), cluster.operators, SSZ_LIMITS.operators);
  checkItems(at('validators'), cluster.validators, SSZ_LIMITS.validators);
  if (versionAtLeast(cluster.version, '1.8.0')) {
    checkItems(
      at('deposit_amounts'),
      cluster.deposit_amounts,
      SSZ_LIMITS.deposit_amounts,
    );
  }
  if (versionAtLeast(cluster.version, '1.10.0')) {
    checkBytes(
      at('consensus_protocol'),
      cluster.consensus_protocol,
      SSZ_LIMITS.consensus_protocol,
    );
  }
  if (versionAtLeast(cluster.version, '1.12.0')) {
    checkItems(at('builders'), cluster.builders, SSZ_LIMITS.builders);
    (Array.isArray(cluster.builders) ? cluster.builders : []).forEach(
      (builder, i) => {
        checkBytes(
          at(`builders[${i}].url`),
          builder?.url,
          SSZ_LIMITS.builder_url,
        );
      },
    );
  }
  if (configOnly) return;
  const signatureLists = versionAtLeast(cluster.version, '1.11.0');
  (Array.isArray(cluster.operators) ? cluster.operators : []).forEach(
    (operator, i) => {
      checkBytes(at(`operators[${i}].enr`), operator?.enr, SSZ_LIMITS.enr);
      if (signatureLists) {
        checkK1Signatures(
          at(`operators[${i}].config_signature`),
          operator?.config_signature,
        );
        checkK1Signatures(
          at(`operators[${i}].enr_signature`),
          operator?.enr_signature,
        );
      }
    },
  );
  if (signatureLists) {
    checkK1Signatures(
      at('creator.config_signature'),
      cluster.creator?.config_signature,
    );
  }
};

const assertDvSszLimits = (dv: DistributedValidator, index: number): void => {
  const at = `distributed_validators[${index}]`;
  checkItems(
    `${at}.public_shares`,
    dv?.public_shares,
    SSZ_LIMITS.public_shares,
  );
  checkItems(
    `${at}.partial_deposit_data`,
    dv?.partial_deposit_data,
    SSZ_LIMITS.partial_deposit_data,
  );
};

/** Throws {@link SszLimitError} for a lock field that exceeds Charon's limit. */
export const assertLockSszLimits = (lock: ClusterLock): void => {
  assertDefinitionSszLimits(
    lock.cluster_definition,
    false,
    'cluster_definition.',
  );
  checkItems(
    'distributed_validators',
    lock.distributed_validators,
    SSZ_LIMITS.distributed_validators,
  );
  if (Array.isArray(lock.distributed_validators)) {
    lock.distributed_validators.forEach((dv, index) => {
      assertDvSszLimits(dv, index);
    });
  }
};

/**
 * Length of an operator ENR as SSZ hashes it, checked against Charon's
 * 1024-byte limit. Throws {@link SszLimitError}.
 */
export const assertEnrSszLimit = (enr: unknown, path = 'enr'): void => {
  checkBytes(path, enr, SSZ_LIMITS.enr);
};
