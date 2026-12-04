import type { Database } from "../db/database.js";
import type { Settings } from "../settings.js";
import type { InboundEvent } from "../whatsapp/inbound.js";
import type { ReplyButton, WhatsAppSender } from "../whatsapp/sender.js";
import { es, buttonLabels } from "../i18n/es.js";
import { buttonIds } from "./buttons.js";
import {
  deleteFamily,
  ensureParent,
  findParentByPhone,
  markArchived,
  markLeft,
  markOptOut,
} from "../data/parents.js";
import type { Parent } from "../domain/types.js";
import {
  clearConversation,
  getConversation,
  setConversation,
  type Conversation,
  type ConversationStep,
  type EnrolmentDraft,
} from "../data/conversation.js";
import {
  createEnquiry,
  latestOpenEnquiry,
  markEnquiryHandled,
  markNotificationSent,
  pendingSummaries,
  recordArchiveConsent,
  recordConsentRefused,
} from "../data/enquiries.js";
import { completeInbound, deliveryKey, hadInboundSince, recordOutbound } from "../data/messages.js";
import { createNotification } from "../data/notifications.js";
import type { EnquirySummaryFields } from "../domain/types.js";

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const answerLimits: Record<string, number> = {
  parentName: 80,
  studentName: 60,
  schoolYear: 40,
  subject: 60,
  preferredTimes: 160,
};

export interface SafeLogger {
  info(fields: Record<string, unknown>, message?: string): void;
  warn(fields: Record<string, unknown>, message?: string): void;
  error(fields: Record<string, unknown>, message?: string): void;
}

export interface EngineDeps {
  db: Database;
  settings: Settings;
  sender: WhatsAppSender;
  logger: SafeLogger;
  /**
   * Meta only lets a business reply freely inside 24 hours of the teacher's own
   * message; the linked device has no such window and sends the summary at
   * once. "template-window" is the Cloud API route and the default.
   */
  teacherSummaryMode?: "template-window" | "direct";
  now?: () => Date;
}

/**
 * A typed choice counts when the last prompt offered buttons: the option's
 * number or its whole label is that button. Case, accents and surrounding
 * punctuation are ignored, so "1", "acepto" and "¡Acepto!" are one answer;
 * "no acepto" still never matches "acepto".
 */
export function matchChoice(text: string | null, buttons: readonly ReplyButton[]): string | null {
  const raw = (text ?? "").trim();
  if (raw.length === 0 || buttons.length === 0) return null;

  const asNumber = /^\d{1,2}$/.test(raw) ? Number(raw) : null;
  if (asNumber !== null && asNumber >= 1 && asNumber <= buttons.length) {
    return buttons[asNumber - 1]?.id ?? null;
  }

  const normalise = (value: string): string =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]+/gu, " ")
      .trim()
      .replace(/\s+/g, " ");

  const wanted = normalise(raw);
  if (wanted.length === 0) return null;
  return buttons.find((button) => normalise(button.title) === wanted)?.id ?? null;
}

const menuButtons: ReplyButton[] = [
  { id: buttonIds.menuHours, title: buttonLabels.hours },
  { id: buttonIds.menuRates, title: buttonLabels.rates },
  { id: buttonIds.menuEnrol, title: buttonLabels.enrol },
];

const consentButtons: ReplyButton[] = [
  { id: buttonIds.consentYes, title: buttonLabels.consentYes },
  { id: buttonIds.consentNo, title: buttonLabels.consentNo },
];

const leaveButtons: ReplyButton[] = [
  { id: buttonIds.leaveArchive, title: buttonLabels.keepArchive },
  { id: buttonIds.leaveDelete, title: buttonLabels.deleteEverything },
];

export async function handleInbound(deps: EngineDeps, event: InboundEvent): Promise<void> {
  if (deps.settings.teacherPhones.includes(event.from)) {
    await handleTeacher(deps, event);
    return;
  }
  await handleParent(deps, event);
}

async function handleParent(deps: EngineDeps, event: InboundEvent): Promise<void> {
  const { db, settings, sender, logger } = deps;
  const phone = event.from;

  if (settings.mode === "test" && !settings.allowedTestNumbers.includes(phone)) {
    logger.info({ event: "number_not_allowlisted" }, "ignoring message from a number outside the test allow-list");
    return;
  }

  const known = await findParentByPhone(db, phone);
  const parent = known ?? (await ensureParent(db, phone));
  const conversation = await getConversation(db, parent.id);
  const text = (event.text ?? "").trim();
  const command = text.toUpperCase();

  if (event.kind === "text" && command === "STOP") {
    await markOptOut(db, parent.id);
    await reply(deps, parent, "text", es.stopped);
    return;
  }

  if (event.kind === "text" && command === "BAJA") {
    await startLeaving(deps, parent);
    return;
  }

  if (parent.status === "left" && conversation.state === "idle") {
    await reply(deps, parent, "buttons", es.leavingQuestion(deps.settings.leaveChoiceDays), leaveButtons);
    await setConversation(db, parent.id, "awaiting_leave_choice", {});
    return;
  }

  if (parent.status === "archived") {
    if (event.kind === "text" && (command === "BORRAR" || command === "BAJA")) {
      await startLeaving(deps, parent);
      return;
    }
    await reply(deps, parent, "text", es.archivedNotice);
    return;
  }

  if (conversation.state === "awaiting_leave_choice") {
    const chosen = event.buttonId ?? matchChoice(event.text, leaveButtons);
    if (chosen === buttonIds.leaveArchive) {
      await markArchived(db, parent.id);
      await recordArchiveConsent(db, parent.id, settings.privacyNoticeVersion, deliveryKey(event.whatsappMessageId));
      await reply(deps, parent, "text", es.archiveKept);
      await clearConversation(db, parent.id);
      return;
    }
    if (chosen === buttonIds.leaveDelete) {
      const outcome = await deleteAndConfirm(deps, parent, event.whatsappMessageId);
      if (!outcome) {
        await reply(deps, parent, "text", es.nothingToDelete);
      }
      return;
    }
    await reply(deps, parent, "buttons", es.leavingChoiceRepeated, leaveButtons);
    return;
  }

  if (conversation.state === "awaiting_consent") {
    const chosen = event.buttonId ?? matchChoice(event.text, consentButtons);
    if (chosen === buttonIds.consentYes) {
      await completeEnrolment(deps, parent, conversation, event.whatsappMessageId);
      return;
    }
    if (chosen === buttonIds.consentNo) {
      await recordConsentRefused(
        db,
        parent.id,
        settings.privacyNoticeVersion,
        deliveryKey(event.whatsappMessageId),
      );
      await reply(deps, parent, "text", es.consentRefused);
      await clearConversation(db, parent.id);
      return;
    }
    await reply(deps, parent, "buttons", es.consentPrompt, consentButtons);
    return;
  }

  if (isEnrolmentStep(conversation.state)) {
    await advanceEnrolment(deps, parent, conversation, event);
    return;
  }

  await handleMenu(deps, parent, event, known === null);
}

async function handleMenu(
  deps: EngineDeps,
  parent: Parent,
  event: InboundEvent,
  isNewParent: boolean,
): Promise<void> {
  const { settings, logger } = deps;
  const text = (event.text ?? "").trim().toLowerCase();
  const isGreeting = /^(hola|buenas|buenos d[ií]as|buenas tardes|buenas noches)[.! ]*$/.test(text);
  const chosen = event.buttonId ?? matchChoice(event.text, menuButtons);
  const isKnownCommand =
    chosen === buttonIds.menuHours ||
    chosen === buttonIds.menuRates ||
    chosen === buttonIds.menuEnrol ||
    text === "horarios" ||
    text === "tarifas" ||
    text === "inscribir";

  // A first contact opens with the menu, but still answers a clear request.
  if (isGreeting || (isNewParent && !isKnownCommand)) {
    await sendMenu(deps, parent);
    return;
  }

  if (chosen === buttonIds.menuHours || text === "horarios") {
    await reply(deps, parent, "text", es.hours(settings.hours));
    return;
  }
  if (chosen === buttonIds.menuRates || text === "tarifas") {
    await reply(deps, parent, "text", es.rates(settings.rates));
    return;
  }
  if (chosen === buttonIds.menuEnrol || text === "inscribir") {
    await reply(deps, parent, "text", es.askParentName);
    await setConversation(deps.db, parent.id, "awaiting_parent_name", {});
    return;
  }
  if (event.kind === "unsupported") {
    logger.info({ event: "unsupported_message", type: event.unsupportedType }, "received an unsupported message type");
    await reply(deps, parent, "text", es.unsupportedType);
    await sendMenu(deps, parent);
    return;
  }
  await reply(deps, parent, "text", es.fallback);
  await sendMenu(deps, parent);
}

async function sendMenu(deps: EngineDeps, parent: Parent): Promise<void> {
  await reply(deps, parent, "buttons", es.welcome(deps.settings.businessName), menuButtons);
}

function isEnrolmentStep(state: ConversationStep): boolean {
  return (
    state === "awaiting_parent_name" ||
    state === "awaiting_student_name" ||
    state === "awaiting_school_year" ||
    state === "awaiting_subject" ||
    state === "awaiting_preferred_times"
  );
}

interface StepDefinition {
  state: ConversationStep;
  dataKey: keyof EnrolmentDraft;
  question: string;
  next: ConversationStep;
  nextQuestion: (settings: Settings) => string;
}

const steps: StepDefinition[] = [
  {
    state: "awaiting_parent_name",
    dataKey: "parentName",
    question: es.askParentName,
    next: "awaiting_student_name",
    nextQuestion: () => es.askStudentName,
  },
  {
    state: "awaiting_student_name",
    dataKey: "studentName",
    question: es.askStudentName,
    next: "awaiting_school_year",
    nextQuestion: () => es.askSchoolYear,
  },
  {
    state: "awaiting_school_year",
    dataKey: "schoolYear",
    question: es.askSchoolYear,
    next: "awaiting_subject",
    nextQuestion: () => es.askSubject,
  },
  {
    state: "awaiting_subject",
    dataKey: "subject",
    question: es.askSubject,
    next: "awaiting_preferred_times",
    nextQuestion: () => es.askPreferredTimes,
  },
  {
    state: "awaiting_preferred_times",
    dataKey: "preferredTimes",
    question: es.askPreferredTimes,
    next: "awaiting_consent",
    nextQuestion: () => es.consentPrompt,
  },
];

async function advanceEnrolment(
  deps: EngineDeps,
  parent: Parent,
  conversation: Conversation,
  event: InboundEvent,
): Promise<void> {
  const step = steps.find((candidate) => candidate.state === conversation.state);
  if (!step) return;

  if (event.kind !== "text") {
    await reply(deps, parent, "text", `${es.repeatQuestion}\n${step.question}`);
    return;
  }

  const answer = (event.text ?? "").trim();
  const limit = answerLimits[step.dataKey] ?? 120;
  if (answer.length === 0) {
    await reply(deps, parent, "text", `${es.repeatQuestion}\n${step.question}`);
    return;
  }
  if (answer.length > limit) {
    await reply(deps, parent, "text", `${es.answerTooLong}\n${step.question}`);
    return;
  }

  const data: EnrolmentDraft = { ...conversation.data, [step.dataKey]: answer };

  // Send first, then save the progress: a failed send leaves the parent on
  // the question they can answer again when the delivery is retried.
  if (step.next === "awaiting_consent") {
    await sendConsentStep(deps, parent);
  } else {
    await reply(deps, parent, "text", step.nextQuestion(deps.settings));
  }
  await setConversation(deps.db, parent.id, step.next, data);
}

async function completeEnrolment(
  deps: EngineDeps,
  parent: Parent,
  conversation: Conversation,
  sourceMessageId: string,
): Promise<void> {
  const { db, settings, logger } = deps;
  const draft = conversation.data;
  const required = {
    parentName: draft.parentName ?? parent.name,
    studentName: draft.studentName,
    schoolYear: draft.schoolYear,
    subject: draft.subject,
    preferredTimes: draft.preferredTimes,
  };

  if (
    !required.parentName ||
    !required.studentName ||
    !required.schoolYear ||
    !required.subject ||
    !required.preferredTimes
  ) {
    logger.warn({ event: "enrolment_incomplete" }, "consent arrived without a complete enrolment draft");
    await clearConversation(db, parent.id);
    await reply(deps, parent, "text", es.fallback);
    await sendMenu(deps, parent);
    return;
  }

  const created = await createEnquiry(db, {
    parentId: parent.id,
    parentName: required.parentName,
    studentName: required.studentName,
    schoolYear: required.schoolYear,
    subject: required.subject,
    preferredTimes: required.preferredTimes,
    privacyNoticeVersion: settings.privacyNoticeVersion,
    sourceMessageKey: deliveryKey(sourceMessageId),
  });

  await notifyTeachers(deps, parent.id, created.enquiryId, created.fields);
  await reply(deps, parent, "text", es.consentGiven);
  await clearConversation(db, parent.id);
}

interface TeacherNotification {
  phone: string;
  notificationId: string;
  status: "pending" | "sent";
}

/**
 * Every teacher's pending row is written before any send, and each send is
 * isolated: one failure leaves that summary held for the next time the
 * teacher writes instead of losing it or blocking the others.
 */
async function notifyTeachers(
  deps: EngineDeps,
  parentId: string,
  enquiryId: string,
  fields: EnquirySummaryFields,
): Promise<void> {
  const { db, settings, sender, logger } = deps;
  const notifications: TeacherNotification[] = [];
  for (const teacherPhone of settings.teacherPhones) {
    const notification = await createNotification(db, teacherPhone, enquiryId);
    notifications.push({ phone: teacherPhone, notificationId: notification.id, status: notification.status });
  }

  const now = deps.now?.() ?? new Date();
  const windowStart = new Date(now.getTime() - TWENTY_FOUR_HOURS_MS);

  for (const notification of notifications) {
    if (notification.status === "sent") {
      // A replayed delivery must not send the same summary twice.
      continue;
    }

    try {
      if (deps.teacherSummaryMode === "direct") {
        const summary = es.teacherSummary(fields);
        await sender.sendText(notification.phone, summary);
        await recordOutbound(db, { phone: notification.phone, parentId, kind: "text", text: summary });
        await markNotificationSent(db, notification.notificationId);
        continue;
      }

      const withinWindow = await hadInboundSince(db, notification.phone, windowStart);

      if (withinWindow) {
        const summary = es.teacherSummary(fields);
        await sender.sendText(notification.phone, summary);
        await recordOutbound(db, { phone: notification.phone, parentId, kind: "text", text: summary });
      } else if (settings.teacherTemplate) {
        await sender.sendTemplate(
          notification.phone,
          settings.teacherTemplate.name,
          settings.teacherTemplate.language,
          templateParams(fields),
        );
        await recordOutbound(db, {
          phone: notification.phone,
          parentId,
          kind: "template",
          text: settings.teacherTemplate.name,
        });
      } else {
        // Outside the 24-hour window with no approved template: hold the
        // summary until the teacher writes, which opens the window again.
        logger.info({ event: "teacher_summary_held" }, "holding a teacher summary until the teacher writes");
        continue;
      }

      await markNotificationSent(db, notification.notificationId);
    } catch (error) {
      logger.warn({ event: "teacher_summary_send_failed" }, "teacher summary left pending after a failed send");
    }
  }
}

/**
 * WhatsApp rejects line breaks and tabs inside template parameters, so each
 * field travels on its own line of the approved template.
 */
function templateParams(fields: EnquirySummaryFields): string[] {
  return [
    fields.parentName,
    fields.studentName,
    fields.schoolYear,
    fields.subject,
    fields.preferredTimes,
  ].map((value) => value.replace(/\s+/g, " ").trim());
}

async function sendConsentStep(deps: EngineDeps, parent: Parent): Promise<void> {
  await reply(deps, parent, "text", deps.settings.privacyNotice);
  await reply(deps, parent, "buttons", es.consentPrompt, consentButtons);
}

async function handleTeacher(deps: EngineDeps, event: InboundEvent): Promise<void> {
  const { db, sender, logger } = deps;
  const phone = event.from;

  const held = await pendingSummaries(db, phone);
  for (const item of held) {
    const summary = es.teacherSummary(item.fields);
    await sender.sendText(phone, summary);
    await recordOutbound(db, { phone, parentId: item.parentId, kind: "text", text: summary });
    await markNotificationSent(db, item.notificationId);
  }

  const text = (event.text ?? "").trim().toUpperCase();
  if (event.kind === "text" && text === "LISTO") {
    const open = await latestOpenEnquiry(db);
    if (open) {
      await markEnquiryHandled(db, open.id, phone);
      await replyTo(deps, phone, es.teacherHandled);
    } else {
      await replyTo(deps, phone, es.teacherNothingPending);
    }
    return;
  }

  if (held.length > 0) {
    logger.info({ event: "teacher_summaries_delivered", count: held.length }, "delivered held summaries");
    return;
  }

  await replyTo(deps, phone, es.teacherHelp);
}

async function startLeaving(deps: EngineDeps, parent: Parent): Promise<void> {
  await reply(deps, parent, "buttons", es.leavingQuestion(deps.settings.leaveChoiceDays), leaveButtons);
  await markLeft(deps.db, parent.id);
  await setConversation(deps.db, parent.id, "awaiting_leave_choice", {});
}

async function deleteAndConfirm(
  deps: EngineDeps,
  parent: Parent,
  sourceMessageId: string,
): Promise<boolean> {
  const { removed } = await deleteFamily(deps.db, parent.id);
  if (!removed) {
    return false;
  }
  // Mark the delivery finished before confirming: a replay after a failed
  // confirmation must not recreate the family that just asked to be erased.
  await completeInbound(deps.db, sourceMessageId);
  // The family's rows are gone, including its conversation state and messages,
  // so the confirmation is sent without a chat-log row for a family that no
  // longer exists.
  await deps.sender.sendText(parent.phone, es.familyDeleted);
  deps.logger.info({ event: "family_deleted" }, "deleted a family after its deletion choice");
  return true;
}

async function reply(
  deps: EngineDeps,
  parent: Parent,
  kind: "text" | "buttons",
  body: string,
  buttons?: readonly ReplyButton[],
): Promise<void> {
  const { sender, db } = deps;
  if (kind === "buttons" && buttons) {
    await sender.sendButtons(parent.phone, body, buttons);
  } else {
    await sender.sendText(parent.phone, body);
  }
  await recordOutbound(db, { phone: parent.phone, parentId: parent.id, kind, text: body });
}

async function replyTo(deps: EngineDeps, phone: string, body: string): Promise<void> {
  await deps.sender.sendText(phone, body);
  await recordOutbound(deps.db, { phone, parentId: null, kind: "text", text: body });
}


