"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Gift, Loader2 } from "lucide-react";
import Link from "@/components/shared/site-link";
import { Navbar } from "@/components/shared/navbar";
import { Footer } from "@/components/shared/footer";
import { DialCodeToggle } from "@/components/shared/dial-code-toggle";
import { useVisitorCountry } from "@/components/shared/visitor-country";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trackEvent } from "@/lib/analytics";
import { COUNTRIES } from "@/lib/countries";
import { dialCountryFor } from "@/lib/phone-field";
import { STORY_MAX, STORY_PUBLISH, STORY_STAGES, checkStory, type StoryField } from "@/lib/success-story";
import { cn } from "@/lib/utils";

const EMPTY: Record<StoryField, string> = { name: "", phone: "", stage: "", story: "", publish: "" };

/** Public «احكوا لنا قصتكم» page (/story): where the social media link lands */
export function StoryForm() {
  const [country, setCountry] = useState(useVisitorCountry());
  const [form, setForm] = useState(EMPTY);
  const [website, setWebsite] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<{ message: string; field: StoryField | null } | null>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);
  const cfg = COUNTRIES[country];

  // The form is gone after sending: move to the thank-you, which is above where the button was
  useEffect(() => {
    if (status !== "sent") return;
    window.scrollTo({ top: 0 });
    sentRef.current?.focus({ preventScroll: true });
  }, [status]);

  function set(field: StoryField, value: string) {
    setForm((f) => ({ ...f, [field]: value }));
    if (error?.field === field) setError(null);
  }

  function fail(message: string, field: StoryField | null) {
    setError({ message, field });
    setStatus("idle");
    if (field) (document.getElementById(field) ?? document.querySelector<HTMLElement>(`input[name="${field}"]`))?.focus();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (status === "sending") return;
    const checked = checkStory(form, country);
    if (!checked.ok) return fail(checked.message, checked.field);
    setStatus("sending");
    setError(null);
    try {
      const res = await fetch("/api/stories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, website, country }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return fail(data.error || "تعذّر إرسال القصة. يمكنكم المحاولة مرة أخرى.", data.field ?? null);
      }
      trackEvent("story_submit");
      setStatus("sent");
    } catch {
      fail("تعذّر الاتصال. يمكنكم التحقق من الإنترنت والمحاولة مرة أخرى.", null);
    }
  }

  const errorProps = (field: StoryField) =>
    error?.field === field ? { "aria-invalid": true as const, "aria-describedby": `${field}-error` } : {};
  const errorText = (field: StoryField) =>
    error?.field === field && (
      <p id={`${field}-error`} role="alert" className="text-sm text-destructive">
        {error.message}
      </p>
    );

  return (
    <>
      <Navbar />
      <main id="main" tabIndex={-1} className="min-h-[70vh] bg-background px-4 pb-16 pt-24 sm:pt-28">
        <div className="mx-auto max-w-xl space-y-5">
          <section className="landing-night relative overflow-hidden rounded-3xl px-5 py-7 text-white shadow-lg shadow-primary/20 sm:px-7 sm:py-9">
            <div className="landing-khatam absolute inset-0" aria-hidden />
            {status === "sent" ? (
              <div className="relative space-y-3" role="status">
                <CheckCircle2 className="size-10 text-accent" aria-hidden />
                <h1 ref={sentRef} tabIndex={-1} className="font-display text-2xl leading-snug outline-none sm:text-3xl">
                  وصلتنا قصتكم
                </h1>
                <p className="leading-relaxed text-white/80">
                  شكراً لأنكم شاركتمونا فرحتكم. أنتم الآن في السحب، وسنتواصل مع الفائزين على رقم ال{cfg.words.phone}.
                </p>
              </div>
            ) : (
              <div className="relative space-y-3">
                <h1 className="font-display text-3xl leading-snug sm:text-4xl">احكوا لنا قصتكم</h1>
                <p className="leading-relaxed text-white/80">بدأت حكايتكم من نصيبك؟ نحب أن نسمعها.</p>
                <p className="flex items-center gap-2 font-semibold text-accent">
                  <Gift className="size-5 shrink-0" aria-hidden />
                  كل من يشارك قصته يدخل السحب على الجوائز
                </p>
              </div>
            )}
          </section>

          {status === "sent" ? (
            <Button asChild variant="outline" size="lg" className="h-12 w-full rounded-xl text-base">
              <Link href="/">إلى الصفحة الرئيسية</Link>
            </Button>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-6 rounded-3xl border border-border/60 bg-card p-5 sm:p-7">
              {/* Honeypot: hidden from people and screen readers */}
              <div className="hidden" aria-hidden="true">
                <label htmlFor="website">Website</label>
                <input id="website" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
              </div>

              <div className="space-y-2">
                <Label htmlFor="name">الاسم الكامل</Label>
                <Input
                  id="name"
                  autoComplete="name"
                  maxLength={80}
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  className="h-12 rounded-xl text-base"
                  {...errorProps("name")}
                />
                {errorText("name")}
              </div>

              <div className="space-y-2">
                <Label htmlFor="phone">رقم ال{cfg.words.phone}</Label>
                <div className="relative" dir="ltr">
                  <DialCodeToggle country={country} onChange={setCountry} className="absolute inset-y-0 left-1 z-10 my-auto" />
                  <Input
                    id="phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder={cfg.phone.placeholder}
                    value={form.phone}
                    onChange={(e) => {
                      set("phone", e.target.value);
                      setCountry((c) => dialCountryFor(e.target.value, c));
                    }}
                    className="h-12 rounded-xl pl-28 text-left text-base"
                    {...errorProps("phone")}
                  />
                </div>
                {errorText("phone") || (
                  <p className="text-sm text-muted-foreground">لا ننشر رقمكم. نستخدمه للتواصل معكم إذا فزتم أو بخصوص قصتكم.</p>
                )}
              </div>

              <Choices
                name="stage"
                legend="إلى أين وصلتم؟"
                options={STORY_STAGES}
                value={form.stage}
                onChange={(v) => set("stage", v)}
                className="grid-cols-2"
                describedBy={error?.field === "stage" ? "stage-error" : undefined}
              >
                {errorText("stage")}
              </Choices>

              <div className="space-y-2">
                <Label htmlFor="story">قصتكم</Label>
                <textarea
                  id="story"
                  rows={8}
                  maxLength={STORY_MAX}
                  placeholder="كيف تعارفتم؟ وما اللحظة التي عرفتم فيها أن هذا هو النصيب؟"
                  value={form.story}
                  onChange={(e) => set("story", e.target.value)}
                  className="w-full rounded-xl border border-input bg-transparent px-3 py-3 text-base leading-relaxed outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive"
                  {...errorProps("story")}
                />
                {errorText("story")}
              </div>

              <Choices
                name="publish"
                legend="هل يمكننا نشر قصتكم؟"
                options={STORY_PUBLISH}
                value={form.publish}
                onChange={(v) => set("publish", v)}
                describedBy={error?.field === "publish" ? "publish-error" : "publish-hint"}
              >
                {errorText("publish") || (
                  <p id="publish-hint" className="text-sm text-muted-foreground">
                    اختياركم لا يؤثر على دخول السحب.
                  </p>
                )}
              </Choices>

              {error && !error.field && (
                <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                  {error.message}
                </p>
              )}

              <div className="space-y-3">
                <Button type="submit" size="lg" disabled={status === "sending"} className="h-12 w-full rounded-xl text-base font-bold">
                  {status === "sending" && <Loader2 className="size-4 animate-spin" aria-hidden />}
                  إرسال القصة ودخول السحب
                </Button>
                <p className="text-center text-sm text-muted-foreground">
                  لكل رقم فرصة واحدة في السحب.{" "}
                  <Link href="/privacy" className="underline underline-offset-4 hover:text-foreground">
                    سياسة الخصوصية
                  </Link>
                </p>
              </div>
            </form>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}

/** One question with large radio rows */
function Choices({
  name,
  legend,
  options,
  value,
  onChange,
  className,
  describedBy,
  children,
}: {
  name: StoryField;
  legend: string;
  options: Record<string, { ar: string }>;
  value: string;
  onChange: (v: string) => void;
  className?: string;
  describedBy?: string;
  children?: React.ReactNode;
}) {
  return (
    <fieldset className="space-y-2" aria-describedby={describedBy}>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className={cn("grid gap-2", className)}>
        {Object.entries(options).map(([key, { ar }]) => (
          <label
            key={key}
            className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-input px-3 py-2 text-base has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:checked]:font-semibold has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50"
          >
            <input type="radio" name={name} value={key} checked={value === key} onChange={() => onChange(key)} className="size-4 shrink-0 accent-primary outline-none" />
            {ar}
          </label>
        ))}
      </div>
      {children}
    </fieldset>
  );
}
