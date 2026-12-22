/**
 * A complete v1.12.0 lock made with `charon create cluster` (Charon
 * v2.0.0-rc7, Hoodi, 4 nodes, 2 validators, two builders) passes full lock
 * verification: hashes, share binding, BLS deposit and builder registration
 * signatures, signature aggregate and node signatures.
 */
import { readFileSync } from 'node:fs';
import { jest } from '@jest/globals';
import { parseEther } from 'viem';
import { isValidLock, verifyLock } from '../../src/cluster/index.js';
import { fromLock } from '../../src/deposits/fromLock.js';

const lock = (): any =>
  JSON.parse(
    readFileSync(
      'test/fixtures/charon/create-cluster-lock-v1_12_0.json',
      'utf8',
    ),
  );

jest.setTimeout(60000);

describe('v1.12.0 charon create cluster lock', () => {
  it('is valid at the full level', async () => {
    const file = lock();
    expect(file.cluster_definition.version).toBe('v1.12.0');
    expect(file.cluster_definition.builders).toHaveLength(2);
    const result = await verifyLock(file, { level: 'full' });
    expect(result).toMatchObject({ ok: true, level: 'full', flow: 'charon' });
    expect(await isValidLock(file)).toBe(true);
  });

  it('fails hash_mismatch (config_hash) once a builder URL changes', async () => {
    const tampered = lock();
    tampered.cluster_definition.builders[0] = {
      url: 'https://relay-c.example',
    };
    expect(await verifyLock(tampered)).toMatchObject({
      ok: false,
      step: 'hash_mismatch',
      issue: 'config_hash',
    });
  });

  it('fails hash_mismatch (config_hash) once the builders are dropped', async () => {
    const tampered = lock();
    delete tampered.cluster_definition.builders;
    expect(await verifyLock(tampered)).toMatchObject({
      ok: false,
      step: 'hash_mismatch',
      issue: 'config_hash',
    });
  });

  it('gives its deposits through deposits.fromLock', async () => {
    const file = lock();
    const result = await fromLock(file, {
      chainId: 560048,
      amount: parseEther('32'),
    });
    expect(result.lockHash).toBe(file.lock_hash);
    expect(result.deposits).toHaveLength(2);
  });

  it('reports a v1.13.0 lock as version_unsupported', async () => {
    const newer = lock();
    newer.cluster_definition.version = 'v1.13.0';
    expect(await verifyLock(newer)).toMatchObject({
      ok: false,
      step: 'hash_mismatch',
      issue: 'version_unsupported',
    });
  });

  it('fails hash_mismatch (ssz_limit_exceeded) with more than 32 builders', async () => {
    const tampered = lock();
    tampered.cluster_definition.builders = Array.from(
      { length: 33 },
      (_, i) => ({ url: `https://relay-${i}.example` }),
    );
    expect(await verifyLock(tampered)).toMatchObject({
      ok: false,
      step: 'hash_mismatch',
      issue: 'ssz_limit_exceeded',
    });
  });
});
