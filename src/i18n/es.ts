/**
 * Spanish message catalog. Every string a parent or teacher reads lives here;
 * the settings file holds only the business content (hours, rates, notice).
 * Adding a language later means translating this module, nothing else.
 */

export interface SummaryFields {
  parentName: string;
  studentName: string;
  schoolYear: string;
  subject: string;
  preferredTimes: string;
}

export interface ButtonLabels {
  hours: string;
  rates: string;
  enrol: string;
  consentYes: string;
  consentNo: string;
  keepArchive: string;
  deleteEverything: string;
}

export const buttonLabels: ButtonLabels = {
  hours: "Horarios",
  rates: "Tarifas",
  enrol: "Inscribir",
  consentYes: "Acepto",
  consentNo: "No acepto",
  keepArchive: "Guardar copia",
  deleteEverything: "Borrar todo",
};

export const es = {
  welcome(businessName: string): string {
    return `¡Hola! Soy el asistente de las clases de ${businessName}. ¿Qué quieres hacer?`;
  },

  hours(hours: readonly string[]): string {
    const list = hours.map((line) => `• ${line}`).join("\n");
    return `Estos son nuestros horarios:\n${list}\n\nSi quieres apuntar a un alumno o alumna, escribe Inscribir.`;
  },

  rates(rates: readonly { label: string; detail: string }[]): string {
    const list = rates.map((rate) => `• ${rate.label}: ${rate.detail}`).join("\n");
    return `Estas son nuestras tarifas:\n${list}\n\nSi quieres apuntar a un alumno o alumna, escribe Inscribir.`;
  },

  /**
   * The linked-device route cannot send reply buttons, so the same choices
   * travel as a numbered list and the engine accepts the number or the label.
   */
  choicesHint: "Responde con el número o la palabra.",

  numberedChoices(body: string, labels: readonly string[]): string {
    const list = labels.map((label, index) => `${index + 1}. ${label}`).join("\n");
    return `${body}\n${list}\n${es.choicesHint}`;
  },

  askParentName: "¿Cómo te llamas? Escribe tu nombre y apellidos.",

  askStudentName: "¿Cómo se llama el alumno o la alumna? Solo el nombre, por favor.",

  askSchoolYear: "¿En qué curso está? Por ejemplo: 3.º de ESO.",

  askSubject: "¿Qué asignatura necesita? Por ejemplo: Matemáticas.",

  askPreferredTimes: "¿Qué días y horas os vienen mejor? Por ejemplo: martes por la tarde.",

  consentPrompt: "¿Aceptas que guarde estos datos para organizar las clases?",

  consentGiven: "Gracias. He guardado la inscripción y avisaré a la profesora. En breve se pondrá en contacto contigo.",

  consentRefused:
    "Entendido. No guardo la inscripción ni los datos del alumno. Si cambias de idea, escribe Inscribir cuando quieras.",

  answerTooLong:
    "Esa respuesta es demasiado larga. ¿Puedes escribirla más corta, por favor?",

  repeatQuestion: "Perdona, no he podido usar esa respuesta. Te repito la pregunta:",

  fallback:
    "No he entendido ese mensaje. Puedo ayudarte con los horarios, las tarifas o una inscripción. ¿Qué quieres hacer?",

  unsupportedType:
    "Solo puedo leer mensajes de texto o pulsaciones de botón. Si quieres, escribe Horarios, Tarifas o Inscribir.",

  stopped:
    "De acuerdo. No volveré a escribirte por iniciativa propia. Si me necesitas, escríbeme cuando quieras y te responderé.",

  leavingQuestion(days: number): string {
    const unit = days === 1 ? "día" : "días";
    return `¿Qué quieres hacer con los datos de tu familia? Puedes guardar una copia en nuestra base de datos europea o borrar todo. Si no respondes en ${days} ${unit}, borraré todo.`;
  },

  leavingChoiceRepeated:
    "Para continuar, elige una de las dos opciones: guardar una copia o borrar todo.",

  archiveKept:
    "He guardado una copia de los datos de tu familia. La copia es de solo lectura y puedes pedir que la borre cuando quieras escribiendo BORRAR.",

  archiveDeleted:
    "He borrado la copia de los datos de tu familia. No queda nada guardado.",

  familyDeleted:
    "He borrado todos los datos de tu familia: vuestros datos, los del alumno o alumna, las consultas, los consentimientos y los mensajes. No queda nada guardado.",

  nothingToDelete: "No tengo datos guardados de este número.",

  archivedNotice:
    "Los datos de tu familia están guardados en una copia de solo lectura. Si quieres que la borre, escribe BORRAR.",

  teacherSummary(fields: SummaryFields): string {
    return [
      "Nueva consulta",
      `${fields.parentName}, madre o padre de ${fields.studentName}`,
      `${fields.schoolYear} · ${fields.subject}`,
      `Prefiere ${fields.preferredTimes}`,
      "Consentimiento: sí",
      "Responde LISTO cuando hayas contactado.",
    ].join("\n");
  },

  teacherHandled: "Anotado.",

  teacherNothingPending: "No tengo ninguna consulta pendiente.",

  teacherHelp: "Soy el asistente de las clases. Cuando te avise de una consulta, responde LISTO para marcarla como atendida.",

  teacherSummaryHeld(heldCount: number): string {
    const plural = heldCount === 1 ? "consulta" : "consultas";
    return `Tienes ${heldCount} ${plural} esperando. Te las envío ahora.`;
  },
} as const;

export type Catalog = typeof es;
