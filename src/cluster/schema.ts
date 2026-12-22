/**
 * Schemas for cluster files (definition and lock) in their charon / Obol API
 * wire format, and for the cluster operation inputs.
 *
 * The file schemas only check the shape (objects, arrays, strings, numbers):
 * a well-shaped file with wrong values is a verdict of `verifyDefinition` /
 * `verifyLock`, not a PAYLOAD_INVALID. Unknown fields are allowed, since
 * files carry fields of other versions.
 */
import {
  Type,
  type Static,
  type TArray,
  type TNull,
  type TSchema,
  type TUnion,
} from '@sinclair/typebox';
import { T } from '../schema.js';
import { MAX_BUILDERS } from './builderUrls.js';

const Str = Type.String();
const OptStr = Type.Optional(Type.String());
/** A list charon may write as `null` when empty. */
const List = <S extends TSchema>(item: S): TUnion<[TArray<S>, TNull]> =>
  Type.Union([Type.Array(item), Type.Null()]);

/**
 * Definition and lock versions the SDK hashes and verifies (v1.9.0 is not one of them).
 */
export const SUPPORTED_DEFINITION_VERSIONS = [
  'v1.6.0',
  'v1.7.0',
  'v1.8.0',
  'v1.10.0',
  'v1.11.0',
  'v1.12.0',
] as const;

/**
 * Versions `prepareDefinition` creates. Older ones sign less of the
 * definition; they stay in SUPPORTED_DEFINITION_VERSIONS so existing
 * clusters can be hashed and verified, and the Obol API rejects them for
 * new clusters.
 */
export const CREATABLE_DEFINITION_VERSIONS = [
  'v1.10.0',
  'v1.11.0',
  'v1.12.0',
] as const;

/**
 * The definition version `prepareDefinition` creates by default. It stays
 * v1.11.0 until the Obol API accepts v1.12.0 definitions; pass `version:
 * 'v1.12.0'` for `builders`.
 */
export const DEFAULT_DEFINITION_VERSION = 'v1.11.0';

export const OperatorSchema = Type.Object({
  address: OptStr,
  enr: OptStr,
  config_signature: OptStr,
  enr_signature: OptStr,
});

// Charon omits empty strings; the hashing reads an absent one as ''.
export const DefinitionSchema = Type.Object({
  name: OptStr,
  version: Str,
  uuid: OptStr,
  timestamp: OptStr,
  num_validators: T.Uint,
  threshold: T.Uint,
  dkg_algorithm: OptStr,
  fork_version: Type.String({
    pattern: '^0x[0-9a-fA-F]{8}$',
    description: 'fork version (4 bytes)',
  }),
  config_hash: Str,
  definition_hash: OptStr,
  creator: Type.Object({ address: Str, config_signature: OptStr }),
  operators: List(OperatorSchema),
  validators: List(
    Type.Object({ fee_recipient_address: Str, withdrawal_address: Str }),
  ),
  deposit_amounts: Type.Optional(List(Type.Union([Str, T.Uint]))),
  consensus_protocol: OptStr,
  target_gas_limit: Type.Optional(T.Uint),
  compounding: Type.Optional(Type.Boolean()),
  // v1.12.0: the initial builders, hashed as their URLs. Charon writes no
  // field before v1.12.0 and reads a missing or null one as none.
  builders: Type.Optional(List(Type.Object({ url: Str }))),
});

const DepositDataSchema = Type.Object({
  pubkey: OptStr,
  withdrawal_credentials: OptStr,
  amount: Type.Optional(Type.Union([Str, T.Uint])),
  deposit_data_root: OptStr,
  signature: OptStr,
});

const BuilderRegistrationSchema = Type.Object({
  message: Type.Object({
    fee_recipient: Str,
    gas_limit: T.Uint,
    timestamp: T.Uint,
    pubkey: Str,
  }),
  signature: Str,
});

export const LockSchema = Type.Object({
  cluster_definition: DefinitionSchema,
  distributed_validators: Type.Array(
    Type.Object({
      distributed_public_key: Str,
      public_shares: Type.Array(Str),
      deposit_data: Type.Optional(DepositDataSchema),
      partial_deposit_data: Type.Optional(List(DepositDataSchema)),
      builder_registration: Type.Optional(BuilderRegistrationSchema),
    }),
  ),
  signature_aggregate: Str,
  lock_hash: Str,
  node_signatures: Type.Optional(List(Str)),
});

/** A cluster definition file (wire format: snake_case, gwei amounts as strings). */
export type ClusterDefinition = Static<typeof DefinitionSchema>;
/** A cluster lock file (wire format). */
export type ClusterLock = Static<typeof LockSchema>;
export type ClusterOperator = Static<typeof OperatorSchema>;
/**
 * A builder (MEV relay) of a v1.12.0 definition. Charon signs the builders
 * into the cluster's first proposer config; the config hash covers each URL
 * as written.
 */
export type ClusterBuilder = NonNullable<ClusterDefinition['builders']>[number];
/** One entry of a definition's `validators` (the 2.x `ClusterValidator`). */
export type ClusterValidator = NonNullable<
  ClusterDefinition['validators']
>[number];

export const PrepareDefinitionSchema = Type.Object(
  {
    name: Type.String({ minLength: 1 }),
    operators: Type.Array(
      Type.Object(
        { address: Type.Union([T.Address, Type.Literal('')]) },
        { additionalProperties: false },
      ),
      { minItems: 4 },
    ),
    validators: Type.Array(
      Type.Object(
        { feeRecipientAddress: T.Address, withdrawalAddress: T.Address },
        { additionalProperties: false },
      ),
      { minItems: 1 },
    ),
    depositAmounts: Type.Optional(Type.Array(T.Wei)),
    compounding: Type.Optional(Type.Boolean()),
    targetGasLimit: Type.Optional(Type.Integer({ minimum: 1 })),
    // v1.12.0 only; prepareDefinition checks each URL (builderUrlIssues).
    builders: Type.Optional(
      Type.Array(
        Type.Object({ url: Type.String() }, { additionalProperties: false }),
        { maxItems: MAX_BUILDERS },
      ),
    ),
    consensusProtocol: Type.Optional(
      Type.Union([Type.Literal(''), Type.Literal('qbft')]),
    ),
    version: Type.Optional(Type.String()),
    creator: T.Address,
    chainId: T.Uint,
    uuid: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    timestamp: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
  },
  { additionalProperties: false },
);

export type PrepareDefinitionInput = Static<typeof PrepareDefinitionSchema>;

export interface PreparedDefinition {
  definition: ClusterDefinition;
  configHash: `0x${string}`;
}
