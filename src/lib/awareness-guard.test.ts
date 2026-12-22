import { describe, expect, it } from 'vitest';
import { parseSingleClientAwarenessFrame } from './awareness-guard';

function writeVarUint(value: number): number[] {
  const out: number[] = [];
  let remaining = value;
  while (remaining > 127) {
    out.push((remaining % 128) | 0x80);
    remaining = Math.floor(remaining / 128);
  }
  out.push(remaining);
  return out;
}

function awarenessFrame(
  clients: Array<{ id: number; clock?: number; state?: string }>,
): Uint8Array {
  const stateEncoder = new TextEncoder();
  const update: number[] = [...writeVarUint(clients.length)];
  for (const client of clients) {
    const state = stateEncoder.encode(client.state ?? '{}');
    update.push(...writeVarUint(client.id));
    update.push(...writeVarUint(client.clock ?? 1));
    update.push(...writeVarUint(state.length), ...state);
  }
  return Uint8Array.from([1, ...writeVarUint(update.length), ...update]);
}

describe('awareness frame guard', () => {
  it('accepts a single-client awareness update', () => {
    const frame = awarenessFrame([{ id: 123456, state: '{"board":"dream"}' }]);
    expect(parseSingleClientAwarenessFrame(frame)).toEqual({
      clientId: 123456,
      stateBytes: new TextEncoder().encode('{"board":"dream"}').length,
    });
  });

  it('rejects updates carrying multiple client ids', () => {
    const frame = awarenessFrame([{ id: 1 }, { id: 2 }]);
    expect(parseSingleClientAwarenessFrame(frame)).toBeNull();
  });

  it('rejects non-awareness messages and truncated payloads', () => {
    expect(parseSingleClientAwarenessFrame(Uint8Array.from([0, 2, 0, 1]))).toBeNull();
    const frame = awarenessFrame([{ id: 7, state: '{"name":"Ada"}' }]);
    expect(parseSingleClientAwarenessFrame(frame.slice(0, frame.length - 4))).toBeNull();
  });

  it('rejects empty client lists and declared length overruns', () => {
    expect(parseSingleClientAwarenessFrame(awarenessFrame([]))).toBeNull();
    const frame = awarenessFrame([{ id: 7 }]);
    frame[1] = 0x7f; // claim a longer update payload than the frame holds
    expect(parseSingleClientAwarenessFrame(frame)).toBeNull();
  });
});
