import { supabase } from '@/lib/supabase';
import type { IngestionStatusResponse, SyncResult } from '@/types';

// Client for the `youtube-sync` Edge Function. All calls are authenticated with
// the signed-in user's Supabase session; the function enforces that a user can
// only sync/read their own workspace. No token or secret is ever handled here.
async function authedFetch(
  path: string,
  init: RequestInit = {},
): Promise<{ response: Response | null; error: string | null }> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    return { response: null, error: 'You must be signed in.' };
  }
  try {
    const response = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/youtube-sync${path}`,
      {
        ...init,
        headers: {
          Authorization: `Bearer ${data.session.access_token}`,
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
          ...(init.headers ?? {}),
        },
      },
    );
    return { response, error: null };
  } catch {
    return { response: null, error: 'Could not reach the sync service.' };
  }
}

export async function triggerYouTubeSync(): Promise<{
  result: SyncResult | null;
  error: string | null;
}> {
  const { response, error } = await authedFetch('?action=sync', { method: 'POST' });
  if (!response) return { result: null, error };

  let body: { result?: SyncResult; error?: string } = {};
  try {
    body = await response.json();
  } catch {
    return { result: null, error: 'Unexpected response from the sync service.' };
  }

  if (!response.ok) {
    return { result: null, error: body.error ?? 'The sync could not be started.' };
  }
  return { result: body.result ?? null, error: null };
}

export async function fetchIngestionStatus(): Promise<{
  data: IngestionStatusResponse | null;
  error: string | null;
}> {
  const { response, error } = await authedFetch('?action=status', { method: 'GET' });
  if (!response) return { data: null, error };

  if (!response.ok) {
    return { data: null, error: 'Could not load ingestion status.' };
  }
  try {
    return { data: (await response.json()) as IngestionStatusResponse, error: null };
  } catch {
    return { data: null, error: 'Unexpected response from the sync service.' };
  }
}
