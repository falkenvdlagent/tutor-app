import { readFile } from "node:fs/promises";
import { z } from "zod";

const phone = z
  .string()
  .regex(/^\+[1-9]\d{6,14}$/, "phone numbers must be in international format, e.g. +34600000000");

const rateSchema = z.object({
  label: z.string().min(1).max(40),
  detail: z.string().min(1).max(80),
});

const templateSchema = z
  .object({
    name: z.string().min(1).max(80),
    language: z.string().min(2).max(10),
  })
  .nullable();

/**
 * Everything the teacher may edit without touching code. The file stays in
 * Spanish because it holds parent-facing content; keys are English.
 */
export const settingsSchema = z.object({
  mode: z.enum(["test", "live"]),
  businessName: z.string().min(1).max(80),
  hours: z.array(z.string().min(1).max(120)).min(1).max(10),
  rates: z.array(rateSchema).min(1).max(10),
  teacherPhones: z.array(phone).min(1).max(10),
  allowedTestNumbers: z.array(phone).max(50),
  /*
   * The rule chosen for this project: answer only the numbers listed here.
   * In live mode nothing outside this list and teacherPhones reaches the
   * engine or the database, so the tutor's friends and family are left alone;
   * a hidden-number chat is looked up once to learn its number and then
   * refused. A new family is added here and the assistant restarted.
   */
  chats: z
    .object({
      numbers: z.array(phone).max(500),
    })
    .default({ numbers: [] }),
  leaveChoiceDays: z.number().int().min(1).max(365),
  privacyNoticeVersion: z.string().min(1).max(40),
  privacyNotice: z.string().min(1).max(2000),
  teacherTemplate: templateSchema,
});

export type Settings = z.infer<typeof settingsSchema>;

export class SettingsError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SettingsError";
  }
}

export async function loadSettings(path: string): Promise<Settings> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    throw new SettingsError(`cannot read settings file: ${path}`, { cause: error });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new SettingsError(`settings file is not valid JSON: ${path}`, { cause: error });
  }

  const result = settingsSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new SettingsError(`settings file is invalid: ${issues}`);
  }

  return result.data;
}
