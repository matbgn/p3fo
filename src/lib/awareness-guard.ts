/**
 * Server-side structural guard for y-websocket awareness frames.
 *
 * Awareness state is peer-controlled and y-websocket retains one state per
 * client id in memory and rebroadcasts it to every viewer. A connection may
 * legitimately publish only its own single client id, so rejecting updates
 * that carry multiple client ids (or malformed lengths) bounds retained
 * presence per connection and prevents one connection from claiming many ids.
 */
export interface SingleClientAwarenessUpdate {
  clientId: number;
  stateBytes: number;
}

const AWARENESS_MESSAGE_TYPE = 1;
const VAR_UINT_MAX_BYTES = 8;

function readVarUint(
  bytes: Uint8Array,
  offset: number,
): { value: number; next: number } | null {
  let value = 0;
  let multiplier = 1;
  let position = offset;
  while (position < bytes.length) {
    const byte = bytes[position++];
    value += (byte & 0x7f) * multiplier;
    if (byte < 0x80) {
      if (!Number.isSafeInteger(value)) return null;
      return { value, next: position };
    }
    multiplier *= 128;
    if (position - offset >= VAR_UINT_MAX_BYTES || value > Number.MAX_SAFE_INTEGER) {
      return null;
    }
  }
  return null;
}

/**
 * Parse an awareness frame and return its single client id and serialized
 * state size. Returns null for malformed frames or frames carrying anything
 * other than exactly one client state.
 */
export function parseSingleClientAwarenessFrame(
  frame: Uint8Array,
): SingleClientAwarenessUpdate | null {
  if (frame.length < 4 || frame[0] !== AWARENESS_MESSAGE_TYPE) return null;

  const updateLength = readVarUint(frame, 1);
  if (!updateLength) return null;
  const updateStart = updateLength.next;
  const updateEnd = updateStart + updateLength.value;
  // The decoder's array view must stay inside the frame.
  if (updateLength.value <= 0 || updateEnd > frame.length) return null;

  const clientCount = readVarUint(frame, updateStart);
  if (!clientCount || clientCount.value !== 1) return null;
  if (clientCount.next > updateEnd) return null;

  const clientId = readVarUint(frame, clientCount.next);
  if (!clientId || clientId.next > updateEnd) return null;

  const clock = readVarUint(frame, clientId.next);
  if (!clock || clock.next > updateEnd) return null;

  const stateLength = readVarUint(frame, clock.next);
  if (!stateLength || stateLength.next > updateEnd) return null;
  if (stateLength.value < 0) return null;
  const stateEnd = stateLength.next + stateLength.value;
  if (stateEnd > updateEnd) return null;

  return { clientId: clientId.value, stateBytes: stateLength.value };
}
