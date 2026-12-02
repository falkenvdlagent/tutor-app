import { afterEach, describe, expect, it } from "vitest";
import {
  PARENT_PHONE,
  TEACHER_ONE,
  TEACHER_TWO,
  countRows,
  createHarness,
  type Harness,
} from "./helpers/harness.js";
import { es, buttonLabels } from "../src/i18n/es.js";
import { buttonIds } from "../src/conversation/buttons.js";

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const answers = {
  parentName: "Marta García",
  studentName: "Lucas",
  schoolYear: "3.º de ESO",
  subject: "Matemáticas",
  preferredTimes: "martes por la tarde",
};

async function startEnrolment(current: Harness): Promise<void> {
  await current.deliver({ from: PARENT_PHONE, body: "hola" });
  await current.deliver({
    from: PARENT_PHONE,
    buttonId: buttonIds.menuEnrol,
    buttonTitle: buttonLabels.enrol,
  });
}

async function answerAll(current: Harness): Promise<void> {
  for (const answer of [
    answers.parentName,
    answers.studentName,
    answers.schoolYear,
    answers.subject,
    answers.preferredTimes,
  ]) {
    await current.deliver({ from: PARENT_PHONE, body: answer });
  }
}

describe("enrolment", () => {
  it("asks each question in order and stores the family only after consent", async () => {
    harness = await createHarness();
    await startEnrolment(harness);

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askParentName);
    await harness.deliver({ from: PARENT_PHONE, body: answers.parentName });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askStudentName);
    await harness.deliver({ from: PARENT_PHONE, body: answers.studentName });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askSchoolYear);
    await harness.deliver({ from: PARENT_PHONE, body: answers.schoolYear });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askSubject);
    await harness.deliver({ from: PARENT_PHONE, body: answers.subject });
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.askPreferredTimes);
    await harness.deliver({ from: PARENT_PHONE, body: answers.preferredTimes });

    const consentMessages = harness.sender.sentTo(PARENT_PHONE).slice(-2);
    expect(consentMessages[0]?.kind).toBe("text");
    expect(consentMessages[0]?.text).toBe(harness.settings.privacyNotice);
    expect(consentMessages[1]?.kind).toBe("buttons");
    expect(consentMessages[1]?.text).toBe(es.consentPrompt);

    // Nothing about the student exists before consent.
    expect(await countRows(harness.db, "student")).toBe(0);
    expect(await countRows(harness.db, "enquiry")).toBe(0);

    await harness.deliver({
      from: PARENT_PHONE,
      buttonId: buttonIds.consentYes,
      buttonTitle: buttonLabels.consentYes,
    });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.consentGiven);

    const students = await harness.db.query<{ first_name: string; school_year: string; subjects: string }>(
      "select first_name, school_year, subjects from student",
    );
    expect(students.rows).toEqual([
      {
        first_name: answers.studentName,
        school_year: answers.schoolYear,
        subjects: answers.subject,
      },
    ]);

    const parents = await harness.db.query<{ name: string | null; status: string }>(
      "select name, status from parent",
    );
    expect(parents.rows[0]).toEqual({ name: answers.parentName, status: "active" });

    const enquiries = await harness.db.query<{ preferred_times: string; status: string }>(
      "select preferred_times, status from enquiry",
    );
    expect(enquiries.rows).toEqual([{ preferred_times: answers.preferredTimes, status: "new" }]);

    const consents = await harness.db.query<{ granted: boolean; purpose: string; wording_version: string }>(
      "select granted, purpose, wording_version from consent_event",
    );
    expect(consents.rows).toEqual([
      { granted: true, purpose: "enrolment", wording_version: harness.settings.privacyNoticeVersion },
    ]);
  });

  it("stops and records the refusal when consent is not given", async () => {
    harness = await createHarness();
    await startEnrolment(harness);
    await answerAll(harness);

    await harness.deliver({
      from: PARENT_PHONE,
      buttonId: buttonIds.consentNo,
      buttonTitle: buttonLabels.consentNo,
    });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.consentRefused);
    expect(await countRows(harness.db, "student")).toBe(0);
    expect(await countRows(harness.db, "enquiry")).toBe(0);

    const consents = await harness.db.query<{ granted: boolean }>("select granted from consent_event");
    expect(consents.rows).toEqual([{ granted: false }]);

    const parents = await harness.db.query<{ name: string | null }>("select name from parent");
    expect(parents.rows[0]?.name).toBeNull();

    // The conversation is over: the next message gets the menu, not a question.
    await harness.deliver({ from: PARENT_PHONE, body: "hola" });
    expect(harness.sender.lastTo(PARENT_PHONE)?.buttons).toHaveLength(3);
  });

  it("does not write a second family when a failed confirmation is delivered again", async () => {
    harness = await createHarness();
    await harness.deliver({ from: TEACHER_ONE, body: "hola" });
    await startEnrolment(harness);
    await answerAll(harness);

    harness.sender.failFor.add(PARENT_PHONE);
    const consent = {
      from: PARENT_PHONE,
      buttonId: buttonIds.consentYes,
      buttonTitle: buttonLabels.consentYes,
      id: "wamid.consent-replay",
    };
    expect(await harness.deliver(consent)).toBe(500);

    harness.sender.failFor.delete(PARENT_PHONE);
    expect(await harness.deliver(consent)).toBe(200);

    expect(await countRows(harness.db, "student")).toBe(1);
    expect(await countRows(harness.db, "enquiry")).toBe(1);
    expect(await countRows(harness.db, "consent_event")).toBe(1);
    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(es.consentGiven);

    const summaries = harness.sender
      .sentTo(TEACHER_ONE)
      .filter((message) => message.text?.includes("Nueva consulta"));
    expect(summaries).toHaveLength(1);
  });

  it("repeats the current question when the parent sends a button instead of an answer", async () => {
    harness = await createHarness();
    await startEnrolment(harness);
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.menuHours });

    expect(harness.sender.lastTo(PARENT_PHONE)?.text).toBe(`${es.repeatQuestion}\n${es.askParentName}`);
  });

  it("asks again with the privacy notice when the consent step gets anything else", async () => {
    harness = await createHarness();
    await startEnrolment(harness);
    await answerAll(harness);
    await harness.deliver({ from: PARENT_PHONE, body: "sí" });

    const last = harness.sender.lastTo(PARENT_PHONE);
    expect(last?.kind).toBe("buttons");
    expect(last?.buttons).toEqual([
      { id: buttonIds.consentYes, title: buttonLabels.consentYes },
      { id: buttonIds.consentNo, title: buttonLabels.consentNo },
    ]);
  });
});

describe("teacher summaries", () => {
  it("sends every allow-listed teacher a Spanish summary when they wrote within 24 hours", async () => {
    harness = await createHarness();
    await harness.deliver({ from: TEACHER_ONE, body: "hola" });
    await harness.deliver({ from: TEACHER_TWO, body: "hola" });

    await startEnrolment(harness);
    await answerAll(harness);
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.consentYes });

    for (const teacher of [TEACHER_ONE, TEACHER_TWO]) {
      const summary = harness.sender.lastTo(teacher);
      expect(summary?.kind).toBe("text");
      expect(summary?.text).toBe(
        es.teacherSummary({
          parentName: answers.parentName,
          studentName: answers.studentName,
          schoolYear: answers.schoolYear,
          subject: answers.subject,
          preferredTimes: answers.preferredTimes,
        }),
      );
      expect(summary?.text).toContain("Consentimiento: sí");
    }

    // The parent's confirmation went to the parent, never the summary.
    expect(harness.sender.sentTo(PARENT_PHONE).some((message) => message.text?.includes("Nueva consulta"))).toBe(false);
  });

  it("holds the summary outside the 24-hour window and sends it when a teacher writes", async () => {
    harness = await createHarness();
    await startEnrolment(harness);
    await answerAll(harness);
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.consentYes });

    expect(harness.sender.sentTo(TEACHER_ONE)).toHaveLength(0);
    const pending = await harness.db.query<{ status: string }>("select status from teacher_notification");
    expect(pending.rows.map((row) => row.status)).toEqual(["pending", "pending"]);

    await harness.deliver({ from: TEACHER_ONE, body: "buenas" });

    const first = harness.sender.sentTo(TEACHER_ONE)[0];
    expect(first?.text).toContain("Nueva consulta");
    expect(first?.text).toContain(answers.studentName);

    const after = await harness.db.query<{ status: string }>(
      "select status from teacher_notification where teacher_phone = $1",
      [TEACHER_ONE],
    );
    expect(after.rows).toEqual([{ status: "sent" }]);
  });

  it("uses the approved utility template outside the window when one is configured", async () => {
    harness = await createHarness({
      teacherTemplate: { name: "nueva_consulta_profesor", language: "es_ES" },
    });
    await startEnrolment(harness);
    await answerAll(harness);
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.consentYes });

    for (const teacher of [TEACHER_ONE, TEACHER_TWO]) {
      const template = harness.sender.lastTo(teacher);
      expect(template?.kind).toBe("template");
      expect(template?.template?.name).toBe("nueva_consulta_profesor");
      expect(template?.template?.language).toBe("es_ES");
      expect(template?.template?.params).toEqual([
        answers.parentName,
        answers.studentName,
        answers.schoolYear,
        answers.subject,
        answers.preferredTimes,
      ]);
      for (const parameter of template?.template?.params ?? []) {
        expect(parameter).not.toMatch(/[\r\n\t]/);
      }
    }
  });

  it("holds a summary whose send failed and still tells the other teachers", async () => {
    harness = await createHarness();
    await harness.deliver({ from: TEACHER_ONE, body: "hola" });
    await harness.deliver({ from: TEACHER_TWO, body: "hola" });
    const sentBeforeEnrolment = harness.sender.sentTo(TEACHER_ONE).length;
    harness.sender.failFor.add(TEACHER_ONE);

    await startEnrolment(harness);
    await answerAll(harness);
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.consentYes });

    expect(harness.sender.lastTo(TEACHER_TWO)?.text).toContain("Nueva consulta");
    expect(harness.sender.sentTo(TEACHER_ONE)).toHaveLength(sentBeforeEnrolment);

    const pending = await harness.db.query<{ status: string }>(
      "select status from teacher_notification where teacher_phone = $1",
      [TEACHER_ONE],
    );
    expect(pending.rows).toEqual([{ status: "pending" }]);

    harness.sender.failFor.delete(TEACHER_ONE);
    await harness.deliver({ from: TEACHER_ONE, body: "buenas" });
    expect(harness.sender.lastTo(TEACHER_ONE)?.text).toContain(answers.studentName);
  });

  it("marks the newest open enquiry handled when a teacher replies LISTO", async () => {
    harness = await createHarness();
    await harness.deliver({ from: TEACHER_ONE, body: "hola" });
    await startEnrolment(harness);
    await answerAll(harness);
    await harness.deliver({ from: PARENT_PHONE, buttonId: buttonIds.consentYes });

    await harness.deliver({ from: TEACHER_TWO, body: "LISTO" });

    expect(harness.sender.lastTo(TEACHER_TWO)?.text).toBe(es.teacherHandled);
    const enquiries = await harness.db.query<{ status: string; handled_by: string | null }>(
      "select status, handled_by from enquiry",
    );
    expect(enquiries.rows).toEqual([{ status: "handled", handled_by: TEACHER_TWO }]);

    await harness.deliver({ from: TEACHER_TWO, body: "listo" });
    expect(harness.sender.lastTo(TEACHER_TWO)?.text).toBe(es.teacherNothingPending);
  });
});
