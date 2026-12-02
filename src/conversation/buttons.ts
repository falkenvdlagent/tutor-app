/**
 * Button ids are part of the wire protocol between the assistant and the
 * buttons it sent; the labels may be retranslated, these must not change.
 */
export const buttonIds = {
  menuHours: "menu_hours",
  menuRates: "menu_rates",
  menuEnrol: "menu_enrol",
  consentYes: "consent_yes",
  consentNo: "consent_no",
  leaveArchive: "leave_archive",
  leaveDelete: "leave_delete",
} as const;
