// youtube-sync Edge Function entrypoint.
//
// Ingests YouTube videos + comments for connected accounts. Invoked either by
// the pg_cron/pg_net scheduler (internal secret, full sweep) or by a signed-in
// user (manual sync of their own account / status read). See _shared/handler.ts
// for the full contract.
import { handleRequest } from "../_shared/handler.ts";

export { handleRequest };

if (import.meta.main) {
  Deno.serve((req) => handleRequest(req));
}
