// Admin broadcasts (Admin → Notifications → all members) run in the background: Nginx gives up after 60 s and a few
// thousand members take longer (17 Dec 2026: 4,704 members took ~100 s and the admin saw a 504 although everyone got
// it). One at a time in this process (PM2 runs a single fork process, like the other in-process state).
import { notifyMany } from "@/lib/notify";

const BROADCAST_BATCH = 25;
/** The same title + text to the same country within this window is refused: a retry after an error never sends twice */
export const DUPLICATE_SEND_MINUTES = 30;

interface InFlight {
  title: string;
  total: number;
  startedAt: number;
}

let inFlight: InFlight | null = null;

/** The broadcast still being sent, if any */
export function broadcastInFlight(): InFlight | null {
  return inFlight;
}

/** Test hook */
export function resetBroadcastState() {
  inFlight = null;
}

/** Claims the slot and sends in batches; resolves when every batch was tried (a failed batch never stops the rest) */
export function startBroadcast(userIds: string[], input: Parameters<typeof notifyMany>[1], label: string): Promise<void> {
  inFlight = { title: input.title, total: userIds.length, startedAt: Date.now() };
  return run(userIds, input, label);
}

async function run(userIds: string[], input: Parameters<typeof notifyMany>[1], label: string) {
  const startedAt = Date.now();
  let failed = 0;
  try {
    for (let i = 0; i < userIds.length; i += BROADCAST_BATCH) {
      const batch = userIds.slice(i, i + BROADCAST_BATCH);
      try {
        await notifyMany(batch, input);
      } catch (error) {
        failed += batch.length;
        console.error(`[admin-broadcast] batch failed (${label}):`, error);
      }
    }
  } finally {
    inFlight = null;
    const secs = Math.round((Date.now() - startedAt) / 1000);
    console.log(`[admin-broadcast] done ${label}: ${userIds.length - failed}/${userIds.length} in ${secs}s`);
  }
}
