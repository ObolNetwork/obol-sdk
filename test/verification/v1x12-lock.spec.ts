// A complete v1.12.0 lock made with `charon create cluster` (charon
// v2.0.0-rc7, Hoodi, 4 nodes, 2 validators, two builders) passes the SDK's
// full lock verification: hashes, BLS deposit and builder registration
// signatures, signature aggregate and node signatures.
import { readFileSync } from 'fs';
import { jest } from '@jest/globals';
import { validateClusterLock } from '../../src/services.js';
import type { ClusterLock } from '../../src/types.js';

const lock = JSON.parse(
  readFileSync(
    `${process.cwd()}/test/fixtures/charon/create-cluster-lock-v1_12_0.json`,
    'utf8',
  ),
) as ClusterLock;

jest.setTimeout(60000);

describe('v1.12.0 charon create cluster lock', () => {
  it('is valid', async () => {
    expect(lock.cluster_definition.version).toBe('v1.12.0');
    expect(lock.cluster_definition.builders).toHaveLength(2);
    expect(await validateClusterLock(lock)).toBe(true);
  });

  it('is invalid once a builder URL changes', async () => {
    const tampered = structuredClone(lock);
    tampered.cluster_definition.builders = [
      { url: 'https://relay-c.example' },
      ...(tampered.cluster_definition.builders ?? []).slice(1),
    ];
    expect(await validateClusterLock(tampered)).toBe(false);
  });

  it('is invalid once the builders are dropped', async () => {
    const tampered = structuredClone(lock);
    delete tampered.cluster_definition.builders;
    expect(await validateClusterLock(tampered)).toBe(false);
  });
});
