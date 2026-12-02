import { buttonLabels } from "../../src/i18n/es.js";
import { buttonIds } from "../../src/conversation/buttons.js";
import type { Harness } from "./harness.js";

export const familyAnswers = {
  parentName: "Marta García",
  studentName: "Lucas",
  schoolYear: "3.º de ESO",
  subject: "Matemáticas",
  preferredTimes: "martes por la tarde",
};

/** Walks a parent from the welcome menu to a stored enrolment. */
export async function enrolFamily(current: Harness, phone: string): Promise<void> {
  await current.deliver({ from: phone, body: "hola" });
  await current.deliver({ from: phone, buttonId: buttonIds.menuEnrol, buttonTitle: buttonLabels.enrol });
  for (const answer of Object.values(familyAnswers)) {
    await current.deliver({ from: phone, body: answer });
  }
  await current.deliver({ from: phone, buttonId: buttonIds.consentYes, buttonTitle: buttonLabels.consentYes });
}
