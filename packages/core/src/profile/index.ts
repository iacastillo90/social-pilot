import path from "node:path";

import { loadConfig } from "../config/index.js";
import { readJsonFile, withFileLock, writeJsonFile } from "../storage/index.js";

/** De dónde salió cada dato del perfil. El humano siempre puede corregirlo. */
export const PROFILE_SOURCES = ["manual", "cv", "linkedin", "public"] as const;
export type ProfileSource = (typeof PROFILE_SOURCES)[number];

export const PROFILE_FIELDS = ["name", "headline", "about", "location", "skills", "links", "experience", "topics", "tone"] as const;
export type ProfileFieldName = (typeof PROFILE_FIELDS)[number];

export type ProfileField = {
  value: string;
  source: ProfileSource;
  updatedAt: string;
};

export type ProfileDraft = Partial<Record<ProfileFieldName, string>>;

/** Lo que el humano quiere proyectar en LinkedIn; se usa para sugerir cambios. */
export type DesiredProfile = {
  headline: string;
  about: string;
  location: string;
  skills: string;
  roles: string;
  experience: string;
  topics: string;
  tone: string;
  updatedAt: string;
};

export type ProfileCv = {
  mediaId: string;
  filename: string;
  importedAt: string;
  chars: number;
};

export type Profile = Record<ProfileFieldName, ProfileField> & {
  cv?: ProfileCv;
  desired: DesiredProfile;
  updatedAt: string;
};

export type ProfileExtraction = ProfileDraft;

export type CvImportResult = {
  profile: Profile;
  /** Campos que se completaron o actualizaron desde el CV. */
  filled: ProfileFieldName[];
  /** Campos que ya tenían un valor manual y no se tocaron. */
  skipped: ProfileFieldName[];
  extraction: { chars: number; fields: ProfileFieldName[] };
};

export type ProfileSuggestion = {
  id: ProfileFieldName;
  field: ProfileFieldName;
  label: string;
  severity: "missing" | "improve";
  before: string;
  after: string;
  reason: string;
};

export interface ProfileStore {
  get(): Promise<Profile>;
  update(patch: ProfileDraft, source?: ProfileSource, now?: Date): Promise<Profile>;
  setDesired(patch: Partial<Omit<DesiredProfile, "updatedAt">>, now?: Date): Promise<Profile>;
  importCv(text: string, cv: { mediaId: string; filename: string }, now?: Date): Promise<CvImportResult>;
}

const EPOCH = new Date(0).toISOString();

const FIELD_LABELS: Record<ProfileFieldName, string> = {
  name: "Nombre",
  headline: "Titular",
  about: "Acerca de",
  location: "Ubicación",
  skills: "Habilidades",
  links: "Enlaces",
  experience: "Experiencia",
  topics: "Temas",
  tone: "Tono",
};

const FIELD_LIMITS: Record<ProfileFieldName, number> = {
  name: 120,
  headline: 220,
  about: 5_000,
  location: 120,
  skills: 2_000,
  links: 1_000,
  experience: 3_000,
  topics: 1_000,
  tone: 200,
};

const DESIRED_LIMITS: Record<keyof Omit<DesiredProfile, "updatedAt">, number> = {
  headline: 220,
  about: 5_000,
  location: 120,
  skills: 2_000,
  roles: 1_000,
  experience: 3_000,
  topics: 1_000,
  tone: 200,
};

function emptyField(): ProfileField {
  return { value: "", source: "manual", updatedAt: EPOCH };
}

function emptyDesired(): DesiredProfile {
  return { headline: "", about: "", location: "", skills: "", roles: "", experience: "", topics: "", tone: "", updatedAt: EPOCH };
}

export function emptyProfile(): Profile {
  return {
    name: emptyField(),
    headline: emptyField(),
    about: emptyField(),
    location: emptyField(),
    skills: emptyField(),
    links: emptyField(),
    experience: emptyField(),
    topics: emptyField(),
    tone: emptyField(),
    desired: emptyDesired(),
    updatedAt: EPOCH,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function normalizeField(value: unknown): ProfileField {
  const raw = asRecord(value);
  const source = raw.source;
  return {
    value: typeof raw.value === "string" ? raw.value : "",
    source: PROFILE_SOURCES.includes(source as ProfileSource) ? (source as ProfileSource) : "manual",
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : EPOCH,
  };
}

export function normalizeProfile(value: unknown): Profile {
  const raw = asRecord(value);
  const desiredRaw = asRecord(raw.desired);
  const profile = emptyProfile();
  for (const field of PROFILE_FIELDS) {
    profile[field] = normalizeField(raw[field]);
  }
  profile.desired = {
    headline: typeof desiredRaw.headline === "string" ? desiredRaw.headline : "",
    about: typeof desiredRaw.about === "string" ? desiredRaw.about : "",
    location: typeof desiredRaw.location === "string" ? desiredRaw.location : "",
    skills: typeof desiredRaw.skills === "string" ? desiredRaw.skills : "",
    roles: typeof desiredRaw.roles === "string" ? desiredRaw.roles : "",
    experience: typeof desiredRaw.experience === "string" ? desiredRaw.experience : "",
    topics: typeof desiredRaw.topics === "string" ? desiredRaw.topics : "",
    tone: typeof desiredRaw.tone === "string" ? desiredRaw.tone : "",
    updatedAt: typeof desiredRaw.updatedAt === "string" ? desiredRaw.updatedAt : EPOCH,
  };
  const cvRaw = asRecord(raw.cv);
  if (typeof cvRaw.mediaId === "string" && cvRaw.mediaId !== "") {
    profile.cv = {
      mediaId: cvRaw.mediaId,
      filename: typeof cvRaw.filename === "string" ? cvRaw.filename : "cv",
      importedAt: typeof cvRaw.importedAt === "string" ? cvRaw.importedAt : EPOCH,
      chars: typeof cvRaw.chars === "number" ? cvRaw.chars : 0,
    };
  }
  profile.updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : EPOCH;
  return profile;
}

function assertLength(label: string, value: string, limit: number): void {
  if (value.length > limit) {
    throw new Error(`${label} is too long (max ${limit} characters)`);
  }
}

/** Divide una lista escrita por el humano ("Python, SQL; dbt") en elementos limpios. */
export function splitProfileList(value: string): string[] {
  return value
    .split(/[,;\n|•·]+/)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9+#. ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/;
const URL_TEST_RE = /(?:https?:\/\/|www\.)[^\s),;]+|(?:linkedin\.com|github\.com)\/[^\s),;]+/i;
const URL_RE = new RegExp(URL_TEST_RE.source, "gi");
const CITY_COUNTRY_RE = /^[\p{Lu}][\p{L} .'-]{1,40},\s*[\p{L} .'-]{2,40}$/u;

const SUMMARY_HEADINGS = ["resumen", "perfil", "acerca de", "sobre mi", "about", "summary", "profile", "objetivo", "objective"];
const SKILLS_HEADINGS = ["habilidades", "competencias", "skills", "tecnologias", "technologies", "stack", "herramientas"];
const EXPERIENCE_HEADINGS = ["experiencia", "experience", "experiencia laboral", "work experience", "empleos", "historial laboral"];
const TOPICS_HEADINGS = ["temas", "temas de interes", "areas de interes", "intereses", "interests", "topics", "areas"];
const TONE_HEADINGS = ["tono", "tono de voz", "voz", "estilo", "style", "voice", "tone"];
const OTHER_HEADINGS = [
  "educacion",
  "education",
  "formacion",
  "cursos",
  "certificaciones",
  "idiomas",
  "languages",
  "proyectos",
  "projects",
  "contacto",
  "contact",
  "referencias",
];

function normalizeHeading(line: string): string {
  return line
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[:\s]+$/g, "")
    .trim();
}

function isAnyHeading(line: string): boolean {
  const heading = normalizeHeading(line);
  return [...SUMMARY_HEADINGS, ...SKILLS_HEADINGS, ...EXPERIENCE_HEADINGS, ...TOPICS_HEADINGS, ...TONE_HEADINGS, ...OTHER_HEADINGS].includes(heading);
}

function sectionBody(lines: string[], headings: string[]): string[] {
  const start = lines.findIndex((line) => headings.includes(normalizeHeading(line)));
  if (start === -1) return [];
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (isAnyHeading(line)) break;
    if (line.trim() !== "") body.push(line.trim());
  }
  return body;
}

function findLinks(text: string): string {
  const matches = text.match(URL_RE) ?? [];
  const seen = new Set<string>();
  const links: string[] = [];
  for (const match of matches) {
    const url = match.replace(/[.,;:]+$/, "");
    const key = url.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
    if (seen.has(key)) continue;
    seen.add(key);
    links.push(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  }
  return links.slice(0, 5).join(", ");
}

/**
 * Extrae datos de un CV en texto plano con heurísticas conservadoras.
 * No inventa: si un campo no aparece, queda fuera del resultado.
 */
export function extractProfileFromCv(text: string): ProfileExtraction {
  const rawLines = text.replace(/\r/g, "").split("\n");
  const lines = rawLines.map((line) => line.trim()).filter((line) => line !== "");
  const extraction: ProfileExtraction = {};
  if (lines.length === 0) return extraction;

  const links = findLinks(text);
  if (links) extraction.links = links;

  let location = "";
  const locationLabel = /^(?:ubicaci[oó]n|location|ciudad|city)\s*[:-]\s*(.+)$/i.exec(text);
  if (locationLabel?.[1]) {
    location = locationLabel[1].trim();
  } else {
    const candidate = lines.find(
      (line) => CITY_COUNTRY_RE.test(line) && !EMAIL_RE.test(line) && !URL_TEST_RE.test(line) && !/\d{4}/.test(line),
    );
    if (candidate) location = candidate;
  }
  if (location) extraction.location = location;

  const headerIndex = Math.max(
    0,
    lines.findIndex((line) => !/^(curriculum vitae|cv|hoja de vida)$/i.test(line)),
  );
  const first = lines[headerIndex] ?? "";
  const [firstPart = "", ...restParts] = first.split(/\s+[|–—]\s+|\s+-\s+/);
  const firstLooksLikeName =
    firstPart.length >= 2 &&
    firstPart.length <= 80 &&
    !EMAIL_RE.test(firstPart) &&
    !URL_TEST_RE.test(firstPart) &&
    !PHONE_RE.test(firstPart) &&
    !isAnyHeading(firstPart) &&
    !/^curriculum vitae$/i.test(firstPart) &&
    !/^cv$/i.test(firstPart);

  if (firstLooksLikeName) {
    extraction.name = firstPart.trim();
    if (restParts.length > 0) {
      const headline = restParts.join(" | ").trim();
      if (headline !== "") extraction.headline = headline;
    }
  }

  if (!extraction.headline) {
    const labelled = /^(?:titular|headline|cargo|puesto|role)\s*[:-]\s*(.+)$/im.exec(text);
    if (labelled?.[1]) {
      extraction.headline = labelled[1].trim();
    } else {
      const candidate = lines
        .slice(extraction.name ? headerIndex + 1 : headerIndex)
        .find(
          (line) =>
            line.length <= 140 &&
            !EMAIL_RE.test(line) &&
            !URL_TEST_RE.test(line) &&
            !PHONE_RE.test(line) &&
            !isAnyHeading(line) &&
            !CITY_COUNTRY_RE.test(line) &&
            !line.startsWith("•"),
        );
      if (candidate) extraction.headline = candidate;
    }
  }

  const summary = sectionBody(lines, SUMMARY_HEADINGS).join(" ");
  if (summary) {
    extraction.about = summary.slice(0, 1_500);
  } else {
    const paragraph = lines
      .slice(0, 12)
      .filter(
        (line) =>
          line.length >= 80 &&
          !EMAIL_RE.test(line) &&
          !URL_TEST_RE.test(line) &&
          !PHONE_RE.test(line) &&
          !isAnyHeading(line) &&
          !CITY_COUNTRY_RE.test(line),
      )
      .join(" ");
    if (paragraph) extraction.about = paragraph.slice(0, 1_500);
  }

  const skillsBody = sectionBody(lines, SKILLS_HEADINGS);
  const labelledSkills = /^(?:habilidades|skills|competencias|stack|herramientas)\s*[:-]\s*(.+)$/im.exec(text)?.[1];
  const skillSource = [...skillsBody, labelledSkills ?? ""].join(", ");
  const seenSkills = new Set<string>();
  const skills: string[] = [];
  for (const skill of splitProfileList(skillSource)) {
    const clean = skill.replace(/^[-*•]\s*/, "").trim();
    const key = normalizeText(clean);
    if (clean.length < 2 || clean.length > 40 || key === "" || seenSkills.has(key)) continue;
    if (EMAIL_RE.test(clean) || URL_TEST_RE.test(clean) || /^\d+$/.test(clean)) continue;
    seenSkills.add(key);
    skills.push(clean);
  }
  if (skills.length > 0) extraction.skills = skills.slice(0, 20).join(", ");

  const experienceBody = sectionBody(lines, EXPERIENCE_HEADINGS);
  if (experienceBody.length > 0) {
    extraction["experience"] = experienceBody.slice(0, 8).join("\n");
  }

  const topicsBody = sectionBody(lines, TOPICS_HEADINGS);
  if (topicsBody.length > 0) {
    const topics = [...topicsBody, ...splitProfileList(topicsBody.join(", "))];
    const seenTopics = new Set<string>();
    const cleaned: string[] = [];
    for (const t of topics) {
      const clean = t.replace(/^[-*•]\s*/, "").trim();
      const key = normalizeText(clean);
      if (clean.length < 2 || clean.length > 60 || key === "" || seenTopics.has(key)) continue;
      seenTopics.add(key);
      cleaned.push(clean);
    }
    if (cleaned.length > 0) extraction["topics"] = cleaned.slice(0, 15).join(", ");
  }

  const toneBody = sectionBody(lines, TONE_HEADINGS);
  const firstTone = toneBody[0];
  if (firstTone) {
    extraction["tone"] = firstTone.slice(0, 200);
  }

  // El correo y el teléfono no se publican: se conservan en el CV, no en el perfil.
  return extraction;
}

function sameValue(a: string, b: string): boolean {
  return normalizeText(a) === normalizeText(b);
}

function suggestion(
  field: ProfileFieldName,
  before: string,
  after: string,
  reason: string,
): ProfileSuggestion {
  return {
    id: field,
    field,
    label: FIELD_LABELS[field],
    severity: before.trim() === "" ? "missing" : "improve",
    before,
    after,
    reason,
  };
}

/**
 * Compara el perfil actual con el perfil deseado y propone textos concretos.
 * Determinista: mismas entradas, mismas sugerencias.
 */
export function compareProfile(profile: Profile): ProfileSuggestion[] {
  const desired = profile.desired;
  const suggestions: ProfileSuggestion[] = [];
  const desiredRoles = splitProfileList(desired.roles);
  const desiredSkills = splitProfileList(desired.skills);
  const currentSkills = splitProfileList(profile.skills.value);

  if (desired.headline.trim() !== "" && !sameValue(desired.headline, profile.headline.value)) {
    suggestions.push(
      suggestion(
        "headline",
        profile.headline.value,
        desired.headline.trim(),
        "Tu perfil deseado pide un titular distinto. Es lo primero que ve quien visita tu perfil.",
      ),
    );
  } else if (profile.headline.value.trim() === "" && desiredRoles.length > 0) {
    suggestions.push(
      suggestion(
        "headline",
        "",
        desiredRoles.join(" · "),
        "Te falta titular. Estas palabras clave describen el perfil al que apuntas.",
      ),
    );
  }

  if (desired.about.trim() !== "" && !sameValue(desired.about, profile.about.value)) {
    suggestions.push(
      suggestion(
        "about",
        profile.about.value,
        desired.about.trim(),
        "Tu perfil deseado tiene un 'Acerca de' distinto al actual.",
      ),
    );
  } else if (desired.about.trim() === "" && profile.about.value.trim().length < 120) {
    const headline = profile.headline.value.trim();
    const roles = desiredRoles.length > 0 ? desiredRoles : splitProfileList(profile.skills.value).slice(0, 3);
    const skills = desiredSkills.length > 0 ? desiredSkills : currentSkills;
    const parts = [
      headline === "" ? "" : `${headline}.`,
      roles.length > 0 ? `Me interesa trabajar en ${roles.join(", ")}.` : "",
      skills.length > 0 ? `Herramientas y temas: ${skills.slice(0, 8).join(", ")}.` : "",
    ].filter((part) => part !== "");
    if (parts.length > 0) {
      suggestions.push(
        suggestion(
          "about",
          profile.about.value,
          parts.join(" "),
          "Tu 'Acerca de' es corto. Un resumen de 3 a 5 líneas ayuda a que te encuentren.",
        ),
      );
    }
  }

  if (desiredSkills.length > 0) {
    const currentKeys = new Set(currentSkills.map(normalizeText));
    const missing = desiredSkills.filter((skill) => !currentKeys.has(normalizeText(skill)));
    if (missing.length > 0) {
      suggestions.push(
        suggestion(
          "skills",
          profile.skills.value,
          [...currentSkills, ...missing].join(", "),
          `Faltan habilidades del perfil deseado: ${missing.join(", ")}.`,
        ),
      );
    }
  }

  if (desired.location.trim() !== "" && !sameValue(desired.location, profile.location.value)) {
    suggestions.push(
      suggestion(
        "location",
        profile.location.value,
        desired.location.trim(),
        "La ubicación del perfil deseado no coincide con la actual.",
      ),
    );
  }

  if (desired.experience.trim() !== "" && !sameValue(desired.experience, profile.experience.value)) {
    suggestions.push(
      suggestion(
        "experience",
        profile.experience.value,
        desired.experience.trim(),
        "Tu experiencia objetivo no coincide con la actual.",
      ),
    );
  }

  if (desired.topics.trim() !== "" && !sameValue(desired.topics, profile.topics.value)) {
    suggestions.push(
      suggestion(
        "topics",
        profile.topics.value,
        desired.topics.trim(),
        "Tus temas de interés objetivo no coinciden con los actuales.",
      ),
    );
  }

  if (desired.tone.trim() !== "" && !sameValue(desired.tone, profile.tone.value)) {
    suggestions.push(
      suggestion(
        "tone",
        profile.tone.value,
        desired.tone.trim(),
        "Tu tono de voz objetivo no coincide con el actual.",
      ),
    );
  }

  return suggestions;
}

class FileProfileStore implements ProfileStore {
  private readonly filePath: string;

  constructor(storageDir: string) {
    this.filePath = path.join(storageDir, "profile.json");
  }

  async get(): Promise<Profile> {
    return normalizeProfile(await readJsonFile<unknown>(this.filePath, {}));
  }

  async update(patch: ProfileDraft, source: ProfileSource = "manual", now = new Date()): Promise<Profile> {
    return withFileLock(this.filePath, async () => {
      const profile = normalizeProfile(await readJsonFile<unknown>(this.filePath, {}));
      const updatedAt = now.toISOString();
      for (const field of PROFILE_FIELDS) {
        const value = patch[field];
        if (value === undefined) continue;
        const clean = value.trim();
        assertLength(FIELD_LABELS[field], clean, FIELD_LIMITS[field]);
        profile[field] = { value: clean, source, updatedAt };
      }
      profile.updatedAt = updatedAt;
      await writeJsonFile(this.filePath, profile);
      return profile;
    });
  }

  async setDesired(patch: Partial<Omit<DesiredProfile, "updatedAt">>, now = new Date()): Promise<Profile> {
    return withFileLock(this.filePath, async () => {
      const profile = normalizeProfile(await readJsonFile<unknown>(this.filePath, {}));
      for (const key of Object.keys(DESIRED_LIMITS) as (keyof typeof DESIRED_LIMITS)[]) {
        const value = patch[key];
        if (value === undefined) continue;
        const clean = value.trim();
        assertLength(`Desired ${key}`, clean, DESIRED_LIMITS[key]);
        profile.desired[key] = clean;
      }
      profile.desired.updatedAt = now.toISOString();
      profile.updatedAt = profile.desired.updatedAt;
      await writeJsonFile(this.filePath, profile);
      return profile;
    });
  }

  async importCv(
    text: string,
    cv: { mediaId: string; filename: string },
    now = new Date(),
  ): Promise<CvImportResult> {
    const extraction = extractProfileFromCv(text);
    return withFileLock(this.filePath, async () => {
      const profile = normalizeProfile(await readJsonFile<unknown>(this.filePath, {}));
      const updatedAt = now.toISOString();
      const filled: ProfileFieldName[] = [];
      const skipped: ProfileFieldName[] = [];

      for (const field of PROFILE_FIELDS) {
        const extracted = extraction[field];
        if (extracted === undefined || extracted.trim() === "") continue;
        const clean = extracted.trim();
        const current = profile[field];
        if (current.value.trim() === "" || current.source === "cv") {
          profile[field] = { value: clean, source: "cv", updatedAt };
          filled.push(field);
        } else if (!sameValue(current.value, clean)) {
          skipped.push(field);
        }
      }

      profile.cv = { mediaId: cv.mediaId, filename: cv.filename, importedAt: updatedAt, chars: text.length };
      profile.updatedAt = updatedAt;
      await writeJsonFile(this.filePath, profile);

      return {
        profile,
        filled,
        skipped,
        extraction: {
          chars: text.length,
          fields: PROFILE_FIELDS.filter((field) => {
            const value = extraction[field];
            return value !== undefined && value.trim() !== "";
          }),
        },
      };
    });
  }
}

export function createProfileStore(storageDir?: string): ProfileStore {
  return new FileProfileStore(storageDir ?? loadConfig().storageDir);
}
