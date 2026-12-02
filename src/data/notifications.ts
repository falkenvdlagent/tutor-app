import { randomUUID } from "node:crypto";
import type { Database } from "../db/database.js";

export async function createNotification(
  db: Database,
  teacherPhone: string,
  enquiryId: string,
): Promise<{ id: string; status: "pending" | "sent" }> {
  const result = await db.query<{ id: string; status: "pending" | "sent" }>(
    `insert into teacher_notification (id, teacher_phone, enquiry_id)
     values ($1, $2, $3)
     on conflict (teacher_phone, enquiry_id) do update set teacher_phone = excluded.teacher_phone
     returning id, status`,
    [randomUUID(), teacherPhone, enquiryId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error("teacher notification was not created");
  }
  return row;
}
