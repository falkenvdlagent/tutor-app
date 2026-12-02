export type ParentStatus = "active" | "left" | "archived" | "deleted";

export interface Parent {
  id: string;
  phone: string;
  name: string | null;
  locale: string;
  status: ParentStatus;
  optedOutAt: Date | null;
  leftAt: Date | null;
  choiceAt: Date | null;
}

export interface EnquirySummaryFields {
  parentName: string;
  studentName: string;
  schoolYear: string;
  subject: string;
  preferredTimes: string;
}

export interface CreatedEnquiry {
  enquiryId: string;
  studentId: string;
  consentId: string;
  fields: EnquirySummaryFields;
}
