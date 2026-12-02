import type { Database } from "../db/database.js";

export type ConversationStep =
  | "idle"
  | "awaiting_parent_name"
  | "awaiting_student_name"
  | "awaiting_school_year"
  | "awaiting_subject"
  | "awaiting_preferred_times"
  | "awaiting_consent"
  | "awaiting_leave_choice";

export interface EnrolmentDraft {
  parentName?: string;
  studentName?: string;
  schoolYear?: string;
  subject?: string;
  preferredTimes?: string;
}

export interface Conversation {
  state: ConversationStep;
  data: EnrolmentDraft;
}

export async function getConversation(db: Database, parentId: string): Promise<Conversation> {
  const result = await db.query<{ state: ConversationStep; data: EnrolmentDraft | null }>(
    "select state, data from conversation_state where parent_id = $1",
    [parentId],
  );
  const row = result.rows[0];
  if (!row) {
    return { state: "idle", data: {} };
  }
  return { state: row.state, data: row.data ?? {} };
}

export async function setConversation(
  db: Database,
  parentId: string,
  state: ConversationStep,
  data: EnrolmentDraft = {},
): Promise<void> {
  await db.query(
    `insert into conversation_state (parent_id, state, data, updated_at)
     values ($1, $2, $3::jsonb, now())
     on conflict (parent_id) do update
        set state = excluded.state, data = excluded.data, updated_at = now()`,
    [parentId, state, JSON.stringify(data)],
  );
}

export async function clearConversation(db: Database, parentId: string): Promise<void> {
  await db.query("delete from conversation_state where parent_id = $1", [parentId]);
}
