/**
 * Cards in a chat reply are JSON inside [[CARD:{...}]]. The model used to type the time-slot card
 * itself: about five seconds of output per reply, and one bracket out of place put the raw JSON on
 * the customer's screen. Now the server builds that card from the availability it already holds:
 * the model writes [[SLOTS]] (or still types a card, which is thrown away), and `cardFilter`
 * swaps in the real one while the reply streams. Every other card is re-serialised on the way
 * through, so the app only ever receives JSON that parses; a card beyond repair is dropped.
 */

export interface SlotsCard {
  type: 'staff_with_slots';
  items: { type: 'staff_card'; id: string; name: string; image_url: string | null; available_slots_count: number; slots: { time: string; iso: string; staff_name: string }[] }[];
  anyone_slots: { time: string; iso: string; staff_name: string }[];
}

/** One free time as check_availability reports it: per staff member, or a venue time for tables and events. */
export interface FreeSlot { time?: string; iso?: string; local_time?: string; staff_id?: string; staff_name?: string }

const ISO_LIKE = /^\d{4}-\d{2}-\d{2}T/;
const isoOf = (s: FreeSlot): string => (s.iso ?? (s.time && ISO_LIKE.test(s.time) ? s.time : '')) || '';
const labelOf = (s: FreeSlot): string => s.local_time ?? (s.time && !ISO_LIKE.test(s.time) ? s.time : '');

/** The staff-and-times card for every free slot of the day. Null when the slots carry no staff (tables, events). */
export function slotsCard(slots: FreeSlot[], images: Map<string, string | null> = new Map()): SlotsCard | null {
  const byStaff = new Map<string, SlotsCard['items'][number]>();
  const seen = new Set<string>();
  for (const s of slots) {
    const iso = isoOf(s);
    const time = labelOf(s);
    if (!s.staff_id || !iso || !time || seen.has(`${s.staff_id}|${iso}`)) continue;
    seen.add(`${s.staff_id}|${iso}`);
    const name = s.staff_name ?? 'Staff';
    const item = byStaff.get(s.staff_id) ?? { type: 'staff_card' as const, id: s.staff_id, name, image_url: images.get(s.staff_id) ?? null, available_slots_count: 0, slots: [] };
    item.slots.push({ time, iso, staff_name: name });
    item.available_slots_count = item.slots.length;
    byStaff.set(s.staff_id, item);
  }
  if (byStaff.size === 0) return null;
  const items = [...byStaff.values()];
  for (const item of items) item.slots.sort((a, b) => a.iso.localeCompare(b.iso));
  const anyone = new Map<string, SlotsCard['anyone_slots'][number]>();
  for (const slot of items.flatMap((i) => i.slots).sort((a, b) => a.iso.localeCompare(b.iso))) {
    if (!anyone.has(slot.iso)) anyone.set(slot.iso, slot);
  }
  return { type: 'staff_with_slots', items, anyone_slots: [...anyone.values()] };
}

/** Time buttons for slots that have no staff (a table's open-hour times, an event's seatings). */
export function slotButtons(slots: FreeSlot[], max = 8): string {
  const labels: string[] = [];
  for (const s of slots) {
    const label = labelOf(s);
    if (label && !labels.includes(label)) labels.push(label);
    if (labels.length >= max) break;
  }
  return labels.map((l) => `[[button:${l}]]`).join(' ');
}

// ── Reading a card the model wrote ──────────────────────────────────────────

/** Index just past the JSON value that starts at `from`, or -1 while it is still open. */
function jsonEnd(text: string, from: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth <= 0) return i + 1;
    }
  }
  return -1;
}

/** Parse card JSON, closing what the model left open. Null when it cannot be read. */
export function readCard(raw: string): Record<string, unknown> | null {
  const attempt = (text: string): Record<string, unknown> | null => {
    try {
      const value = JSON.parse(text) as unknown;
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const text = raw.trim();
  const direct = attempt(text);
  if (direct) return direct;

  // Unterminated: close the open string, arrays and objects in the order they were opened.
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const c of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') open.push('}');
    else if (c === '[') open.push(']');
    else if (c === '}' || c === ']') open.pop();
  }
  if (open.length === 0 && !inString) return null;
  return attempt(`${text.replace(/,\s*$/, '')}${inString ? '"' : ''}${open.reverse().join('')}`);
}

const OPEN = '[[card:';
const MARK = '[[slots]]';
const SLOTS_TYPE = /^\[\[card:\s*\{\s*"type"\s*:\s*"staff_with_slots"/i;

export interface CardSource {
  /** The server's own slots card for this reply, when availability was checked. */
  slots: () => SlotsCard | null;
  /** Time buttons when the slots have no staff. */
  buttons: () => string;
}

/** Streaming filter: feed it text as it arrives; it returns what may be sent on. */
export function cardFilter(source: CardSource) {
  let buffer = '';
  let slotsSent = false;     // the server's card is already in this reply
  let replacing = false;     // the model is still typing a slots card we have already replaced

  const slotsOut = (): string => {
    if (slotsSent) return '';
    const card = source.slots();
    if (card) { slotsSent = true; return `[[CARD:${JSON.stringify(card)}]]`; }
    const buttons = source.buttons();
    if (buttons) slotsSent = true;
    return buttons;
  };

  const drain = (final: boolean): string => {
    let out = '';
    for (;;) {
      const start = buffer.indexOf('[[');
      if (start < 0) {
        const keep = !final && buffer.endsWith('[') ? 1 : 0;
        out += buffer.slice(0, buffer.length - keep);
        buffer = buffer.slice(buffer.length - keep);
        return out;
      }
      out += buffer.slice(0, start);
      buffer = buffer.slice(start);
      const lower = buffer.slice(0, 12).toLowerCase();

      if (lower.startsWith(MARK)) {
        out += slotsOut();
        buffer = buffer.slice(MARK.length);
        continue;
      }
      if (lower.startsWith(OPEN)) {
        const isSlots = SLOTS_TYPE.test(buffer);
        const brace = buffer.indexOf('{');
        let end = brace >= 0 ? jsonEnd(buffer, brace) : -1;
        let stop = end;
        if (end >= 0) {
          // Take the closing brackets too, and any stray ones the model added after the JSON.
          while (stop < buffer.length && (buffer[stop] === ']' || buffer[stop] === '}')) stop++;
          if (!final && stop === buffer.length && stop - end < 2) end = -1; // "]]" may still be on its way
        }
        if (end < 0 && !final) {
          // Still being typed. A slots card can be answered at once; the rest of it is discarded as it arrives.
          if (isSlots && !replacing && !slotsSent && source.slots()) { out += slotsOut(); replacing = true; }
          return out;
        }
        const raw = brace >= 0 ? buffer.slice(brace, end >= 0 ? end : buffer.length) : '';
        buffer = end >= 0 ? buffer.slice(stop) : '';
        if (replacing) { replacing = false; continue; }
        const card = readCard(raw);
        if (isSlots || card?.type === 'staff_with_slots') {
          const own = slotsOut();
          if (own) out += own;
          else if (!slotsSent && card) out += `[[CARD:${JSON.stringify(card)}]]`;
        } else if (card) {
          out += `[[CARD:${JSON.stringify(card)}]]`;
        }
        continue;
      }
      // "[[" that may still become a marker: wait for more. Anything else (a button, a link) passes.
      if (!final && buffer.length < 12 && (MARK.startsWith(lower) || OPEN.startsWith(lower))) return out;
      out += '[[';
      buffer = buffer.slice(2);
    }
  };

  return {
    push(piece: string): string {
      buffer += piece;
      return drain(false);
    },
    flush(): string {
      return drain(true);
    },
  };
}
