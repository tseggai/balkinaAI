/**
 * POST /api/chat/reply
 *
 * The answer to a chat message whose connection was lost. A phone drops the stream when the app
 * goes to the background, but /api/chat keeps working and stores its answer, so the app can pick
 * it up here instead of showing a connection error.
 *
 *   done          the answer, with the business search data the stream would have carried
 *   pending       the message arrived and the answer is still being written: ask again shortly
 *   not_received  the message never arrived: it is safe to send it again
 */
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/server';
import { proposesBooking } from '@/lib/chat-text';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const Body = z.object({
  sessionId: z.string().min(1).max(200),
  message: z.string().min(1).max(4000),
  /** When the app sent the message (ms since epoch), so an older identical message is not mistaken for it. */
  sentAt: z.number().int().positive().optional(),
});

/** Clocks differ between phone and server; a message stored this long before `sentAt` still counts. */
const CLOCK_SLACK_MS = 3 * 60 * 1000;

type Row = { role: string; content: string | null; tool_calls: unknown; tool_results: unknown; created_at: string };

export async function OPTIONS() {
  return new NextResponse(null, { headers: CORS_HEADERS });
}

export async function POST(req: NextRequest) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: CORS_HEADERS });
  const { sessionId, message, sentAt } = parsed.data;

  const supabase = createAdminClient();
  const { data: session } = await supabase.from('chat_sessions').select('id').eq('session_id', sessionId).maybeSingle();
  const sessionRow = session as { id: string } | null;
  if (!sessionRow) return NextResponse.json({ status: 'not_received' }, { headers: CORS_HEADERS });

  const { data } = await supabase
    .from('chat_messages')
    .select('role, content, tool_calls, tool_results, created_at')
    .eq('session_id', sessionRow.id)
    .order('created_at', { ascending: false })
    .limit(30);
  const rows = ((data ?? []) as Row[]).reverse();

  let at = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.role === 'user') { at = i; break; }
  const asked = at >= 0 ? rows[at]! : null;
  const same = asked !== null && (asked.content ?? '').trim() === message.trim();
  const recent = asked !== null && (!sentAt || new Date(asked.created_at).getTime() >= sentAt - CLOCK_SLACK_MS);
  if (!same || !recent) return NextResponse.json({ status: 'not_received' }, { headers: CORS_HEADERS });

  const answers = rows.slice(at + 1).filter((r) => r.role === 'assistant');
  const last = answers[answers.length - 1];
  // A turn ends with an answer that calls no tool; until then the model is still working.
  if (!last || last.tool_calls) return NextResponse.json({ status: 'pending' }, { headers: CORS_HEADERS });

  const text = answers.map((r) => r.content ?? '').join('');

  // The stream carries the last business search, from which the app draws its cards.
  let businesses: Record<string, unknown> | null = null;
  for (const row of answers) {
    const calls = (row.tool_calls ?? []) as { id: string; name: string }[];
    const results = (row.tool_results ?? []) as { tool_use_id: string; content: string }[];
    for (const call of calls) {
      if (call.name !== 'find_businesses') continue;
      const result = results.find((r) => r.tool_use_id === call.id);
      if (!result) continue;
      try {
        const body = JSON.parse(result.content) as { success?: boolean; data?: { businesses?: unknown[] } };
        if (body.success && body.data?.businesses) businesses = body.data as Record<string, unknown>;
      } catch { /* a result that is not JSON carries no cards */ }
    }
  }

  return NextResponse.json(
    { status: 'done', text, toolData: businesses && !proposesBooking(text) ? { tool: 'find_businesses', data: businesses } : null },
    { headers: CORS_HEADERS },
  );
}
