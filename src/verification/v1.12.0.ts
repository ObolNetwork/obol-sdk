import {
  type UintBigintType,
  type UintNumberByteLen,
  UintNumberType,
} from '@chainsafe/ssz/lib/type/uint.js';
import {
  BooleanType,
  ByteListType,
  ByteVectorType,
  ContainerType,
  ListBasicType,
  ListCompositeType,
} from '@chainsafe/ssz';
import { type ValueOfFields } from '@chainsafe/ssz/lib/view/container.js';
import { strToUint8Array } from '../utils.js';
import { type ClusterDefinition, type ClusterLock } from '../types.js';
import {
  newCreatorContainerTypeV1X11,
  newOperatorContainerTypeV1X11,
  type operatorAddressWrapperType,
  type operatorContainerTypeV1X11,
  type creatorAddressWrapperType,
  type creatorContainerTypeV1X11,
  listOrEmpty,
  uint64BigintType,
  validatorsContainerType,
} from './sszTypes.js';
import {
  distributedValidatorsValueV1X11,
  dvContainerTypeV1X11,
  hashClusterDefinitionV1X11,
  verifyDVV1X11,
} from './v1.11.0.js';
import { SSZ_LIMITS } from './sszLimits.js';

/**
 * v1.12.0 is v1.11.0 with one more definition field, hashed as field 15
 * before `config_hash`: `builders`, the cluster's initial builder URLs
 * (charon `hashDefinitionV1x11to12`, `List[ByteList[2048], 32]`). The hash
 * covers the URL strings as written; the JSON wraps each in `{ "url": … }`.
 * Locks hash as in v1.11.0 (`hashLockV1x3orLater`).
 */
type DefinitionFieldsV1X12 = {
  uuid: ByteListType;
  name: ByteListType;
  version: ByteListType;
  timestamp: ByteListType;
  num_validators: UintNumberType;
  threshold: UintNumberType;
  dkg_algorithm: ByteListType;
  fork_version: ByteVectorType;
  operators: ListCompositeType<
    typeof operatorContainerTypeV1X11 | typeof operatorAddressWrapperType
  >;
  creator: typeof creatorContainerTypeV1X11 | typeof creatorAddressWrapperType;
  validators: ListCompositeType<typeof validatorsContainerType>;
  deposit_amounts: ListBasicType<UintBigintType>;
  consensus_protocol: ByteListType;
  target_gas_limit: UintNumberType;
  compounding: BooleanType;
  builders: ListCompositeType<ByteListType>;
  config_hash?: ByteVectorType;
};

type DefinitionContainerTypeV1X12 = ContainerType<DefinitionFieldsV1X12>;

export const clusterDefinitionContainerTypeV1X12 = (
  configOnly: boolean,
): DefinitionContainerTypeV1X12 => {
  const fields: DefinitionFieldsV1X12 = {
    uuid: new ByteListType(64),
    name: new ByteListType(256),
    version: new ByteListType(16),
    timestamp: new ByteListType(32),
    num_validators: new UintNumberType(8 as UintNumberByteLen),
    threshold: new UintNumberType(8 as UintNumberByteLen),
    dkg_algorithm: new ByteListType(32),
    fork_version: new ByteVectorType(4),
    operators: new ListCompositeType(
      newOperatorContainerTypeV1X11(configOnly),
      256,
    ),
    creator: newCreatorContainerTypeV1X11(configOnly),
    validators: new ListCompositeType(validatorsContainerType, 65536),
    deposit_amounts: new ListBasicType(uint64BigintType, 256),
    consensus_protocol: new ByteListType(256),
    target_gas_limit: new UintNumberType(8 as UintNumberByteLen),
    compounding: new BooleanType(),
    builders: new ListCompositeType(
      new ByteListType(SSZ_LIMITS.builder_url),
      SSZ_LIMITS.builders,
    ),
  };

  if (!configOnly) {
    fields.config_hash = new ByteVectorType(32);
  }

  return new ContainerType(fields);
};

export const hashClusterDefinitionV1X12 = (
  cluster: ClusterDefinition,
  configOnly: boolean,
): ValueOfFields<DefinitionFieldsV1X12> => {
  // Fields 0–14 and config_hash are the same as v1.11.0; a container value is
  // keyed by name, so only the type above decides the field order.
  const val = hashClusterDefinitionV1X11(
    cluster,
    configOnly,
  ) as ValueOfFields<DefinitionFieldsV1X12>;
  // A missing `builders` decodes to no builders in charon, which hashes the
  // same as an empty list.
  val.builders = listOrEmpty(cluster.builders).map(builder =>
    strToUint8Array(builder.url),
  );
  return val;
};

type LockContainerTypeV1X12 = ContainerType<{
  cluster_definition: DefinitionContainerTypeV1X12;
  distributed_validators: ListCompositeType<typeof dvContainerTypeV1X11>;
}>;

const clusterLockContainerTypeV1X12 = (): LockContainerTypeV1X12 =>
  new ContainerType({
    cluster_definition: clusterDefinitionContainerTypeV1X12(false),
    distributed_validators: new ListCompositeType(dvContainerTypeV1X11, 65536),
  });

export const hashClusterLockV1X12 = (cluster: ClusterLock): string => {
  const lockType = clusterLockContainerTypeV1X12();
  const val = lockType.defaultValue();

  val.cluster_definition = hashClusterDefinitionV1X12(
    cluster.cluster_definition,
    false,
  );
  val.distributed_validators = distributedValidatorsValueV1X11(cluster);

  return '0x' + Buffer.from(lockType.hashTreeRoot(val).buffer).toString('hex');
};

export const verifyDVV1X12 = verifyDVV1X11;
