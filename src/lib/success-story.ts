/**
 * The success-story form (/story): its choices and rules, zod-free, so the public page and the API use the same check.
 * The wording speaks to the couple («احكوا لنا»), which also keeps it gender-neutral.
 */
import { COUNTRIES, type CountryCode } from "@/lib/countries";
import { isValidPhone } from "@/lib/phone";

export const STORY_PATH = "/story";
export const STORY_MIN = 30;
export const STORY_MAX = 3000;

/** Where the couple is now: `ar` on the form, `en` in admin */
export const STORY_STAGES = {
  GETTING_TO_KNOW: { ar: "تعارف جاد", en: "Getting to know each other" },
  ENGAGED: { ar: "خطوبة", en: "Engaged" },
  CONTRACT: { ar: "عقد قران", en: "Marriage contract" },
  MARRIED: { ar: "زواج", en: "Married" },
} as const;
export type StoryStage = keyof typeof STORY_STAGES;

/** What Naseebak may do with the story. It never changes the chance in the draw */
export const STORY_PUBLISH = {
  FIRST_NAME: { ar: "نعم، بالاسم الأول فقط", en: "Yes, with first name" },
  ANONYMOUS: { ar: "نعم، بدون أسماء", en: "Yes, without names" },
  NO: { ar: "لا، تبقى بيننا", en: "No" },
} as const;
export type StoryPublish = keyof typeof STORY_PUBLISH;

export interface StoryInput {
  name: string;
  phone: string;
  stage: StoryStage;
  story: string;
  publish: StoryPublish;
}
export type StoryField = keyof StoryInput;

const isKey = <T extends object>(map: T, v: unknown): v is keyof T => typeof v === "string" && Object.hasOwn(map, v);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The cleaned form, or its first problem in field order */
export function checkStory(
  raw: Partial<Record<StoryField, unknown>>,
  country: CountryCode,
): { ok: true; value: StoryInput } | { ok: false; field: StoryField; message: string } {
  const bad = (field: StoryField, message: string) => ({ ok: false as const, field, message });
  const cfg = COUNTRIES[country];
  const name = text(raw.name);
  if (name.length < 2) return bad("name", "يرجى كتابة الاسم");
  if (name.length > 80) return bad("name", "الاسم طويل جداً");
  const phone = text(raw.phone);
  if (!isValidPhone(phone, country)) return bad("phone", `رقم ال${cfg.words.phone} غير صالح. مثال: ${cfg.phone.example}`);
  if (!isKey(STORY_STAGES, raw.stage)) return bad("stage", "يرجى اختيار المرحلة التي وصلتم إليها");
  const story = text(raw.story);
  if (story.length < STORY_MIN) return bad("story", `القصة قصيرة، يرجى كتابة ${STORY_MIN} حرفاً على الأقل`);
  if (story.length > STORY_MAX) return bad("story", `القصة طويلة، الحد الأقصى ${STORY_MAX} حرف`);
  if (!isKey(STORY_PUBLISH, raw.publish)) return bad("publish", "يرجى اختيار ما إذا كان بإمكاننا نشر القصة");
  return { ok: true, value: { name, phone, stage: raw.stage, story, publish: raw.publish } };
}
