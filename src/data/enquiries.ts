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
}

/**
 * Writes the family and its granted consent in one statement, so a crash can
 * never leave a student or enquiry without its consent record.
 */
export async function createEnquiry(db: Database, input: NewEnquiry): Promise<CreatedEnquiry> {
  const result = await db.query<{ student_id: string; enquiry_id: string; consent_id: string }>(
    `with named_parent as (
       update parent set name = $2, updated_at = now() where id = $1 returning id
     ),
     new_student as (
       insert into student (id, parent_id, first_name, school_year, subjects)
       values ($3, $1, $4, $5, $6)
       returning id
     ),
     new_enquiry as (
       insert into enquiry (id, parent_id, student_id, preferred_times)
       select $7, $1, id, $8 from new_student
       returning id
     ),
     new_consent as (
       insert into consent_event (id, parent_id, purpose, granted, wording_version)
       values ($9, $1, 'enrolment', true, $10)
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
    ],
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error("enquiry was not created");
  }

  return {
    enquiryId: row.enquiry_id,
    studentId: row.student_id,
    consentId: row.consent_id,
    fields: {
      parentName: input.parentName,
      studentName: input.studentName,
      schoolYear: input.schoolYear,
      subject: input.subject,
      preferredTimes: input.preferredTimes,
    },
  };
}

export async function recordConsentRefused(
  db: Database,
  parentId: string,
  privacyNoticeVersion: string,
): Promise<void> {
  await db.query(
    `insert into consent_event (id, parent_id, purpose, granted, wording_version)
     values ($1, $2, 'enrolment', false, $3)`,
    [randomUUID(), parentId, privacyNoticeVersion],
  );
}

export async function recordArchiveConsent(
  db: Database,
  parentId: string,
  privacyNoticeVersion: string,
): Promise<void> {
  await db.query(
    `insert into consent_event (id, parent_id, purpose, granted, wording_version)
     values ($1, $2, 'archive', true, $3)`,
    [randomUUID(), parentId, privacyNoticeVersion],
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
  fields: EnquirySummaryFields;
}

export async function pendingSummaries(db: Database, teacherPhone: string): Promise<PendingSummary[]> {
  const result = await db.query<{
    notification_id: string;
    parent_name: string | null;
    student_first_name: string;
    school_year: string;
    subjects: string;
    preferred_times: string;
  }>(
    `select n.id as notification_id,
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
