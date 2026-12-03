/**
 * deposits.prepareDeposit (spec/operations.md "deposits.prepareDeposit"):
 * checked deposit transactions, through the OVM (one per deposit) or the
 * batch deposit contract (one per 500).
 */
import { Type } from '@sinclair/typebox';
import { encodeFunctionData, type Address, type Hex } from 'viem';
import { batchDepositAbi, ovmAbi } from '../abi.js';
import { requireContracts } from '../chains.js';
import {
  contractNotAvailable,
  finding,
  getCodeKind,
  prepared,
  chainReadFailed,
} from '../chainUtils.js';
import type { Context } from '../context.js';
import { isObolError, ObolError } from '../errors.js';
import { checksum, decode, invalid, sameAddress, T } from '../schema.js';
import type {
  Deposit,
  DepositInput,
  DepositKind,
  FindingsOf,
  Prepared,
  StatusSource,
} from '../types.js';
import { ETH } from '../units.js';
import { credentialsPointAt, credentialsPrefix } from '../ovm/credentials.js';
import {
  ovmGetterAnswers,
  readOvmCore,
  requireRole,
  requireSender,
} from '../ovm/read.js';
import { requireObolOvm } from '../ovm/provenance.js';
import {
  creatingCandidates,
  effectiveCredentials,
  isQueueSummary,
  isExiting,
  possiblyValidDeposits,
  StatusSourceFields,
  statusIfAvailable,
  statusSourceOf,
  type DepositStatus,
} from './status.js';
import { DepositSchema, assertDepositData } from './assertDepositData.js';
import { queuedSignatureCheck } from './queuedSignatures.js';

/** Deposits per batch deposit transaction. */
export const BATCH_DEPOSIT_SIZE = 500;
/** Effective balance cap for 0x00 / 0x01 credentials. */
const EFFECTIVE_CAP_0X01 = 32n * ETH;
const ZERO_CREDENTIALS_RE = /^0x0{64}$/i;

export const PrepareDepositInputSchema = Type.Object(
  {
    deposits: Type.Array(DepositSchema, { minItems: 1 }),
    kind: Type.Optional(
      Type.Union([Type.Literal('deposit'), Type.Literal('topUp')]),
    ),
    via: Type.Union([
      Type.Object({ ovm: T.Address }, { additionalProperties: false }),
      Type.Object(
        { batch: Type.Literal(true) },
        { additionalProperties: false },
      ),
    ]),
    expectedWithdrawalAddress: Type.Optional(T.Address),
    from: Type.Optional(T.Address),
    ...StatusSourceFields,
  },
  { additionalProperties: false },
);
export interface PrepareDepositInput extends StatusSource {
  deposits: DepositInput[];
  kind?: DepositKind;
  via: { ovm: string } | { batch: true };
  /** Required with batch; with ovm it is the OVM address. */
  expectedWithdrawalAddress?: string;
  /** Sender for the OVM role check; default the wallet account. */
  from?: string;
}

export interface DepositPreview {
  pubkeys: Hex[];
  total: bigint;
  kind: DepositKind;
}

const sum = (amounts: bigint[]): bigint => amounts.reduce((a, b) => a + b, 0n);

/** What the check 5 helpers share for one deposit. */
interface ExistenceContext {
  deposit: Deposit;
  /** The address the deposit's credentials were checked against (the OVM, or `expectedWithdrawalAddress`). */
  expected: Address;
  status: DepositStatus;
  pubkey: Hex;
  credentials: string;
  queued: DepositStatus['pendingDeposits'];
  details: { index: number; pubkey: Hex };
  subject: { pubkey: Hex };
  findings: FindingsOf<'deposit'>;
}

const conflictError = (
  c: ExistenceContext,
  existing: Hex | undefined,
): ObolError =>
  new ObolError(
    'DEPOSIT_CONFLICT',
    existing === undefined
      ? `A pending deposit for ${c.pubkey} has unknown withdrawal credentials`
      : `A pending deposit for ${c.pubkey} has different withdrawal credentials (${existing})`,
    {
      hint: 'Do not send; find out who queued the other deposit',
      details: {
        ...c.details,
        ...(existing !== undefined ? { existingCredentials: existing } : {}),
        existing: 'queued',
      },
    },
  );

/**
 * The queued deposits that may create the validator (`creatingCandidates`)
 * must all carry this deposit's credentials: the first validly signed one
 * creates it with its own, all-zero ones included (nobody can withdraw from
 * those). Later deposits only top it up; validly signed ones with other
 * (non-zero) credentials are a warning.
 */
const checkQueue = (c: ExistenceContext): void => {
  const candidates = creatingCandidates(c.status);
  const other = candidates.find(
    p => p.withdrawalCredentials?.toLowerCase() !== c.credentials,
  );
  if (other !== undefined) throw conflictError(c, other.withdrawalCredentials);
  const later = c.status.pendingDeposits.slice(
    c.status.pendingDeposits.indexOf(candidates[candidates.length - 1]) + 1,
  );
  if (
    candidates.length > 0 &&
    later.some(
      p =>
        p.signatureValid === true &&
        p.withdrawalCredentials !== undefined &&
        !ZERO_CREDENTIALS_RE.test(p.withdrawalCredentials) &&
        p.withdrawalCredentials.toLowerCase() !== c.credentials,
    )
  ) {
    c.findings.push(
      finding(
        'QUEUED_CREDENTIALS_CONFLICT',
        `Validly signed deposits queued for ${c.pubkey} carry different withdrawal credentials; the first one (${c.credentials}) applies`,
        {
          hint: 'Find out who queued the other deposits before adding to this validator',
          subject: c.subject,
          details: c.details,
        },
      ),
    );
  }
};

/**
 * Check 5, `kind: 'deposit'` for a pubkey that is not registered yet but
 * has pending deposits (a top-up to it is refused before this).
 */
const pendingDepositChecks = (c: ExistenceContext): void => {
  if (
    c.status.signaturesPending === true &&
    effectiveCredentials(c.status) === undefined
  ) {
    // Which queued deposit creates the validator is not known yet. Once
    // every deposit up to the first validly signed one is checked, it is,
    // and the checks below treat the unchecked later ones as possibly valid.
    throw new ObolError(
      'STATUS_UNAVAILABLE',
      `The Obol API is still checking the queued deposit signatures for ${c.pubkey}`,
      {
        hint: 'Retry in a slot or two; the credentials it will get are not known yet',
        details: { reason: 'signatures_pending', pubkey: c.pubkey },
      },
    );
  }
  checkQueue(c);
  // The interim /v1/state route reports the whole queue as one entry: a
  // deposit behind the one it reports may be the one that creates the
  // validator.
  if (isQueueSummary(c.status)) {
    c.findings.push(
      finding(
        'QUEUED_DEPOSIT_UNCHECKED',
        `The Obol API reported the deposits queued for ${c.pubkey} only as a summary (/v1/state), so which one creates the validator, and with which withdrawal credentials, is not known`,
        {
          hint: 'Check the deposits queued for this pubkey on a beacon explorer before acknowledging: the first validly signed one decides the withdrawal credentials',
          subject: c.subject,
          details: c.details,
        },
      ),
    );
  }
  if (c.queued.length > 0) {
    c.findings.push(
      finding(
        'DEPOSIT_ALREADY_QUEUED',
        `${c.queued.length} deposit(s) for ${c.pubkey} are already queued`,
        {
          hint: 'Make sure this is not a repeat',
          subject: c.subject,
          details: c.details,
        },
      ),
    );
  }
};

/**
 * Check 5, `kind: 'deposit'` for a pubkey that is already in the validator
 * registry (any status, exited included): always an error. The beacon chain
 * treats such a deposit as a top-up and ignores its withdrawal credentials,
 * so the ETH follows the credentials the validator already has.
 * - Those are not `0x01` / `0x02` for the expected address (or are unknown):
 *   DEPOSIT_CONFLICT. This is the deposit front-running case: someone
 *   created the validator first, with their own withdrawal address.
 * - They are: DEPOSIT_VALIDATOR_EXISTS; adding stake is `kind: 'topUp'`.
 */
const registeredDepositError = (c: ExistenceContext): ObolError => {
  const existing = c.status.withdrawalCredentials;
  const beaconStatus = c.status.beaconStatus ?? c.status.status;
  if (existing === undefined || !credentialsPointAt(existing, c.expected)) {
    return new ObolError(
      'DEPOSIT_CONFLICT',
      existing === undefined
        ? `${c.pubkey} is already a validator (${beaconStatus}) and its withdrawal credentials could not be read: a deposit would top it up whatever they are`
        : `${c.pubkey} is already a validator (${beaconStatus}) with withdrawal credentials ${existing}, which do not point at ${c.expected}: a deposit would top it up and the ETH could only be withdrawn to those credentials, not to ${c.expected}`,
      {
        hint: 'Do not send. Someone else created this validator first (deposit front-running needs a signature by the validator key, so by its operators); the deposit data in the lock must not be used',
        details: {
          ...c.details,
          ...(existing !== undefined ? { existingCredentials: existing } : {}),
          existing: 'validator',
        },
      },
    );
  }
  return new ObolError(
    'DEPOSIT_VALIDATOR_EXISTS',
    `${c.pubkey} is already a validator (${beaconStatus}): kind "deposit" is for creating one`,
    {
      hint:
        c.status.status === 'exited'
          ? 'Do not deposit to an exited validator: the ETH is swept back to its withdrawal address, not staked'
          : 'This validator has been deposited to already. To add stake to it, prepare a top-up (kind: "topUp")',
      details: {
        ...c.details,
        status: beaconStatus,
        withdrawalCredentials: existing,
      },
    },
  );
};

/**
 * Check 5, `kind: 'topUp'` (registry validators only): the credentials the
 * validator has do not point at the expected address, so the top-up funds someone else's
 * withdrawal address. A warning: `send` refuses it until acknowledged.
 */
const foreignTopUpCheck = (c: ExistenceContext): void => {
  const existing = effectiveCredentials(c.status);
  if (existing === undefined || credentialsPointAt(existing, c.expected)) {
    return;
  }
  c.findings.push(
    finding(
      'TOP_UP_CREDENTIALS_FOREIGN',
      `${c.pubkey} has withdrawal credentials ${existing}, which do not point at ${c.expected}: this top-up can only be withdrawn to those credentials`,
      {
        hint: 'A top-up to a validator you do not control is a donation; send only if that is intended',
        subject: c.subject,
        details: {
          ...c.details,
          existingCredentials: existing,
          expectedWithdrawalAddress: c.expected,
        },
      },
    ),
  );
};

/** Check 5: TOP_UP_ABOVE_EFFECTIVE_CAP for 0x00 / 0x01 credentials. */
const effectiveCapCheck = (
  c: ExistenceContext,
  alreadyInInput: bigint,
): void => {
  const prefix = credentialsPrefix(
    (effectiveCredentials(c.status) ?? c.credentials) as Hex,
  );
  if (
    c.status.status === 'exited' ||
    isExiting(c.status) === true ||
    (prefix !== '0x00' && prefix !== '0x01')
  ) {
    return;
  }
  const after =
    (c.status.balance ?? 0n) +
    sum(c.queued.map(p => p.amount)) +
    alreadyInInput +
    c.deposit.amount;
  if (after > EFFECTIVE_CAP_0X01) {
    c.findings.push(
      finding(
        'TOP_UP_ABOVE_EFFECTIVE_CAP',
        `${c.pubkey} has ${prefix} credentials: with this deposit its balance reaches ${after} wei, above 32 ETH; the excess is swept back to the withdrawal address, not staked`,
        {
          hint: 'Deposit at most up to 32 ETH, or consolidate to 0x02 first',
          subject: c.subject,
          details: { ...c.details, balanceAfter: after },
        },
      ),
    );
  }
};

/** Check 5: existence findings and errors for one deposit. */
const existenceChecks = (
  deposit: Deposit,
  index: number,
  kind: DepositKind,
  status: DepositStatus,
  alreadyInInput: bigint,
  expected: Address,
): FindingsOf<'deposit'> => {
  const findings: FindingsOf<'deposit'> = [];
  const pubkey = status.pubkey;
  const registered =
    status.status !== 'new' && status.beaconStatus !== 'pending_deposit';
  const c: ExistenceContext = {
    deposit,
    expected,
    status,
    pubkey,
    credentials: deposit.withdrawalCredentials.toLowerCase(),
    // Queued deposits whose signature the source found invalid never reach
    // the validator; unchecked ones are kept (possibly valid).
    queued: possiblyValidDeposits(status),
    details: { index, pubkey },
    subject: { pubkey },
    findings,
  };
  const { details, subject } = c;

  // A top-up needs a validator in the registry. Until then the beacon chain
  // treats it as a deposit that must create the validator: it is dropped
  // unless validly signed, and whichever queued deposit is the first
  // validly signed one decides the credentials. So the queue is not read.
  if (kind === 'topUp' && !registered) {
    throw new ObolError(
      'DEPOSIT_TOP_UP_TARGET_MISSING',
      `Top-up for ${pubkey}, which is not in the validator registry yet`,
      {
        hint: 'Check the pubkey. To fund a validator that does not exist yet, send a fully signed deposit with the withdrawal credentials of the cluster (kind "deposit")',
        details,
      },
    );
  }
  if (status.pendingDeposits.length > 0 && !registered) {
    pendingDepositChecks(c);
  }
  if (kind === 'deposit' && registered) throw registeredDepositError(c);
  if (kind === 'topUp') foreignTopUpCheck(c);
  // Electra process_pending_deposits postpones a deposit to a validator with
  // an exit epoch until it is withdrawable, then credits it to be swept.
  if (
    kind === 'topUp' &&
    (status.status === 'exited' || isExiting(status) === true)
  ) {
    const state =
      status.status === 'exited'
        ? 'has exited'
        : `is exiting (${status.beaconStatus ?? 'exit epoch set'})`;
    findings.push(
      finding(
        'TOP_UP_EXITED_VALIDATOR',
        `${pubkey} ${state}: the top-up is swept back to its withdrawal address, not staked`,
        { hint: 'Do not top up', subject, details },
      ),
    );
  }
  effectiveCapCheck(c, alreadyInInput);
  return findings;
};

/**
 * deposits.prepareDeposit (`chain`, uses deposits.status when a source is
 * available). Checks, in order:
 * 1. `assertDepositData` against the OVM address (via ovm) or
 *    `expectedWithdrawalAddress` (via batch, required);
 * 2. via ovm: `ovm.getProvenance` is `obol` (OVM_NOT_OBOL / PROVENANCE_UNKNOWN);
 * 3. via ovm: the sender is owner or holds DEPOSIT (OVM_ROLE_MISSING);
 * 4. via batch to credentials of an Obol OVM: OVM_STAKE_NOT_TRACKED warning;
 * 5. existence: `kind: 'deposit'` for a pubkey already in the validator
 *    registry always throws (DEPOSIT_CONFLICT when its credentials do not
 *    point at the expected address, else DEPOSIT_VALIDATOR_EXISTS);
 *    DEPOSIT_CONFLICT for a queued deposit with other credentials,
 *    DEPOSIT_TOP_UP_TARGET_MISSING, STATUS_UNAVAILABLE `signatures_pending`
 *    while the credentials are undecided, and the findings
 *    DEPOSIT_ALREADY_QUEUED, QUEUED_CREDENTIALS_CONFLICT,
 *    QUEUED_DEPOSIT_UNCHECKED,
 *    TOP_UP_CREDENTIALS_FOREIGN, TOP_UP_EXITED_VALIDATOR,
 *    TOP_UP_ABOVE_EFFECTIVE_CAP; or the warning DEPOSIT_EXISTENCE_UNCHECKED
 *    without a status source;
 * 6. the target contract has code (CONTRACT_NOT_AVAILABLE).
 *
 * Returns one Prepared per deposit via ovm (`OVM.deposit`, value = amount),
 * or one per 500 deposits via batch (`batchDeposit`, value = sum).
 */
export const prepareDeposit = async (
  ctx: Context,
  input: PrepareDepositInput,
): Promise<Array<Prepared<'deposit'>>> => {
  const args = decode(PrepareDepositInputSchema, input);
  const contracts = requireContracts(ctx.chain.id, 'deposits.prepareDeposit');
  const kind: DepositKind = args.kind ?? 'deposit';
  const deposits = args.deposits as Deposit[];
  const ovm = 'ovm' in args.via ? checksum(args.via.ovm) : null;

  // 1. Pure deposit checks.
  let expected: Address;
  if (ovm !== null) {
    if (
      args.expectedWithdrawalAddress !== undefined &&
      !sameAddress(args.expectedWithdrawalAddress, ovm)
    ) {
      throw invalid(
        'expectedWithdrawalAddress',
        'must be the OVM address when depositing via the OVM (or be omitted)',
      );
    }
    expected = ovm;
  } else {
    if (args.expectedWithdrawalAddress === undefined) {
      throw invalid(
        'expectedWithdrawalAddress',
        'is required when depositing via the batch deposit contract',
      );
    }
    expected = checksum(args.expectedWithdrawalAddress);
  }
  await assertDepositData(deposits, {
    chainId: ctx.chain.id,
    kind,
    expectedWithdrawalAddress: expected,
  });

  const checks: FindingsOf<'deposit'> = [];
  let blockNumber: bigint | undefined;
  if (ovm !== null) {
    // 2. Provenance: the principal is at stake, so unknown is an error.
    await requireObolOvm(ctx, ovm, true);
    // 3. Role.
    const from = requireSender(ctx, args.from, 'deposits.prepareDeposit');
    const core = await readOvmCore(ctx, ovm, {
      from,
      what: 'deposits.prepareDeposit',
    });
    requireRole(core, from, 'DEPOSIT');
    blockNumber = core.blockNumber;
  } else {
    // 4. Batch deposits do not raise an OVM's amountOfPrincipalStake. Any
    // contract that answers the OVM getters is treated as an OVM here, Obol
    // made or not: provenance does not change what the deposit does to it.
    // One that answers none of them (an EOA, a Safe) is not; any other
    // answer, or a failed read, is PROVENANCE_UNKNOWN, never silence.
    let answersOvmGetters: boolean | undefined;
    try {
      const answers = await ovmGetterAnswers(
        ctx,
        expected,
        'deposits.prepareDeposit',
      );
      answersOvmGetters =
        answers === 'all' ? true : answers === 'none' ? false : undefined;
    } catch (error) {
      if (!isObolError(error, 'CHAIN_READ_FAILED')) throw error;
    }
    if (answersOvmGetters === true) {
      checks.push(
        finding(
          'OVM_STAKE_NOT_TRACKED',
          `${expected} is an OVM: the batch deposit contract does not raise its amountOfPrincipalStake, so this principal would later be paid out as rewards`,
          {
            hint: 'Deposit via the OVM, or have the owner call setAmountOfPrincipalStake',
            subject: { address: expected },
            details: { address: expected },
          },
        ),
      );
    } else if (answersOvmGetters === undefined) {
      checks.push(
        finding(
          'PROVENANCE_UNKNOWN',
          `Could not check whether ${expected} is an OVM, whose amountOfPrincipalStake a batch deposit would not raise`,
          {
            hint: 'Retry; if it is an OVM, deposit via the OVM',
            subject: { address: expected },
          },
        ),
      );
    }
  }

  // 5. Existence. Findings about one deposit go only on its transaction.
  const perDeposit: Array<FindingsOf<'deposit'>> = deposits.map(() => []);
  const pubkeys = deposits.map(d => d.pubkey.toLowerCase() as Hex);
  const statuses = await statusIfAvailable(
    ctx,
    pubkeys,
    statusSourceOf(args),
    queuedSignatureCheck(ctx.chain.id),
  );
  if (statuses === null) {
    checks.push(
      finding(
        'DEPOSIT_EXISTENCE_UNCHECKED',
        `No deposit status source, so kind "${kind}" was trusted: whether these validators already exist, and with which withdrawal credentials, was not checked`,
        {
          hint: 'Enable the API (with lockHash until it serves deposit status by pubkey), or pass beaconUrl; otherwise check each pubkey on a beacon explorer before acknowledging',
        },
      ),
    );
  } else {
    const inInput = new Map<string, bigint>();
    deposits.forEach((deposit, index) => {
      const status = statuses.get(pubkeys[index]);
      if (status === undefined) return;
      const earlier = inInput.get(pubkeys[index]) ?? 0n;
      perDeposit[index] = existenceChecks(
        deposit,
        index,
        kind,
        status,
        earlier,
        expected,
      );
      inInput.set(pubkeys[index], earlier + deposit.amount);
    });
  }

  // 6. The target has code.
  const target = ovm ?? contracts.batchDeposit;
  let code;
  try {
    code = await getCodeKind(ctx.publicClient, target);
  } catch (cause) {
    throw chainReadFailed(`the code at ${target}`, cause);
  }
  if (code !== 'contract') {
    throw contractNotAvailable(
      target,
      ovm !== null ? 'The OVM' : 'The batch deposit contract',
    );
  }

  if (ovm !== null) {
    return deposits.map((deposit, i) =>
      prepared(ctx, 'deposit', {
        to: ovm,
        data: encodeFunctionData({
          abi: ovmAbi,
          functionName: 'deposit',
          args: [
            pubkeys[i],
            deposit.withdrawalCredentials,
            deposit.signature,
            deposit.depositDataRoot,
          ],
        }),
        value: deposit.amount,
        checks: [...checks, ...perDeposit[i]],
        preview: { pubkeys: [pubkeys[i]], total: deposit.amount, kind },
        ...(blockNumber !== undefined ? { blockNumber } : {}),
      }),
    );
  }
  const result: Array<Prepared<'deposit'>> = [];
  for (let i = 0; i < deposits.length; i += BATCH_DEPOSIT_SIZE) {
    const batch = deposits.slice(i, i + BATCH_DEPOSIT_SIZE);
    const total = sum(batch.map(d => d.amount));
    result.push(
      prepared(ctx, 'deposit', {
        to: contracts.batchDeposit,
        data: encodeFunctionData({
          abi: batchDepositAbi,
          functionName: 'batchDeposit',
          args: [
            batch.map(d => ({
              pubKey: d.pubkey,
              withdrawalCredentials: d.withdrawalCredentials,
              signature: d.signature,
              amount: d.amount,
            })),
          ],
        }),
        value: total,
        checks: [
          ...checks,
          ...perDeposit.slice(i, i + BATCH_DEPOSIT_SIZE).flat(),
        ],
        preview: {
          pubkeys: pubkeys.slice(i, i + BATCH_DEPOSIT_SIZE),
          total,
          kind,
        },
      }),
    );
  }
  return result;
};
