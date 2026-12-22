import { ETH, GWEI } from '../units.js';
import { getObolChain } from '../chains.js';
import {
  checksum,
  decode,
  invalid,
  ZERO_ADDRESS,
  sameAddress,
} from '../schema.js';
import { payloadInvalid } from '../errors.js';
import { definitionHash } from './hash.js';
import { builderUrlIssues, MAX_BUILDERS } from './builderUrls.js';
import {
  DEFAULT_DEFINITION_VERSION,
  PrepareDefinitionSchema,
  CREATABLE_DEFINITION_VERSIONS,
  type ClusterBuilder,
  type ClusterDefinition,
  type PreparedDefinition,
} from './schema.js';

export const DKG_ALGORITHM = 'default';
export const DEFAULT_TARGET_GAS_LIMIT = 200_000_000;

const DEPOSIT_AMOUNTS = [1n * ETH, 32n * ETH];
const COMPOUNDING_DEPOSIT_AMOUNTS = [1n * ETH, 8n * ETH, 32n * ETH, 256n * ETH];

const MIN_TOTAL_DEPOSIT = 32n * ETH;
const MAX_DEPOSIT_WEI = 32n * ETH;
const MAX_COMPOUNDING_DEPOSIT_WEI = 2048n * ETH;

/**
 * The rule the Obol API (POST /definition) and Charon (`VerifyDepositAmounts`)
 * apply to explicit deposit amounts as a whole: the list is not empty (the
 * API refuses `[]`; omit the field, which is `null`, for Charon's default)
 * and the amounts total at least 32 ETH. Checked before anything is signed,
 * so a caller does not sign a definition the API will refuse.
 * @throws PAYLOAD_INVALID (issue `deposit_amounts_invalid`)
 */
export const assertDepositAmountsTotal = (
  amounts: readonly bigint[],
  path: string,
): void => {
  if (amounts.length === 0) {
    throw invalid(
      path,
      'must not be empty: omit it for the default deposits (the Obol API refuses an empty list)',
      'deposit_amounts_invalid',
    );
  }
  if (amounts.reduce((a, b) => a + b, 0n) < MIN_TOTAL_DEPOSIT) {
    throw invalid(
      path,
      'must total at least 32 ETH (Charon and the Obol API refuse less)',
      'deposit_amounts_invalid',
    );
  }
};

/**
 * The Obol API's deposit rules for a definition built elsewhere (cluster.create
 * with `{ definition, configHash }`): `null` / absent is the default; else
 * each amount a whole gwei value from 1 ETH to 32 ETH (2048 ETH with
 * `compounding`), totalling at least 32 ETH.
 * @throws PAYLOAD_INVALID (issue `deposit_amounts_invalid`)
 */
export const assertDefinitionDepositAmounts = (
  definition: ClusterDefinition,
): void => {
  const raw = definition.deposit_amounts;
  if (raw === undefined || raw === null) return;
  const path = 'definition.deposit_amounts';
  const max =
    definition.compounding === true
      ? MAX_COMPOUNDING_DEPOSIT_WEI
      : MAX_DEPOSIT_WEI;
  const amounts = raw.map((value, i) => {
    const gwei =
      typeof value === 'number'
        ? Number.isSafeInteger(value)
          ? BigInt(value)
          : undefined
        : /^\d+$/.test(value)
          ? BigInt(value)
          : undefined;
    const wei = gwei === undefined ? undefined : gwei * GWEI;
    if (wei === undefined || wei < ETH || wei > max) {
      throw invalid(
        `${path}[${i}]`,
        `must be a whole number of gwei from 1 ETH to ${max / ETH} ETH`,
        'deposit_amounts_invalid',
      );
    }
    return wei;
  });
  assertDepositAmountsTotal(amounts, path);
};

/**
 * The builder rules of `prepareDefinition` for a definition built elsewhere
 * (cluster.create with `{ definition, configHash }`), before the wallet signs
 * it: `builders` only on v1.12.0, each URL as `builderUrlProblem` allows.
 * @throws PAYLOAD_INVALID (issue `builders_unsupported`, `builder_url_invalid`)
 */
export const assertDefinitionBuilders = (
  definition: ClusterDefinition,
): void => {
  // Only `url`: charon's JSON decoder matches keys case-insensitively, so a
  // second key such as `URL` could be the one it hashes.
  (definition.builders ?? []).forEach((builder, i) => {
    const extra = Object.keys(builder ?? {}).filter(key => key !== 'url');
    if (extra.length > 0) {
      throw invalid(
        `definition.builders[${i}]`,
        `must have only a url, has ${extra.join(', ')}`,
        'builder_url_invalid',
      );
    }
  });
  checkDefinitionBuilders(
    definition.builders,
    definition.version,
    'definition.builders',
  );
};

/** Definition versions with a `builders` field (Charon `SupportBuilders`). */
const BUILDER_VERSIONS: readonly string[] = ['v1.12.0'];

/** Whether a definition of `version` has a `builders` field (v1.12.0). */
export const definitionHasBuilders = (version: string): boolean =>
  BUILDER_VERSIONS.includes(version);

/**
 * A definition's builders: only v1.12.0 has them, at most 32, and each URL
 * must pass `builderUrlIssues` (no credentials, no duplicates). Checked
 * before anything is signed, since the definition is public and its config
 * hash covers each URL. Returns the list to write into the definition:
 * `[]` when omitted on v1.12.0 (Charon writes `[]`), `undefined` before
 * v1.12.0, which has no such field.
 * @throws PAYLOAD_INVALID (issue `builders_unsupported` before v1.12.0,
 *   `builder_url_invalid` for a URL or a list over 32)
 */
export const checkDefinitionBuilders = (
  builders: readonly ClusterBuilder[] | null | undefined,
  version: string,
  path: string,
): ClusterBuilder[] | undefined => {
  if (!definitionHasBuilders(version)) {
    if (builders !== undefined && builders !== null && builders.length > 0) {
      throw invalid(
        path,
        `must be empty: definition version ${version} has no builders (${BUILDER_VERSIONS.join(', ')} has)`,
        'builders_unsupported',
      );
    }
    return undefined;
  }
  const list = builders ?? [];
  if (list.length > MAX_BUILDERS) {
    throw invalid(
      path,
      `must NOT have more than ${MAX_BUILDERS} builders, has ${list.length}`,
      'builder_url_invalid',
    );
  }
  const issues = builderUrlIssues(list.map(b => b.url));
  if (issues.length > 0) {
    throw payloadInvalid(
      issues.map(i => ({
        path: `${path}[${i.index}].url`,
        message: i.reason,
        issue: 'builder_url_invalid',
      })),
    );
  }
  return list.map(b => ({ url: b.url }));
};

const randomUuid = (): string => globalThis.crypto.randomUUID();

/** Threshold for `n` operators: ceil(2n / 3). */
export const thresholdFor = (operators: number): number =>
  Math.ceil((2 * operators) / 3);

/**
 * Builds an unsigned cluster definition and its config hash. Nothing is
 * signed or sent.
 *
 * Checks: `version` v1.10.0 or later; at least 4 operators whose addresses are
 * unique (case-insensitive) and either all set or all empty (solo and Charon
 * flows); at least 1 validator with non-zero fee recipient and withdrawal
 * addresses; deposit amounts that are whole gwei and one of 1 or 32 ETH (1,
 * 8, 32 or 256 ETH with `compounding`); `builders` only for v1.12.0, each URL
 * as `builderUrlProblem` allows and none repeated; no unknown fields.
 *
 * A v1.12.0 definition gets `builders: []` when none are given; earlier
 * versions have no `builders` field.
 *
 * @throws PAYLOAD_INVALID, UNSUPPORTED_CHAIN for an unknown `chainId`.
 */
export const prepareDefinition = (input: unknown): PreparedDefinition => {
  const args = decode(PrepareDefinitionSchema, input);
  const version = args.version ?? DEFAULT_DEFINITION_VERSION;
  if (!(CREATABLE_DEFINITION_VERSIONS as readonly string[]).includes(version)) {
    throw invalid(
      'version',
      `must be one of ${CREATABLE_DEFINITION_VERSIONS.join(', ')}`,
    );
  }

  const addresses = args.operators.map(o => o.address);
  const empty = addresses.filter(a => a === '').length;
  if (empty !== 0 && empty !== addresses.length) {
    throw invalid('operators', 'addresses must be all set or all empty');
  }
  addresses.forEach((address, i) => {
    if (address === '') return;
    if (addresses.findIndex(a => sameAddress(a, address)) !== i) {
      throw invalid(`operators[${i}].address`, 'duplicate operator address');
    }
  });

  args.validators.forEach((v, i) => {
    if (sameAddress(v.feeRecipientAddress, ZERO_ADDRESS)) {
      throw invalid(`validators[${i}].feeRecipientAddress`, 'must not be zero');
    }
    if (sameAddress(v.withdrawalAddress, ZERO_ADDRESS)) {
      throw invalid(`validators[${i}].withdrawalAddress`, 'must not be zero');
    }
  });

  const compounding = args.compounding ?? false;
  const allowed = compounding ? COMPOUNDING_DEPOSIT_AMOUNTS : DEPOSIT_AMOUNTS;
  args.depositAmounts?.forEach((amount, i) => {
    if (amount % GWEI !== 0n) {
      throw invalid(`depositAmounts[${i}]`, 'must be a whole number of gwei');
    }
    if (!allowed.includes(amount)) {
      const amounts = allowed.map(a => `${a / ETH} ETH`).join(', ');
      throw invalid(`depositAmounts[${i}]`, `must be one of ${amounts}`);
    }
  });
  if (args.depositAmounts !== undefined) {
    assertDepositAmountsTotal(args.depositAmounts, 'depositAmounts');
  }

  const builders = checkDefinitionBuilders(args.builders, version, 'builders');

  const chain = getObolChain(args.chainId);
  const definition: ClusterDefinition = {
    name: args.name,
    creator: { address: checksum(args.creator) },
    operators: addresses.map(a => ({ address: a === '' ? '' : checksum(a) })),
    validators: args.validators.map(v => ({
      fee_recipient_address: checksum(v.feeRecipientAddress),
      withdrawal_address: checksum(v.withdrawalAddress),
    })),
    deposit_amounts:
      args.depositAmounts?.map(amount => (amount / GWEI).toString()) ?? null,
    compounding,
    target_gas_limit: args.targetGasLimit ?? DEFAULT_TARGET_GAS_LIMIT,
    consensus_protocol: args.consensusProtocol ?? '',
    ...(builders !== undefined ? { builders } : {}),
    fork_version: chain.forkVersion,
    dkg_algorithm: DKG_ALGORITHM,
    version,
    uuid: args.uuid ?? randomUuid(),
    timestamp: args.timestamp ?? new Date().toISOString(),
    threshold: thresholdFor(addresses.length),
    num_validators: args.validators.length,
    config_hash: '',
  };
  const configHash = definitionHash(definition, true);
  definition.config_hash = configHash;
  return { definition, configHash };
};
