// Entries being sent or changed right now. An edit or delete in the middle of a
// dispatch would leave Basecamp or SpunMeter holding what the app no longer does.
const held = new Map<number, number>();

export const isHeld = (id: number) => held.has(id);

/** Holds these entries until the returned function is called. */
export function hold(ids: number[]): () => void {
  for (const id of ids) held.set(id, (held.get(id) ?? 0) + 1);
  return () => {
    for (const id of ids.splice(0)) {
      const left = held.get(id)! - 1;
      if (left) held.set(id, left);
      else held.delete(id);
    }
  };
}
