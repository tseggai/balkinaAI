import { AppState } from 'react-native';

/**
 * Picks up a chat answer whose connection was lost. iOS cuts the stream when the app goes to the
 * background, but the server finishes the answer and stores it, so on return the app asks for it
 * instead of showing a connection error.
 */
export type Recovered =
  | { status: 'done'; text: string; toolData: { tool: string; data: Record<string, unknown> } | null }
  /** The message never reached the server: sending it again is safe. */
  | { status: 'not_received' }
  /** The server has the message but no answer came in time, or it cannot be reached. */
  | { status: 'failed' };

const ATTEMPTS = 14;
const PAUSE_MS = 2000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves once the app is in the foreground; the network is not available to it before that. */
function whenActive(): Promise<void> {
  if (AppState.currentState === 'active') return Promise.resolve();
  return new Promise((resolve) => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') { sub.remove(); resolve(); }
    });
  });
}

export async function recoverReply(opts: { apiBase: string; sessionId: string; message: string; sentAt: number }): Promise<Recovered> {
  let reached = false;
  for (let i = 0; i < ATTEMPTS; i++) {
    await whenActive();
    try {
      const res = await fetch(`${opts.apiBase}/api/chat/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: opts.sessionId, message: opts.message, sentAt: opts.sentAt }),
      });
      if (res.ok) {
        reached = true;
        const data = (await res.json()) as { status?: string; text?: string; toolData?: { tool: string; data: Record<string, unknown> } | null };
        if (data.status === 'done' && data.text) return { status: 'done', text: data.text, toolData: data.toolData ?? null };
        // The message can still be on its way in the first seconds; only a later "not received" is final.
        if (data.status === 'not_received' && i >= 2) return { status: 'not_received' };
      } else if (res.status === 404) {
        return { status: 'failed' };   // a server without this endpoint
      }
    } catch { /* still offline: try again */ }
    await pause(PAUSE_MS);
  }
  return reached ? { status: 'failed' } : { status: 'not_received' };
}
