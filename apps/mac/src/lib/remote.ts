import { SyncError, type SyncRemote } from "./outbox.ts";
import type { CortexClient } from "./supabase.ts";

// Data/constraint/permission classes never succeed on retry.
const PERMANENT_DB = /^(22|23|42|P0)/;
const PERMANENT_HTTP = new Set([400, 403, 404, 413, 415, 422]);

function dbError(error: { code?: string; message: string }): SyncError {
  return new SyncError(error.message, !PERMANENT_DB.test(error.code ?? ""));
}

function storageError(error: { message: string; status?: number | string | undefined; statusCode?: number | string | undefined }): SyncError {
  const status = Number(error.status ?? error.statusCode ?? 0);
  return new SyncError(error.message, !PERMANENT_HTTP.has(status));
}

export function createSupabaseRemote(getClient: () => CortexClient | null): SyncRemote {
  const client = (): CortexClient => {
    const current = getClient();
    if (!current) throw new SyncError("no connection to the server", true);
    return current;
  };

  return {
    async userId() {
      const current = getClient();
      if (!current) return null;
      // getSession refreshes an expired token; offline that fails and we get no session.
      const { data } = await current.auth.getSession();
      return data.session?.user.id ?? null;
    },
    async upload(bucket, path, bytes, contentType) {
      const { error } = await client().storage.from(bucket).upload(path, bytes, { contentType, upsert: true });
      if (error) throw storageError(error);
    },
    async upsertCapture(row) {
      const { data, error } = await client()
        .from("captures")
        .upsert(row, { onConflict: "owner_id,client_id" })
        .select("id")
        .single();
      if (error) throw dbError(error);
      return data.id;
    },
    async insertAttachment(row) {
      const { error } = await client().from("attachments").insert(row);
      if (error && error.code !== "23505") throw dbError(error);
    },
  };
}
