import { randomUUID } from "node:crypto";
import type { Database } from "../db/database.js";
import type { CreatedEnquiry, EnquirySummaryFields } from "../domain/types.js";

export interface NewEnquiry {
  parentId: string;
  parentName: string;
  studentName: string;
  schoolYear: string;
  subject: string;
  preferredTimes: string;
  privacyNoticeVersion: string;
  /** The inbound message that carried the consent, so a replay writes once. */
  sourceMessageKey: string;
}

const fieldsOf = (input: NewEnquiry): EnquirySummaryFields => ({
  parentName: input.parentName,
  studentName: input.studentName,
  schoolYear: input.schoolYear,
  subject: input.subject,
  preferredTimes: input.preferredTimes,
});

/**
 * Writes the family and its granted consent in one statement, so a crash can
 * never leave a student or enquiry without its consent record. The consent's
 * inbound message is the idempotency key: a replayed delivery returns the
 * rows it already wrote instead of adding a second family.
 */
export async function createEnquiry(db: Database, input: NewEnquiry): Promise<CreatedEnquiry> {
  const result = await db.query<{ student_id: string | null; enquiry_id: string | null; consent_id: string | null }>(
    `with absent as (
       select 1 as ready
        where not exists (select 1 from enquiry where source_message_key = $11)
     ),
     named_parent as (
       update parent set name = $2, updated_at = now() where id = $1 returning id
     ),
     new_student as (
       insert into student (id, parent_id, first_name, school_year, subjects)
       select $3, $1, $4, $5, $6 from absent
       returning id
     ),
     new_enquiry as (
       insert into enquiry (id, parent_id, student_id, preferred_times, source_message_key)
       select $7, $1, id, $8, $11 from new_student
       returning id
     ),
     new_consent as (
       insert into consent_event (id, parent_id, purpose, granted, wording_version, source_message_key)
       select $9, $1, 'enrolment', true, $10, $11 from absent
       returning id
     )
     select (select id from new_student) as student_id,
            (select id from new_enquiry) as enquiry_id,
            (select id from new_consent) as consent_id`,
    [
      input.parentId,
      input.parentName,
      randomUUID(),
      input.studentName,
      input.schoolYear,
      input.subject,
      randomUUID(),
      input.preferredTimes,
      randomUUID(),
      input.privacyNoticeVersion,
      input.sourceMessageKey,
    ],
  );

  const row = result.rows[0];
  if (row?.enquiry_id && row.student_id && row.consent_id) {
    return {
      enquiryId: row.enquiry_id,
      studentId: row.student_id,
      consentId: row.consent_id,
      fields: fieldsOf(input),
    };
  }

  const existing = await db.query<{ enquiry_id: string; student_id: string; consent_id: string }>(
    `select e.id as enquiry_id, e.student_id, c.id as consent_id
       from enquiry e
       join consent_event c
         on c.parent_id = e.parent_id
        and c.purpose = 'enrolment'
        and c.source_message_key = e.source_message_key
      where e.source_message_key = $1`,
    [input.sourceMessageKey],
  );
  const previous = existing.rows[0];
  if (!previous) {
    throw new Error("enquiry was not created");
  }

  return {
    enquiryId: previous.enquiry_id,
    studentId: previous.student_id,
    consentId: previous.consent_id,
    fields: fieldsOf(input),
  };
}

export async function recordConsentRefused(
  db: Database,
  parentId: string,
  privacyNoticeVersion: string,
  sourceMessageKey: string,
): Promise<void> {
  await db.query(
    `insert into consent_event (id, parent_id, purpose, granted, wording_version, source_message_key)
     values ($1, $2, 'enrolment', false, $3, $4)
     on conflict (source_message_key) where source_message_key is not null do nothing`,
    [randomUUID(), parentId, privacyNoticeVersion, sourceMessageKey],
  );
}

export async function recordArchiveConsent(
  db: Database,
  parentId: string,
  privacyNoticeVersion: string,
  sourceMessageKey: string,
): Promise<void> {
  await db.query(
    `insert into consent_event (id, parent_id, purpose, granted, wording_version, source_message_key)
     values ($1, $2, 'archive', true, $3, $4)
     on conflict (source_message_key) where source_message_key is not null do nothing`,
    [randomUUID(), parentId, privacyNoticeVersion, sourceMessageKey],
  );
}

export async function latestOpenEnquiry(
  db: Database,
): Promise<{ id: string } | null> {
  const result = await db.query<{ id: string }>(
    "select id from enquiry where status = 'new' order by created_at desc limit 1",
  );
  return result.rows[0] ?? null;
}

export async function markEnquiryHandled(db: Database, enquiryId: string, teacherPhone: string): Promise<void> {
  await db.query(
    `update enquiry
        set status = 'handled', handled_at = now(), handled_by = $2
      where id = $1 and status = 'new'`,
    [enquiryId, teacherPhone],
  );
}

export interface PendingSummary {
  notificationId: string;
  parentId: string;
  fields: EnquirySummaryFields;
}

export async function pendingSummaries(db: Database, teacherPhone: string): Promise<PendingSummary[]> {
  const result = await db.query<{
    notification_id: string;
    parent_id: string;
    parent_name: string | null;
    student_first_name: string;
    school_year: string;
    subjects: string;
    preferred_times: string;
  }>(
    `select n.id as notification_id,
            p.id as parent_id,
            p.name as parent_name,
            s.first_name as student_first_name,
            s.school_year,
            s.subjects,
            e.preferred_times
       from teacher_notification n
       join enquiry e on e.id = n.enquiry_id
       join parent p on p.id = e.parent_id
       join student s on s.id = e.student_id
      where n.teacher_phone = $1 and n.status = 'pending'
      order by n.created_at`,
    [teacherPhone],
  );

  return result.rows.map((row) => ({
    notificationId: row.notification_id,
    parentId: row.parent_id,
    fields: {
      parentName: row.parent_name ?? "",
      studentName: row.student_first_name,
      schoolYear: row.school_year,
      subject: row.subjects,
      preferredTimes: row.preferred_times,
    },
  }));
}

export async function markNotificationSent(db: Database, notificationId: string): Promise<void> {
  await db.query(
    "update teacher_notification set status = 'sent', sent_at = now() where id = $1 and status = 'pending'",
    [notificationId],
  );
}
