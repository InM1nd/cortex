import type {
  AttachmentStatus,
  CaptureKind,
  CaptureSource,
  CaptureStatus,
  LinkCreator,
  LinkKind,
  NoteOrigin,
  NoteReuseStatus,
  NoteSource,
  NoteStatus,
  NoteType,
  PromotionStatus,
  SecretAction,
  SecretKind,
  TriageEffort,
  TriageProvider,
  TriageResult,
} from "./schemas.ts";

// Hand-maintained mirror of supabase/migrations/0001_init.sql in the `supabase gen types` shape.
// `type` aliases, not interfaces: supabase-js constrains these with index-signature records.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Timestamp = string;
/** pgvector text form, e.g. `[0.1,0.2,...]`; see `toPgVector`. */
type PgVector = string;

type ProjectsRow = {
  owner_id: string;
  key: string;
  aliases: string[];
  title: string;
  summary: string | null;
  stack: string[];
  tabula_entry_path: string | null;
  created_at: Timestamp;
  updated_at: Timestamp;
};

type TandemEnvironmentsRow = {
  owner_id: string;
  environment_key: string;
  label: string | null;
  last_seen: Timestamp | null;
};

type ProjectEnvironmentsRow = {
  owner_id: string;
  project_key: string;
  environment_key: string;
  last_seen: Timestamp | null;
};

type CapturesRow = {
  id: string;
  owner_id: string;
  client_id: string;
  source: CaptureSource;
  kind: CaptureKind;
  raw_text: string | null;
  audio_path: string | null;
  transcript: string | null;
  status: CaptureStatus;
  proposal: TriageResult | null;
  error: string | null;
  retry_count: number;
  created_at: Timestamp;
  updated_at: Timestamp;
};

type NotesRow = {
  id: string;
  owner_id: string;
  project_key: string | null;
  slug: string;
  type: NoteType;
  title: string;
  summary: string;
  body_md: string;
  tags: string[];
  status: NoteStatus;
  reuse_status: NoteReuseStatus | null;
  origin: NoteOrigin;
  capture_id: string | null;
  source: NoteSource;
  stale: boolean;
  dedupe_key: string | null;
  content_hash: string | null;
  token_estimate: number;
  version: number;
  fts: unknown;
  embedding: PgVector | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  deleted_at: Timestamp | null;
};

type AttachmentsRow = {
  id: string;
  owner_id: string;
  note_id: string | null;
  capture_id: string | null;
  storage_path: string;
  filename: string;
  mime: string;
  bytes: number;
  sha256: string | null;
  summary: string | null;
  extracted_text: string | null;
  status: AttachmentStatus;
  error: string | null;
  fts: unknown;
  embedding: PgVector | null;
  created_at: Timestamp;
  updated_at: Timestamp;
};

type LinksRow = {
  owner_id: string;
  from_id: string;
  to_id: string;
  kind: LinkKind;
  created_by: LinkCreator;
  confirmed: boolean;
  reason: string | null;
  created_at: Timestamp;
};

type PromotionsRow = {
  id: string;
  owner_id: string;
  note_id: string;
  environment_key: string;
  project_key: string | null;
  status: PromotionStatus;
  card_id: string | null;
  card_status: string | null;
  error: string | null;
  created_at: Timestamp;
  claimed_at: Timestamp | null;
  completed_at: Timestamp | null;
  updated_at: Timestamp;
};

type SettingsRow = {
  owner_id: string;
  triage_provider: TriageProvider;
  triage_model: string;
  triage_effort: TriageEffort;
  transcribe_model: string;
  embed_model: string;
  audio_retention_days: number;
  multi_speaker: boolean;
  updated_at: Timestamp;
};

type SecretVaultsRow = {
  owner_id: string;
  key_check: string;
  nonce: string;
  crypto_version: number;
  created_at: Timestamp;
};

type SecretsRow = {
  id: string;
  owner_id: string;
  name: string;
  project_key: string | null;
  kind: SecretKind;
  description: string;
  filename: string | null;
  env_names: string[];
  ciphertext: string;
  nonce: string;
  crypto_version: number;
  agent_access: boolean;
  created_at: Timestamp;
  updated_at: Timestamp;
};

type SecretAccessLogRow = {
  id: number;
  owner_id: string;
  secret_id: string;
  secret_name: string;
  action: SecretAction;
  client: string;
  created_at: Timestamp;
};

type InternalConfigRow = { key: string; value: string };

type StorageCleanupRow = {
  id: number;
  owner_id: string;
  bucket: string;
  path: string;
  created_at: Timestamp;
};

type Optionalize<Row, Optional extends keyof Row, Generated extends keyof Row = never> = Omit<
  Row,
  Optional | Generated
> & { [K in Optional]?: Row[K] } & { [K in Generated]?: never };

type Updates<Row, Generated extends keyof Row = never> = {
  [K in Exclude<keyof Row, Generated>]?: Row[K];
} & { [K in Generated]?: never };

type FK<Name extends string, Columns extends string[], Ref extends string, RefColumns extends string[]> = {
  foreignKeyName: Name;
  columns: Columns;
  isOneToOne: false;
  referencedRelation: Ref;
  referencedColumns: RefColumns;
};

type Table<Row, Insert, Update, Relationships extends unknown[] = []> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: Relationships;
};

export type Database = {
  __InternalSupabase: { PostgrestVersion: "12" };
  public: {
    Tables: {
      projects: Table<
        ProjectsRow,
        Optionalize<
          ProjectsRow,
          "owner_id" | "aliases" | "summary" | "stack" | "tabula_entry_path" | "created_at" | "updated_at"
        >,
        Updates<ProjectsRow>
      >;
      tandem_environments: Table<
        TandemEnvironmentsRow,
        Optionalize<TandemEnvironmentsRow, "owner_id" | "label" | "last_seen">,
        Updates<TandemEnvironmentsRow>
      >;
      project_environments: Table<
        ProjectEnvironmentsRow,
        Optionalize<ProjectEnvironmentsRow, "owner_id" | "last_seen">,
        Updates<ProjectEnvironmentsRow>,
        [
          FK<"project_environments_owner_id_project_key_fkey", ["owner_id", "project_key"], "projects", ["owner_id", "key"]>,
          FK<
            "project_environments_owner_id_environment_key_fkey",
            ["owner_id", "environment_key"],
            "tandem_environments",
            ["owner_id", "environment_key"]
          >,
        ]
      >;
      captures: Table<
        CapturesRow,
        Optionalize<
          CapturesRow,
          | "id"
          | "owner_id"
          | "raw_text"
          | "audio_path"
          | "transcript"
          | "status"
          | "proposal"
          | "error"
          | "retry_count"
          | "created_at"
          | "updated_at"
        >,
        Updates<CapturesRow>
      >;
      notes: Table<
        NotesRow,
        Optionalize<
          NotesRow,
          | "id"
          | "owner_id"
          | "project_key"
          | "summary"
          | "body_md"
          | "tags"
          | "status"
          | "reuse_status"
          | "origin"
          | "capture_id"
          | "source"
          | "stale"
          | "dedupe_key"
          | "content_hash"
          | "version"
          | "embedding"
          | "created_at"
          | "updated_at"
          | "deleted_at",
          "token_estimate" | "fts"
        >,
        Updates<NotesRow, "token_estimate" | "fts">,
        [
          FK<"notes_project_fk", ["owner_id", "project_key"], "projects", ["owner_id", "key"]>,
          FK<"notes_capture_fk", ["owner_id", "capture_id"], "captures", ["owner_id", "id"]>,
        ]
      >;
      attachments: Table<
        AttachmentsRow,
        Optionalize<
          AttachmentsRow,
          | "id"
          | "owner_id"
          | "note_id"
          | "capture_id"
          | "sha256"
          | "summary"
          | "extracted_text"
          | "status"
          | "error"
          | "embedding"
          | "created_at"
          | "updated_at",
          "fts"
        >,
        Updates<AttachmentsRow, "fts">,
        [
          FK<"attachments_note_fk", ["owner_id", "note_id"], "notes", ["owner_id", "id"]>,
          FK<"attachments_capture_fk", ["owner_id", "capture_id"], "captures", ["owner_id", "id"]>,
        ]
      >;
      links: Table<
        LinksRow,
        Optionalize<LinksRow, "owner_id" | "created_by" | "confirmed" | "reason" | "created_at">,
        Updates<LinksRow>,
        [
          FK<"links_from_fk", ["owner_id", "from_id"], "notes", ["owner_id", "id"]>,
          FK<"links_to_fk", ["owner_id", "to_id"], "notes", ["owner_id", "id"]>,
        ]
      >;
      promotions: Table<
        PromotionsRow,
        Optionalize<
          PromotionsRow,
          | "id"
          | "owner_id"
          | "project_key"
          | "status"
          | "card_id"
          | "card_status"
          | "error"
          | "created_at"
          | "claimed_at"
          | "completed_at"
          | "updated_at"
        >,
        Updates<PromotionsRow>,
        [
          FK<"promotions_note_fk", ["owner_id", "note_id"], "notes", ["owner_id", "id"]>,
          FK<
            "promotions_environment_fk",
            ["owner_id", "environment_key"],
            "tandem_environments",
            ["owner_id", "environment_key"]
          >,
          FK<"promotions_project_fk", ["owner_id", "project_key"], "projects", ["owner_id", "key"]>,
        ]
      >;
      settings: Table<
        SettingsRow,
        Optionalize<
          SettingsRow,
          | "owner_id"
          | "triage_provider"
          | "triage_model"
          | "triage_effort"
          | "transcribe_model"
          | "embed_model"
          | "audio_retention_days"
          | "multi_speaker"
          | "updated_at"
        >,
        Updates<SettingsRow>
      >;
      // Clients hold no UPDATE grant on the vault row and the log, and cannot choose the log's owner or time.
      secret_vaults: Table<
        SecretVaultsRow,
        Optionalize<SecretVaultsRow, "owner_id" | "created_at">,
        Updates<SecretVaultsRow, keyof SecretVaultsRow>
      >;
      secrets: Table<
        SecretsRow,
        Optionalize<
          SecretsRow,
          | "owner_id"
          | "project_key"
          | "description"
          | "filename"
          | "env_names"
          | "agent_access"
          | "created_at"
          | "updated_at"
        >,
        Updates<SecretsRow, "id" | "owner_id">,
        [FK<"secrets_project_fk", ["owner_id", "project_key"], "projects", ["owner_id", "key"]>]
      >;
      secret_access_log: Table<
        SecretAccessLogRow,
        Optionalize<SecretAccessLogRow, never, "id" | "owner_id" | "created_at">,
        Updates<SecretAccessLogRow, keyof SecretAccessLogRow>
      >;
      cortex_internal_config: Table<InternalConfigRow, InternalConfigRow, Updates<InternalConfigRow>>;
      cortex_storage_cleanup: Table<
        StorageCleanupRow,
        Optionalize<StorageCleanupRow, "created_at", "id">,
        Updates<StorageCleanupRow, "id">
      >;
    };
    Views: { [_ in never]: never };
    Functions: {
      ensure_user_defaults: {
        Args: Record<PropertyKey, never>;
        Returns: undefined;
      };
      cortex_delete_notes_forever: {
        Args: { p_ids: string[] };
        Returns: number;
      };
      search_notes: {
        Args: {
          p_query: string;
          p_embedding?: PgVector | null;
          p_project_key?: string | null;
          p_include_shared?: boolean;
          p_types?: NoteType[] | null;
          p_statuses?: NoteStatus[] | null;
          p_limit?: number;
          p_owner_id?: string | null;
        };
        Returns: {
          id: string;
          project_key: string | null;
          slug: string;
          type: NoteType;
          title: string;
          summary: string;
          status: NoteStatus;
          stale: boolean;
          token_estimate: number;
          tags: string[];
          score: number;
          updated_at: Timestamp;
        }[];
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

type PublicSchema = Database["public"];
export type Tables<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Row"];
export type TablesInsert<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Insert"];
export type TablesUpdate<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Update"];

export function toPgVector(values: readonly number[]): PgVector {
  return `[${values.join(",")}]`;
}
