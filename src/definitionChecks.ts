/**
 * Checks on a new cluster definition, and on an operator's ENR, that the
 * Obol API and Charon apply but the payload schema cannot express. They run
 * before anything is signed, so a caller does not sign a definition that
 * will be refused.
 */
import * as semver from 'semver';
import { builderUrlIssues } from './builderUrls.js';
import { BUILDERS_MIN_VERSION } from './constants.js';
import { PayloadValidationError } from './errors.js';
import type { ClusterBuilder, ClusterDefinition } from './types.js';
import {
  SszLimitError,
  assertDefinitionSszLimits,
  assertEnrSszLimit,
} from './verification/sszLimits.js';

const ONE_ETH_GWEI = BigInt(1_000_000_000);
const MIN_TOTAL_DEPOSIT_GWEI = BigInt(32) * ONE_ETH_GWEI;

const payloadError = (
  instancePath: string,
  keyword: string,
  message: string,
  params: Record<string, unknown>,
): PayloadValidationError =>
  new PayloadValidationError(`Validation failed: ${instancePath} ${message}`, [
    { instancePath, keyword, message, params },
  ]);

/** `operators[2].enr` → `/operators/2/enr` (JSON pointer, as AJV reports). */
const toPointer = (path: string): string =>
  '/' + path.replace(/\[(\d+)\]/g, '.$1').replace(/\./g, '/');

const fromSszLimitError = (err: SszLimitError): PayloadValidationError =>
  payloadError(
    toPointer(err.path),
    'sszLimit',
    err.unit === 'bytes'
      ? `must NOT be longer than ${err.limit} bytes (UTF-8), is ${err.length} bytes; Charon refuses longer values`
      : `must NOT have more than ${err.limit} items, has ${err.length}; Charon refuses longer lists`,
    { limit: err.limit, length: err.length, unit: err.unit },
  );

const rethrowSszLimit = (fn: () => void): void => {
  try {
    fn();
  } catch (err) {
    if (err instanceof SszLimitError) throw fromSszLimitError(err);
    throw err;
  }
};

/**
 * Explicit `deposit_amounts` must not be empty and must total at least
 * 32 ETH, as the Obol API (POST /definition) and Charon
 * (`VerifyDepositAmounts`) require. Omitted or `null` keeps the default
 * single 32 ETH deposit. Each amount is already checked by the schema.
 * @throws {PayloadValidationError}
 */
export const assertDepositAmountsTotal = (amounts: unknown): void => {
  if (amounts === undefined || amounts === null || !Array.isArray(amounts)) {
    return;
  }
  if (amounts.length === 0) {
    throw payloadError(
      '/deposit_amounts',
      'minItems',
      'must NOT be empty: omit it for the default 32 ETH deposit (the Obol API refuses an empty list)',
      { limit: 1 },
    );
  }
  const total = amounts.reduce<bigint>(
    (sum, amount) => sum + BigInt(String(amount)),
    BigInt(0),
  );
  if (total < MIN_TOTAL_DEPOSIT_GWEI) {
    throw payloadError(
      '/deposit_amounts',
      'depositAmountsTotal',
      `must total at least 32 ETH (${MIN_TOTAL_DEPOSIT_GWEI} gwei), totals ${total} gwei; Charon and the Obol API refuse less`,
      { limit: MIN_TOTAL_DEPOSIT_GWEI.toString(), total: total.toString() },
    );
  }
};

/**
 * The config fields of a new definition must fit Charon's SSZ limits
 * (name 256 bytes, at most 256 operators, 65536 validators, 256 deposit
 * amounts, ...).
 * @throws {PayloadValidationError}
 */
export const assertConfigSszLimits = (
  definition: Partial<ClusterDefinition>,
): void => {
  rethrowSszLimit(() => {
    assertDefinitionSszLimits(definition as ClusterDefinition, true);
  });
};

/**
 * An operator ENR must fit Charon's 1024-byte SSZ limit.
 * @throws {PayloadValidationError}
 */
export const assertOperatorEnrSszLimit = (enr: unknown): void => {
  rethrowSszLimit(() => {
    assertEnrSszLimit(enr);
  });
};

/** Whether a definition of `version` has a `builders` field (v1.12.0+). */
export const definitionHasBuilders = (version: string): boolean =>
  semver.valid(version) !== null && semver.gte(version, BUILDERS_MIN_VERSION);

/**
 * A new definition's builders: only v1.12.0 and later have them, and each URL
 * must pass {@link builderUrlIssues}. Returns the list to put in the
 * definition: `[]` when omitted on v1.12.0+ (charon writes `[]`), and
 * `undefined` before v1.12.0, which has no such field.
 * @throws {PayloadValidationError}
 */
export const checkDefinitionBuilders = (
  builders: ClusterBuilder[] | undefined,
  version: string,
): ClusterBuilder[] | undefined => {
  if (!definitionHasBuilders(version)) {
    if (builders !== undefined && builders.length > 0) {
      throw payloadError(
        '/builders',
        'buildersVersion',
        `must be empty: definition version ${version} has no builders (${BUILDERS_MIN_VERSION} and later do)`,
        { version, minVersion: BUILDERS_MIN_VERSION },
      );
    }
    return undefined;
  }
  const list = builders ?? [];
  const issues = builderUrlIssues(list.map(b => b.url));
  if (issues.length > 0) {
    throw new PayloadValidationError(
      `Validation failed: ${issues
        .map(i => `/builders/${i.index}/url ${i.reason}`)
        .join(', ')}`,
      issues.map(i => ({
        instancePath: `/builders/${i.index}/url`,
        keyword: 'builderUrl',
        message: i.reason,
        params: { index: i.index },
      })),
    );
  }
  return list.map(b => ({ url: b.url }));
};
