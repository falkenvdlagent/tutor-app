import type { Database } from "./database.js";

export interface Migration {
  version: string;
  sql: string;
}

/**
 * The initial schema. Every table holds only what running the classes needs;
 * there is deliberately no column for a student's surname, school, health or
 * learning notes, and no payment data.
 */
export const migrations: readonly Migration[] = [
  {
    version: "001_initial",
    sql: `
      create table if not exists parent (
        id text primary key,
        phone text not null unique,
        name text,
        locale text not null default 'es',
        -- 'deleted' is reserved for a future tombstone; today deletion removes
        -- the row and everything that points at it.
        status text not null default 'active'
          check (status in ('active', 'left', 'archived', 'deleted')),
        opted_out_at timestamptz,
        left_at timestamptz,
        choice_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );

      create index if not exists parent_status_idx on parent (status, left_at);

      create table if not exists student (
        id text primary key,
        parent_id text not null references parent (id) on delete cascade,
        first_name text not null,
        school_year text not null,
        subjects text not null,
        created_at timestamptz not null default now()
      );

      create index if not exists student_parent_idx on student (parent_id);

      create table if not exists enquiry (
        id text primary key,
        parent_id text not null references parent (id) on delete cascade,
        student_id text not null references student (id) on delete cascade,
        status text not null default 'new' check (status in ('new', 'handled')),
        preferred_times text not null,
        handled_at timestamptz,
        handled_by text,
        -- The inbound message that created this enquiry, so a replayed
        -- delivery cannot create a second student or enquiry.
        source_message_key text,
        created_at timestamptz not null default now()
      );

      create unique index if not exists enquiry_source_message_idx
        on enquiry (source_message_key)
        where source_message_key is not null;

      create index if not exists enquiry_status_idx on enquiry (status, created_at);

      create table if not exists consent_event (
        id text primary key,
        parent_id text not null references parent (id) on delete cascade,
        purpose text not null,
        granted boolean not null,
        wording_version text not null,
        source_message_key text,
        created_at timestamptz not null default now()
      );

      create unique index if not exists consent_source_message_idx
        on consent_event (source_message_key)
        where source_message_key is not null;

      create index if not exists consent_parent_idx on consent_event (parent_id);

      create table if not exists conversation_state (
        parent_id text primary key references parent (id) on delete cascade,
        state text not null,
        data jsonb not null default '{}'::jsonb,
        updated_at timestamptz not null default now()
      );

      create table if not exists message_log (
        id text primary key,
        parent_id text references parent (id) on delete cascade,
        direction text not null check (direction in ('in', 'out')),
        contact_phone text not null,
        whatsapp_message_id text,
        kind text not null,
        text text,
        created_at timestamptz not null default now()
      );

      create index if not exists message_log_contact_idx
        on message_log (contact_phone, direction, created_at);

      create unique index if not exists message_log_inbound_message_idx
        on message_log (whatsapp_message_id)
        where whatsapp_message_id is not null;

      create table if not exists teacher_notification (
        id text primary key,
        teacher_phone text not null,
        enquiry_id text not null references enquiry (id) on delete cascade,
        status text not null default 'pending' check (status in ('pending', 'sent')),
        created_at timestamptz not null default now(),
        sent_at timestamptz,
        unique (teacher_phone, enquiry_id)
      );

      create index if not exists teacher_notification_pending_idx
        on teacher_notification (teacher_phone, status);

      -- Delivery ledger: a hash of the message id, so a re-delivered webhook
      -- stays ignored even after the family's own rows have been deleted and
      -- the id's embedded phone number is not kept.
      create table if not exists processed_message (
        message_key text primary key,
        received_at timestamptz not null default now(),
        -- Null until the handler finished; a claimed but unfinished delivery
        -- is replayed when Meta sends it again.
        processed_at timestamptz
      );
    `,
  },
];

export async function migrate(db: Database): Promise<void> {
  await db.query(
    `create table if not exists schema_migrations (
       version text primary key,
       applied_at timestamptz not null default now()
     )`,
  );

  const applied = await db.query<{ version: string }>("select version from schema_migrations");
  const done = new Set(applied.rows.map((row) => row.version));

  for (const migration of migrations) {
    if (done.has(migration.version)) continue;
    await db.exec(migration.sql);
    await db.query(
      "insert into schema_migrations (version) values ($1) on conflict (version) do nothing",
      [migration.version],
    );
  }
}
