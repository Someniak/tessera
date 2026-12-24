import {
  HlcClock,
  compareHlc,
  compareStamped,
  createHlcClock,
  formatHlc,
  receiveHlc,
  tickHlc,
} from '../../../lib/sync/hlc.ts';
import { sha256Hex, sha256Text } from '../../../lib/sync/sha256.ts';
import {
  makeLayerFileName,
  parseLayerFileName,
  classifySyncFileName,
  isJunkSyncFileName,
} from '../../../lib/sync/format.ts';
import { makeDevice } from './helpers.ts';

describe('SHA-256 and canonical serialization primitives', () => {
  it('matches standard SHA-256 test vectors', () => {
    expect(sha256Text('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(sha256Text('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(sha256Text('hello world')).toBe(
      'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
    );
    expect(sha256Hex(new Uint8Array([0, 1, 2, 255]))).toHaveLength(64);
  });
});

describe('Hybrid Logical Clock', () => {
  it('is strictly monotonic across forward and backward physical clock jumps', () => {
    let now = 5_000;
    const clock = createHlcClock({ deviceId: 'device-a', now: () => now });
    const first = clock.tick();
    expect(first).toEqual({ wall: 5_000, counter: 0, deviceId: 'device-a' });

    now = 4_000; // clock jumps backwards
    const backwards = clock.tick();
    expect(backwards).toEqual({ wall: 5_000, counter: 1, deviceId: 'device-a' });

    now = 5_000; // same physical time
    const same = clock.tick();
    expect(same).toEqual({ wall: 5_000, counter: 2, deviceId: 'device-a' });

    now = 9_000; // clock jumps forwards
    const forward = clock.tick();
    expect(forward).toEqual({ wall: 9_000, counter: 0, deviceId: 'device-a' });

    now = 1_000; // far backwards again
    const farBack = clock.tick();
    expect(farBack).toEqual({ wall: 9_000, counter: 1, deviceId: 'device-a' });

    expect(compareHlc(first, backwards)).toBeLessThan(0);
    expect(compareHlc(backwards, same)).toBeLessThan(0);
    expect(compareHlc(same, forward)).toBeLessThan(0);
    expect(compareHlc(forward, farBack)).toBeLessThan(0);
  });

  it('advances past remote clocks and never moves backwards when receiving', () => {
    const local = { wall: 1_000, counter: 2, deviceId: 'local' };
    const remoteAhead = { wall: 5_000, counter: 7, deviceId: 'remote' };
    const received = receiveHlc(local, remoteAhead, 1_500, 'local');
    expect(received).toEqual({ wall: 5_000, counter: 8, deviceId: 'local' });
    expect(compareHlc(received, remoteAhead)).toBeGreaterThan(0);
    expect(compareHlc(received, local)).toBeGreaterThan(0);

    const remoteOlder = { wall: 500, counter: 99, deviceId: 'remote' };
    const stillMonotonic = receiveHlc(local, remoteOlder, 1_000, 'local');
    expect(stillMonotonic).toEqual({ wall: 1_000, counter: 3, deviceId: 'local' });

    const noLocal = receiveHlc(undefined, remoteAhead, 6_000, 'fresh');
    expect(noLocal).toEqual({ wall: 6_000, counter: 0, deviceId: 'fresh' });
  });

  it('tie-breaks identical timestamps deterministically by device id', () => {
    const a = tickHlc(undefined, 2_000, 'alpha');
    const b = tickHlc(undefined, 2_000, 'beta');
    expect(compareHlc(a, b)).toBeLessThan(0);
    expect(compareHlc(b, a)).toBeGreaterThan(0);
    expect(compareHlc(a, { ...a })).toBe(0);

    const left = { hlc: a, opId: 'op-1', value: 'x' };
    const right = { hlc: a, opId: 'op-1', value: 'y' };
    expect(compareStamped(left, right)).toBeLessThan(0);
    expect(compareStamped(right, left)).toBeGreaterThan(0);
  });

  it('formats sortable HLC strings and stamps unique op ids from an emitter', () => {
    expect(
      formatHlc({ wall: 2, counter: 1, deviceId: 'a' }) <
        formatHlc({ wall: 10, counter: 0, deviceId: 'a' }),
    ).toBe(true);

    let now = 10;
    const clock = new HlcClock({ deviceId: 'd', now: () => now });
    const first = clock.tick();
    now = 9;
    const second = clock.tick();
    expect(compareHlc(first, second)).toBeLessThan(0);
    clock.observe({ wall: 100, counter: 3, deviceId: 'other' });
    const third = clock.tick();
    expect(third.wall).toBe(100);
    expect(third.counter).toBeGreaterThan(3);

    const device = makeDevice('device-a', { now: 500 });
    const layer1 = device.emit('library.create', { libraryId: 'lib', name: 'L' });
    const layer2 = device.emit('library.rename', { libraryId: 'lib', name: 'L2' });
    expect(layer1.ops[0]!.id).not.toBe(layer2.ops[0]!.id);
    expect(layer2.ops[0]!.seq).toBeGreaterThan(layer1.ops[0]!.seq);
    expect(compareHlc(layer1.hlc, layer2.hlc)).toBeLessThan(0);
  });
});

describe('Layer file naming', () => {
  it('round-trips sortable file names and ignores junk/conflict copies', () => {
    const hlc = { wall: 1_700_000_000_000, counter: 12, deviceId: 'device-a' };
    const name = makeLayerFileName({ hlc, deviceId: 'device-a', seq: 7 });
    expect(name).toBe('001700000000000-0000000c-device-a-00000007.json');
    expect(parseLayerFileName(name)).toEqual({
      wall: 1_700_000_000_000,
      counter: 12,
      deviceId: 'device-a',
      seq: 7,
    });
    expect(classifySyncFileName(name)).toBe('layer');

    for (const junk of [
      '.DS_Store',
      '~$report.pptx',
      `${name}.tmp`,
      'layer.lock',
      'layer.partial',
      `${name.replace('.json', '')} (conflict copy).json`,
      `${name.replace('.json', '')} (1).json`,
      'notes.txt',
    ]) {
      expect(isJunkSyncFileName(junk) || parseLayerFileName(junk) === undefined).toBe(true);
      expect(parseLayerFileName(junk)).toBeUndefined();
    }
    expect(isJunkSyncFileName(`${name}.tmp`)).toBe(true);
    expect(isJunkSyncFileName(`${name.replace('.json', '')} (conflict copy).json`)).toBe(true);
  });
});
