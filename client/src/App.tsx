// আমলখাতা — সম্পূর্ণ বাংলা রমজান সহায়িকা।
// জেলা অনুযায়ী সেহরি-ইফতার ও নামাজের সময় (ইসলামিক ফাউন্ডেশনের ১৮° পদ্ধতি),
// লাইভ কাউন্টডাউন, সেহরির অ্যালার্ম, রমজানের ক্যালেন্ডার, রোজা ট্র্যাকার,
// কোরআন খতম প্ল্যান, তসবিহ, দোয়া-হাদিস, যাকাত-ফিতরা ক্যালকুলেটর এবং
// শুধু অ্যাডমিনের জন্য ব্যবহার-পরিসংখ্যান।

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, SpaceActionError, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import { DISTRICTS, findDistrict } from "./districts";
import { ASHRAS, DHIKRS, DUAS, FITRA_RATES, HADITHS, KHATAM_PLAN, ashraOfDay, hadithTopic } from "./content";
import {
  alreadyFired,
  hadithNotification,
  hadithSlotsForDay,
  markFired,
  notificationPermission,
  requestNotificationPermission,
  showNotification,
} from "./notify";
import {
  cancelAllNative,
  isNativeShell,
  nativeCheckPermission,
  nativeExactAlarmState,
  nativeOpenExactAlarmSettings,
  nativeRequestPermission,
  nativeShowNow,
  setNotificationTapHandler,
  syncNativeSchedule,
  type NativePermState,
  type WaqtHadithRoute,
} from "./native-notify";
import { PRAYER_HADITHS, WAQTS, prayerHadithIndex } from "./prayer-hadiths";
import { readCache, writeCache } from "./cache";
import QuranTab from "./QuranTab";
import QiblaCompass from "./QiblaCompass";
import { EVENING_ADHKAR, MORNING_ADHKAR, type AdhkarItem } from "./adhkar";
import { specialFastForDay, specialFastLabel } from "./fasting-days";
import { importantDayForDay, importantDayLabel } from "./important-days";
import { ASMAUL_HUSNA, ASMAUL_ONLINE_URL } from "./asmaul-husna";
import heroImg from "./assets/media-generation-ramadan-hero-0-dc19abcf-fa4f-498d-a1b9-adca3aa3bdef.webp";
import mosqueImg from "./assets/mosque-dusk.jpg";

const FIELDS = actionFields<typeof Actions>();

setFailureNoticeText((error) => {
  // সার্ভার সত্যিকারের ত্রুটি ফেরত দিলে (SpaceActionError) তার বার্তাই দেখাই —
  // বাংলায় থাকলে হুবহু, না থাকলে জেনেরিক বাংলা বার্তা। কিন্তু নেটওয়ার্কের
  // ক্ষণিক ত্রুটি (fetch ব্যর্থ, timeout, abort — SpaceActionError নয়) হলে
  // কোনো নোটিস দেখাই না: অ্যাপ ক্যাশ থেকে চলতে থাকে, সংযোগ ফিরলেই নিজে
  // নিজে ঠিক হয়ে যায় — ভয়-দেখানো টোস্টের দরকার নেই।
  if (error instanceof SpaceActionError) {
    const m = error.message ?? "";
    return /[\u0980-\u09FF]/.test(m) ? m : "কিছু সমস্যা হয়েছে — আবার চেষ্টা করুন";
  }
  return null;
});

type User = ApiResponse<typeof api, "me">["user"] & object;
type DayInfo = ApiResponse<typeof api, "getDayTimings">["day"];

// ---------- prayer tracker shared bits ----------
type WaqtKey = "fajr" | "dhuhr" | "asr" | "maghrib" | "isha";
const WAQT_ORDER: WaqtKey[] = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
const WAQT_DEFS: { key: WaqtKey; name: string }[] = [
  { key: "fajr", name: "ফজর" },
  { key: "dhuhr", name: "যোহর" },
  { key: "asr", name: "আসর" },
  { key: "maghrib", name: "মাগরিব" },
  { key: "isha", name: "ইশা" },
];
const WEEKDAY_SHORT_BN = ["রবি", "সোম", "মঙ্গল", "বুধ", "বৃহ", "শুক্র", "শনি"];

// ---------- Bengali helpers ----------

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
function bn(n: number | string): string {
  return String(n).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)] ?? d);
}
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
function ordinalBn(n: number): string {
  const map: Record<number, string> = {
    1: "১ম", 2: "২য়", 3: "৩য়", 4: "৪র্থ", 5: "৫ম",
    6: "৬ষ্ঠ", 7: "৭ম", 8: "৮ম", 9: "৯ম", 10: "১০ম",
  };
  return map[n] ?? `${bn(n)}তম`;
}
function periodOf(h: number): string {
  if (h < 4) return "রাত";
  if (h < 6) return "ভোর";
  if (h < 12) return "সকাল";
  if (h < 15) return "দুপুর";
  if (h < 18) return "বিকাল";
  if (h < 19) return "সন্ধ্যা";
  return "রাত";
}
/** "05:19" -> "ভোর ৫:১৯" */
function fmtTime(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${periodOf(h)} ${bn(h12)}:${bn(pad2(m))}`;
}
const MONTHS_BN: Record<string, string> = {
  Jan: "জানুয়ারি", Feb: "ফেব্রুয়ারি", Mar: "মার্চ", Apr: "এপ্রিল",
  May: "মে", Jun: "জুন", Jul: "জুলাই", Aug: "আগস্ট",
  Sep: "সেপ্টেম্বর", Oct: "অক্টোবর", Nov: "নভেম্বর", Dec: "ডিসেম্বর",
};
const HIJRI_MONTHS_BN: Record<number, string> = {
  1: "মুহাররম", 2: "সফর", 3: "রবিউল আউয়াল", 4: "রবিউস সানি",
  5: "জুমাদাল উলা", 6: "জুমাদাল আখিরা", 7: "রজব", 8: "শাবান",
  9: "রমজান", 10: "শাওয়াল", 11: "জিলকদ", 12: "জিলহজ",
};
const WEEKDAYS_BN: Record<string, string> = {
  Monday: "সোমবার", Tuesday: "মঙ্গলবার", Wednesday: "বুধবার",
  Thursday: "বৃহস্পতিবার", Friday: "শুক্রবার", Saturday: "শনিবার", Sunday: "রবিবার",
};
/** DayInfo -> "৮ ফেব্রুয়ারি ২০২৭, সোমবার" */
function fmtDateBn(day: DayInfo): string {
  const parts = day.gregorianLabel.split(" "); // "08 Feb 2027"
  const d = parts[0] ?? "";
  const mon = MONTHS_BN[parts[1] ?? ""] ?? parts[1] ?? "";
  const y = parts[2] ?? "";
  const wd = WEEKDAYS_BN[day.weekdayEn] ?? day.weekdayEn;
  return `${bn(Number(d))} ${mon} ${bn(y)}, ${wd}`;
}
function dhakaNow(): Date {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + 6 * 3600 * 1000);
}
function isoOf(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function addDaysISO(iso: string, n: number): string {
  const [y = 2027, m = 1, d = 1] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}
function diffDaysISO(fromISO: string, toISO: string): number {
  const a = Date.parse(`${fromISO}T00:00:00Z`);
  const b = Date.parse(`${toISO}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}
/** Dhaka wall-clock time -> absolute ms */
function timeToMs(iso: string, hhmm: string): number {
  const [y = 2027, m = 1, d = 1] = iso.split("-").map(Number);
  const [hh = 0, mm = 0] = hhmm.split(":").map(Number);
  return Date.UTC(y, m - 1, d, hh - 6, mm, 0);
}
function money(n: number): string {
  return `৳${bn(Math.round(n).toLocaleString("en-IN"))}`;
}
const MONTHS_FULL_BN = [
  "জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন",
  "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর",
];
/** ISO timestamp -> "২৫ ফেব্রুয়ারি ২০২৬" */
function fmtISODateBn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${bn(d.getUTCDate())} ${MONTHS_FULL_BN[d.getUTCMonth()] ?? ""} ${bn(d.getUTCFullYear())}`;
}

/** Persists a query's latest successful response to the on-device cache. */
function usePersistCache(key: string | null, data: unknown) {
  useEffect(() => {
    if (key && data !== undefined) writeCache(key, data);
  }, [key, data]);
}

// ---------- Sehri alarm sound ----------

let sharedAudio: AudioContext | null = null;
function playAlarmSound() {
  try {
    sharedAudio ??= new AudioContext();
    const ctx = sharedAudio;
    void ctx.resume();
    const start = ctx.currentTime;
    for (let i = 0; i < 8; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = i % 2 === 0 ? 880 : 660;
      gain.gain.setValueAtTime(0.0001, start + i * 0.45);
      gain.gain.exponentialRampToValueAtTime(0.5, start + i * 0.45 + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.45 + 0.4);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start + i * 0.45);
      osc.stop(start + i * 0.45 + 0.42);
    }
    navigator.vibrate?.([300, 100, 300, 100, 300]);
  } catch {
    // sound is best-effort; the on-screen banner still shows
  }
}

// ---------- small UI pieces ----------

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`card-pro p-4 ${className}`}>
      {children}
    </section>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="font-display-bn flex items-center gap-2.5 text-lg font-bold text-[var(--text)]">
      <span className="title-chip" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="var(--gold)">
          <path d="M20.6 14.2A8.8 8.8 0 0 1 9.8 3.4a.6.6 0 0 0-.8-.8 10.5 10.5 0 1 0 12.4 12.4.6.6 0 0 0-.8-.8Z" />
        </svg>
      </span>
      <span>{children}</span>
    </h2>
  );
}

const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)] outline-none focus:border-[var(--gold)]";
const primaryBtn =
  "w-full rounded-lg bg-[var(--accent)] px-4 py-2.5 font-semibold text-white shadow-[0_5px_16px_-5px_rgba(11,61,46,0.6)] disabled:opacity-50";
const ghostBtn =
  "rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium text-[var(--text)] shadow-sm";

/** Mirrors the server's canonicalPhone: ০১…, 01…, +8801…, spaces — সব একই নম্বর। */
const BN_DIGIT_CHARS: Record<string, string> = {
  "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4",
  "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9",
};
function normalizePhoneInput(raw: string): string {
  const latin = raw.replace(/[০-৯]/g, (ch) => BN_DIGIT_CHARS[ch] ?? ch);
  let digits = latin.replace(/\D/g, "");
  if (digits.startsWith("880") && digits.length >= 13) digits = `0${digits.slice(3)}`;
  else if (digits.length === 10 && digits.startsWith("1")) digits = `0${digits}`;
  return digits;
}

// ---------- auth screen ----------

/** Amal state the standalone API embeds in login/register/me responses. */
export interface AuthStateSeed {
  roza: { day: number; status: "kept" | "qaza" }[];
  khatamDays: number[];
  tasbih: { dhikr: string; count: number }[];
  prayers: { dateISO: string; waqts: WaqtKey[] }[];
}

type MeUser = NonNullable<ApiResponse<typeof api, "me">["user"]>;

export interface AuthResult {
  token: string;
  user: MeUser;
  state?: AuthStateSeed;
  stateYear?: number;
}

/**
 * One automatic retry for auth calls — but only when the failure looks
 * like a network hiccup (fetch failed / timeout / abort). A server-sent
 * error (SpaceActionError, e.g. wrong password) is never retried: its
 * Bengali message is the real answer and must reach the user at once.
 * On a cold first open the backend may need a couple of seconds to wake
 * its storage reads; the retry means the user usually never sees that
 * first failure at all.
 */
async function withAuthRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SpaceActionError) throw e;
    await new Promise((r) => setTimeout(r, 900));
    return await fn();
  }
}

function AuthScreen({
  onAuthed,
}: {
  onAuthed: (a: AuthResult) => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [districtEn, setDistrictEn] = useState("Jamalpur");
  const [error, setError] = useState("");

  const register = useMutation({
    mutationFn: async (p: string) => await withAuthRetry(() => api.register({ name, phone: p, password, districtEn })),
    onSuccess: (d) => onAuthed(d as unknown as AuthResult),
    onError: (e) => setError(e instanceof Error ? e.message : "অ্যাকাউন্ট তৈরি হয়নি"),
  });
  const login = useMutation({
    mutationFn: async (p: string) => await withAuthRetry(() => api.login({ phone: p, password })),
    onSuccess: (d) => onAuthed(d as unknown as AuthResult),
    onError: (e) => setError(e instanceof Error ? e.message : "লগইন হয়নি"),
  });

  function submit(ev: React.FormEvent) {
    ev.preventDefault();
    if (busy) return; // double-tap / double-submit guard
    setError("");
    const cleanPhone = normalizePhoneInput(phone);
    if (cleanPhone.length < 11) return setError("সঠিক মোবাইল নম্বর দিন (কমপক্ষে ১১ সংখ্যার)");
    if (mode === "register") {
      if (name.trim().length < 2) return setError("আপনার নাম লিখুন");
      if (password.length < 4) return setError("পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে");
      register.mutate(cleanPhone);
    } else {
      if (!password) return setError("পাসওয়ার্ড দিন");
      login.mutate(cleanPhone);
    }
  }

  const busy = register.isPending || login.isPending;

  return (
    <div className="mx-auto w-full max-w-md px-4 pb-10">
      <img
        src={heroImg}
        alt="সবুজ আকাশে সোনালি অর্ধচন্দ্র, তারা আর মসজিদের ছায়া — রমজানের চিত্র"
        className="mt-4 h-44 w-full rounded-[var(--radius)] object-cover shadow-[0_4px_18px_rgba(11,61,46,0.25)] ring-1 ring-[var(--gold)]/40"
      />
      <h1 className="font-display-bn mt-4 text-center text-3xl font-bold text-[var(--text)]">আমলখাতা</h1>
      <div aria-hidden="true" className="mx-auto mt-2 flex items-center justify-center gap-1.5">
        <span className="h-px w-10 bg-[var(--gold)]" />
        <svg width="13" height="13" viewBox="0 0 24 24" fill="var(--gold)"><path d="M20.6 14.2A8.8 8.8 0 0 1 9.8 3.4a.6.6 0 0 0-.8-.8 10.5 10.5 0 1 0 12.4 12.4.6.6 0 0 0-.8-.8Z" /></svg>
        <span className="h-px w-10 bg-[var(--gold)]" />
      </div>
      <p className="mt-1 text-center text-[var(--dim)]">
        আপনার জেলার সেহরি-ইফতারের সময়, রোজা ট্র্যাকার, দোয়া ও হাদিস — সম্পূর্ণ বাংলায়, কোনো বিজ্ঞাপন ছাড়া।
      </p>

      <div className="mt-5 grid grid-cols-2 gap-2" role="tablist" aria-label="লগইন বা সাইন আপ">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "login"}
          onClick={() => { setMode("login"); setError(""); }}
          className={mode === "login" ? primaryBtn : ghostBtn}
        >
          লগইন
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "register"}
          onClick={() => { setMode("register"); setError(""); }}
          className={mode === "register" ? primaryBtn : ghostBtn}
        >
          সাইন আপ
        </button>
      </div>

      <form onSubmit={submit} className="mt-4 space-y-3">
        {mode === "register" && (
          <div>
            <label htmlFor="auth-name" className="mb-1 block text-sm font-medium">আপনার নাম</label>
            <input id="auth-name" {...FIELDS.register.name} className={inputCls} value={name}
              onChange={(e) => setName(e.target.value)} placeholder="যেমন: মোঃ তুহিন" autoComplete="name" />
          </div>
        )}
        <div>
          <label htmlFor="auth-phone" className="mb-1 block text-sm font-medium">মোবাইল নম্বর</label>
          <input id="auth-phone" {...FIELDS.register.phone} className={inputCls} value={phone}
            onChange={(e) => setPhone(e.target.value)} placeholder="01XXXXXXXXX" inputMode="tel" autoComplete="tel" />
          {mode === "login" && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              আগে যে নম্বর দিয়ে অ্যাকাউন্ট খুলেছিলেন, সেই নম্বর ও পাসওয়ার্ড দিয়েই লগইন হবে — নম্বরটা 01…, +8801… বা বাংলা সংখ্যায় লিখলেও চলবে।
            </p>
          )}
        </div>
        <div>
          <label htmlFor="auth-pass" className="mb-1 block text-sm font-medium">পাসওয়ার্ড</label>
          <input id="auth-pass" {...FIELDS.register.password} type="password" className={inputCls} value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="পাসওয়ার্ড লিখুন"
            autoComplete={mode === "register" ? "new-password" : "current-password"} />
        </div>
        {mode === "register" && (
          <div>
            <label htmlFor="auth-district" className="mb-1 block text-sm font-medium">আপনার জেলা</label>
            <select id="auth-district" className={inputCls} value={districtEn}
              onChange={(e) => setDistrictEn(e.target.value)} aria-label="আপনার জেলা">
              {DISTRICTS.map((d) => (
                <option key={d.en} value={d.en}>{d.bn}</option>
              ))}
            </select>
            <p className="mt-1 text-sm text-[var(--dim)]">জেলা অনুযায়ী সেহরি-ইফতারের সময় দেখানো হবে। পরে সেটিংস থেকে বদলাতে পারবেন।</p>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-200">{error}</p>}
        <button type="submit" disabled={busy} className={primaryBtn}>
          {busy ? (mode === "register" ? "অ্যাকাউন্ট খোলা হচ্ছে…" : "লগইন হচ্ছে…") : mode === "register" ? "অ্যাকাউন্ট খুলুন" : "লগইন করুন"}
        </button>
      </form>
      <p className="mt-4 text-center text-sm text-[var(--dim)]">
        অ্যাকাউন্টে আপনার জেলা, রোজা ট্র্যাকার আর সেটিংস সেভ থাকবে — যেকোনো ফোন থেকে লগইন করলেই পাবেন।
      </p>
    </div>
  );
}

// ---------- countdown ----------

function useNowTick(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Countdown({ today, tomorrow }: { today: DayInfo; tomorrow?: DayInfo }) {
  const now = useNowTick(1000);
  const event = useMemo(() => {
    const fajrT = timeToMs(today.dateISO, today.timings.fajr);
    const maghT = timeToMs(today.dateISO, today.timings.maghrib);
    if (now < fajrT) {
      return { label: today.isRamadan ? "সেহরি শেষ হতে বাকি" : "ফজরের ওয়াক্ত হতে বাকি", at: fajrT };
    }
    if (now < maghT) {
      return { label: today.isRamadan ? "ইফতার হতে বাকি" : "মাগরিবের ওয়াক্ত হতে বাকি", at: maghT };
    }
    if (tomorrow) {
      return {
        label: tomorrow.isRamadan ? "আগামীকালের সেহরি শেষ হতে বাকি" : "আগামীকালের ফজর হতে বাকি",
        at: timeToMs(tomorrow.dateISO, tomorrow.timings.fajr),
      };
    }
    return null;
  }, [now, today, tomorrow]);

  if (!event) return null;
  const remain = Math.max(0, Math.floor((event.at - now) / 1000));
  const hh = Math.floor(remain / 3600);
  const mm = Math.floor((remain % 3600) / 60);
  const ss = remain % 60;

  return (
    <div className="text-center">
      <p className="text-sm font-medium text-[var(--gold)]">{event.label}</p>
      <p className="mt-0.5 text-[2.6rem] font-bold leading-none tabular-nums text-white" aria-live="off">
        {bn(pad2(hh))}:{bn(pad2(mm))}:{bn(pad2(ss))}
      </p>
      <p className="mt-0.5 text-sm text-emerald-50/90">ঘণ্টা : মিনিট : সেকেন্ড</p>
    </div>
  );
}

// ---------- tabs ----------

type TabId = "home" | "calendar" | "amal" | "khatam" | "quran" | "dua" | "asmaul" | "hisab" | "settings";

const TABS: { id: TabId; label: string; path: string }[] = [
  { id: "home", label: "হোম", path: "M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1Z" },
  { id: "calendar", label: "ক্যালেন্ডার", path: "M7 2v3M17 2v3M3 9h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" },
  { id: "amal", label: "আমল", path: "M9 12.5 11 14.5 15.5 10M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20Z" },
  { id: "khatam", label: "খতম", path: "M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" },
  { id: "quran", label: "কুরআন", path: "M12 3.5c-1.8-1.6-4.2-2-8-2v16c3.8 0 6.2.4 8 2 1.8-1.6 4.2-2 8-2v-16c-3.8 0-6.2.4-8 2Zm0 0v16M17 7.5c-1.4.1-2.6.4-3.6 1M17 11.5c-1.4.1-2.6.4-3.6 1" },
  { id: "dua", label: "দোয়া", path: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5v13ZM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" },
  { id: "asmaul", label: "৯৯ নাম", path: "M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" },
  { id: "hisab", label: "হিসাব", path: "M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01" },
  { id: "settings", label: "সেটিংস", path: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01A1.7 1.7 0 0 0 10 3.09V3a2 2 0 1 1 4 0v.09c0 .68.4 1.3 1 1.55.61.26 1.32.13 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01c.26.6.87 1 1.55 1H21a2 2 0 1 1 0 4h-.09c-.68 0-1.3.4-1.51 1Z" },
];

// নিচের ট্যাব বারে মাত্র ৬টি অংশ থাকে — ৯৯ নাম, হিসাব ও সেটিংস সাইড
// মেনুতে সরে গেছে (সাইড মেনুতে সব ৯টি এন্ট্রিই থাকে)। ৬টি আইটেমে বারের
// ফাঁক স্বাভাবিকভাবেই বড় ও সমান থাকে, একটা আরেকটার গায়ে লাগে না।
const BAR_TABS: TabId[] = ["home", "calendar", "amal", "khatam", "quran", "dua"];

function TabBar({ tab, setTab }: { tab: TabId; setTab: (t: TabId) => void }) {
  const barTabs = TABS.filter((t) => BAR_TABS.includes(t.id));
  return (
    <nav aria-label="প্রধান মেনু" className="tabbar-glass fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] pb-safe">
      <div className="mx-auto grid max-w-2xl grid-cols-6 px-1">
        {barTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-label={t.label}
            aria-current={tab === t.id ? "page" : undefined}
            onClick={() => setTab(t.id)}
            className={`relative flex flex-col items-center gap-1 pb-2 pt-2.5 text-[0.72rem] font-semibold transition-colors ${
              tab === t.id ? "text-[var(--accent)]" : "text-[var(--dim)]"
            }`}
          >
            {tab === t.id && (
              <span aria-hidden="true" className="absolute inset-x-5 top-0 h-[3px] rounded-full bg-[var(--gold)] shadow-[0_0_8px_rgba(201,162,39,0.7)]" />
            )}
            <span className={`flex h-10 w-10 items-center justify-center rounded-2xl transition-all duration-200 ${tab === t.id ? "tab-pill-active scale-105" : "tab-pill-idle"}`}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={t.path} />
              </svg>
            </span>
            {t.label}
          </button>
        ))}
      </div>
    </nav>
  );
}

// ---------- side menu (সাইডবার) ----------

// বাম পাশ থেকে খোলা ড্রয়ার — সব ৯টি প্রধান অংশের পূর্ণ নেভিগেশন।
// নিচের বারে মাত্র ৬টি ট্যাব থাকে; ৯৯ নাম, হিসাব ও সেটিংস শুধু এই
// মেনু থেকেই খোলে, তাই সক্রিয় অবস্থার হাইলাইটও এখানেই দেখায়।
// ওপরে ☰ বোতামে খোলে; বাইরে চাপ, ✕ বা Escape-এ বন্ধ হয়।
function SideMenu({
  open, onClose, tab, setTab, userName,
}: {
  open: boolean;
  onClose: () => void;
  tab: TabId;
  setTab: (t: TabId) => void;
  userName: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="সাইড মেনু">
      <button
        type="button"
        aria-label="মেনু বন্ধ করুন"
        onClick={onClose}
        className="side-backdrop absolute inset-0 h-full w-full cursor-default bg-black/50"
      />
      <div className="side-drawer absolute inset-y-0 left-0 flex w-[80%] max-w-xs flex-col bg-[var(--surface)] shadow-2xl">
        <div className="qibla-screen relative px-5 pb-5 pt-6">
          <button
            type="button"
            onClick={onClose}
            aria-label="মেনু বন্ধ করুন"
            className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full text-white/85 ring-1 ring-white/30 transition-colors hover:bg-white/10"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
          <svg width="40" height="40" viewBox="0 0 24 24" fill="var(--gold)" aria-hidden="true">
            <path d="M20.6 14.2A8.8 8.8 0 0 1 9.8 3.4a.6.6 0 0 0-.8-.8 10.5 10.5 0 1 0 12.4 12.4.6.6 0 0 0-.8-.8Z" />
          </svg>
          <p className="font-display-bn mt-2 text-2xl font-bold text-white">আমলখাতা</p>
          <p className="mt-0.5 text-sm text-slate-300">আসসালামু আলাইকুম, {userName}</p>
        </div>
        <nav aria-label="সাইড মেনু" className="flex-1 space-y-1.5 overflow-y-auto p-3">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-current={tab === t.id ? "page" : undefined}
              onClick={() => {
                setTab(t.id);
                onClose();
              }}
              className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left font-semibold transition-colors ${
                tab === t.id
                  ? "bg-[var(--gold-soft)] text-[var(--accent)] ring-1 ring-[var(--gold)]/60"
                  : "text-[var(--text)] hover:bg-[var(--sage)]"
              }`}
            >
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${tab === t.id ? "tab-pill-active" : "tab-pill-idle"}`}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={t.path} />
                </svg>
              </span>
              {t.label}
              {tab === t.id && <span aria-hidden="true" className="ml-auto h-2 w-2 rounded-full bg-[var(--gold)] shadow-[0_0_6px_rgba(201,162,39,0.8)]" />}
            </button>
          ))}
        </nav>
        <p className="px-5 pb-5 pt-2 text-center text-xs text-[var(--dim)]">সম্পূর্ণ অফলাইনে চলে — ইন্টারনেট লাগে না</p>
      </div>
    </div>
  );
}

// ---------- prayer tracker card (home) ----------

type PrayerState = ApiResponse<typeof api, "getMyState">;
interface PendingPrayerMark {
  dateISO: string;
  waqt: WaqtKey;
  done: boolean;
}

function PrayerTrackerCard({
  token, hijriYear, today,
}: {
  token: string;
  hijriYear: number;
  today: DayInfo;
}) {
  const queryClient = useQueryClient();
  const stateQ = useQuery({
    queryKey: ["mystate", token, hijriYear],
    queryFn: () => api.getMyState({ token, hijriYear }),
    // Seeded from the login/me response right after auth — no instant refetch.
    staleTime: 60_000,
    initialData: () =>
      readCache<PrayerState>(`mystate|${token}|${hijriYear}`),
  });
  usePersistCache(`mystate|${token}|${hijriYear}`, stateQ.data);

  // Marks tapped while offline (or while a save is in flight) wait in
  // this on-device queue and are sent whenever the connection allows —
  // a tick is never lost just because the network was down at tap time.
  const pendingKey = `prayer-pending:${token}`;
  const readPending = (): PendingPrayerMark[] => {
    try {
      const raw = localStorage.getItem(pendingKey);
      const arr = raw ? (JSON.parse(raw) as PendingPrayerMark[]) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  };
  const writePending = (p: PendingPrayerMark[]) => {
    try {
      localStorage.setItem(pendingKey, JSON.stringify(p));
    } catch {
      // storage unavailable — the in-memory state still shows the tick
    }
  };
  const [tick, setTick] = useState(0);

  const prayerMap = useMemo(() => {
    const m = new Map<string, Set<WaqtKey>>();
    for (const p of stateQ.data?.prayers ?? []) m.set(p.dateISO, new Set(p.waqts));
    // Not-yet-synced marks override the last server snapshot.
    for (const pm of readPending()) {
      const s = m.get(pm.dateISO) ?? new Set<WaqtKey>();
      if (pm.done) s.add(pm.waqt);
      else s.delete(pm.waqt);
      m.set(pm.dateISO, s);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateQ.data, tick]);

  const flushingRef = useRef(false);
  async function flushPending() {
    if (flushingRef.current) return;
    let pending = readPending();
    if (pending.length === 0) return;
    flushingRef.current = true;
    try {
      while (pending.length > 0) {
        const head = pending[0]!;
        try {
          await api.setPrayerMark({ token, dateISO: head.dateISO, waqt: head.waqt, done: head.done });
        } catch {
          return; // still offline — the queue stays for the next try
        }
        pending = pending.slice(1);
        writePending(pending);
      }
      queryClient.invalidateQueries({ queryKey: ["mystate", token, hijriYear] });
    } finally {
      flushingRef.current = false;
    }
  }
  // Sync on mount and whenever a fresh state lands (proof the
  // connection is back).
  useEffect(() => {
    void flushPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateQ.dataUpdatedAt]);

  function toggle(waqt: WaqtKey) {
    const dateISO = today.dateISO;
    const done = !(prayerMap.get(dateISO)?.has(waqt) ?? false);
    queryClient.setQueryData<PrayerState>(["mystate", token, hijriYear], (old) => {
      if (!old) return old;
      const map = new Map<string, Set<WaqtKey>>();
      for (const p of old.prayers ?? []) map.set(p.dateISO, new Set(p.waqts));
      const s = map.get(dateISO) ?? new Set<WaqtKey>();
      if (done) s.add(waqt);
      else s.delete(waqt);
      map.set(dateISO, s);
      const prayers = [...map.entries()]
        .map(([d, set]) => ({ dateISO: d, waqts: WAQT_ORDER.filter((w) => set.has(w)) }))
        .filter((p) => p.waqts.length > 0)
        .sort((a, b) => (a.dateISO < b.dateISO ? -1 : 1));
      return { ...old, prayers };
    });
    const rest = readPending().filter((p) => !(p.dateISO === dateISO && p.waqt === waqt));
    rest.push({ dateISO, waqt, done });
    writePending(rest);
    setTick((t) => t + 1);
    void flushPending();
  }

  const todaySet = prayerMap.get(today.dateISO) ?? new Set<WaqtKey>();
  const times: Record<WaqtKey, string> = {
    fajr: today.timings.fajr,
    dhuhr: today.timings.dhuhr,
    asr: today.timings.asr,
    maghrib: today.timings.maghrib,
    isha: today.timings.isha,
  };
  // Last 7 days, oldest first.
  const week = Array.from({ length: 7 }, (_, i) => addDaysISO(today.dateISO, i - 6));
  // Current Gregorian month, elapsed days only.
  const [yy = "2026", mm = "01"] = today.dateISO.split("-");
  const elapsed = Number(today.dateISO.slice(8, 10));
  let monthPrayed = 0;
  for (let d = 1; d <= elapsed; d++) {
    monthPrayed += prayerMap.get(`${yy}-${mm}-${pad2(d)}`)?.size ?? 0;
  }
  const monthTotal = elapsed * 5;
  const monthPct = monthTotal > 0 ? Math.round((monthPrayed / monthTotal) * 100) : 0;
  // Streak of full (5/5) days, ending today — or yesterday while today
  // is still in progress.
  let streak = 0;
  {
    let cursor = todaySet.size === 5 ? today.dateISO : addDaysISO(today.dateISO, -1);
    while ((prayerMap.get(cursor)?.size ?? 0) === 5) {
      streak++;
      cursor = addDaysISO(cursor, -1);
    }
  }

  return (
    <Card>
      <SectionTitle>নামাজ ট্র্যাকার</SectionTitle>
      <p className="mt-1 text-sm text-[var(--dim)]">
        ওয়াক্তের নামাজ পড়া হলেই টিক দিন — হিসাব আপনার অ্যাকাউন্টে থেকে যাবে। ইন্টারনেট না থাকলেও টিক দেওয়া যাবে, সংযোগ এলেই নিজে থেকে সিঙ্ক হয়ে যাবে।
      </p>
      <div className="mt-3 grid grid-cols-5 gap-1.5">
        {WAQT_DEFS.map((w) => {
          const on = todaySet.has(w.key);
          return (
            <button
              key={w.key}
              type="button"
              onClick={() => toggle(w.key)}
              aria-pressed={on}
              aria-label={`${w.name} — ${on ? "পড়েছি" : "পড়া হয়নি"}`}
              className={`rounded-lg border px-1 py-2 text-center ${
                on
                  ? "border-transparent bg-[var(--accent)] font-bold text-white"
                  : "border-[var(--border)] bg-[var(--surface)]"
              }`}
            >
              <span className="block text-sm leading-tight">{w.name}</span>
              <span className={`block text-[0.7rem] leading-tight tabular-nums ${on ? "text-white/85" : "text-[var(--dim)]"}`}>
                {fmtTime(times[w.key])}
              </span>
              <span className="block text-sm leading-tight" aria-hidden="true">{on ? "✓" : "○"}</span>
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-sm font-medium">আজ: {bn(todaySet.size)}/৫ ওয়াক্ত পড়া হয়েছে</p>

      <div className="mt-3 border-t border-[var(--border)] pt-3">
        <p className="text-sm font-semibold text-[var(--accent)]">গত ৭ দিন</p>
        <div className="mt-2 grid grid-cols-7 gap-1">
          {week.map((iso) => {
            const s = prayerMap.get(iso);
            const count = s?.size ?? 0;
            const dt = new Date(`${iso}T00:00:00Z`);
            const isTodayCol = iso === today.dateISO;
            return (
              <div
                key={iso}
                className={`rounded-lg px-0.5 py-1.5 text-center ${isTodayCol ? "bg-[var(--sage)] ring-1 ring-[var(--gold)]" : ""}`}
              >
                <span className="block text-[0.7rem] font-medium leading-tight">{WEEKDAY_SHORT_BN[dt.getUTCDay()]}</span>
                <span className="block text-[0.7rem] leading-tight text-[var(--dim)]">{bn(dt.getUTCDate())}</span>
                <span className="mt-1 flex items-center justify-center gap-[2px]" aria-hidden="true">
                  {WAQT_ORDER.map((w) => (
                    <span key={w} className={`h-1.5 w-1.5 rounded-full ${s?.has(w) ? "bg-[var(--gold)]" : "bg-[var(--border)]"}`} />
                  ))}
                </span>
                <span className="block text-[0.7rem] leading-tight">{bn(count)}/৫</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-3 border-t border-[var(--border)] pt-3 text-sm leading-relaxed">
        <p>
          এই মাসে এখন পর্যন্ত: <b>{bn(monthPrayed)} / {bn(monthTotal)}</b> ওয়াক্ত ({bn(monthPct)}%)
        </p>
        {streak > 0 && (
          <p className="mt-0.5">
            পাঁচ ওয়াক্ত পূর্ণ পড়ার ধারাবাহিকতা: <b>{bn(streak)} দিন</b> — আলহামদুলিল্লাহ, চালিয়ে যান!
          </p>
        )}
      </div>
    </Card>
  );
}

// ---------- home hero slideshow ----------

/** Famous-mosque photos rotating behind the home hero text. The first
 *  frame is the long-standing bundled dusk photo, so the hero is never
 *  blank; the rest are free-license photographs (Wikimedia Commons)
 *  shipped beside the bundle as mosques/*.webp by
 *  scripts/bundle-hero-images.mjs — the same dist-folder pattern as the
 *  Quran audio. A photo that fails to load simply drops out of the
 *  rotation, so a missing file can never break the hero. */
const HERO_SLIDES: string[] = [
  mosqueImg,
  "mosques/kaaba.webp",
  "mosques/nabawi.webp",
  "mosques/dome-of-rock.webp",
  "mosques/blue-mosque.webp",
  "mosques/sheikh-zayed.webp",
  "mosques/hagia-sophia.webp",
  "mosques/putra.webp",
];

function HeroSlideshow() {
  const [idx, setIdx] = useState(0);
  const [running, setRunning] = useState(true);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const slides = HERO_SLIDES.filter((s) => !failed.has(s));
  // Pause while the phone screen / tab is hidden — no point cycling
  // photos (or burning battery) where nobody can see them.
  useEffect(() => {
    const onVis = () => setRunning(!document.hidden);
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  useEffect(() => {
    if (!running || slides.length < 2) return;
    const t = setInterval(() => setIdx((i) => (i + 1) % slides.length), 5000);
    return () => clearInterval(t);
  }, [running, slides.length]);
  const active = Math.min(idx, Math.max(0, slides.length - 1));
  return (
    <div aria-hidden="true" className="hero-slides">
      {slides.map((src, i) => (
        <img
          key={src}
          src={src}
          alt=""
          loading={i === 0 ? "eager" : "lazy"}
          onError={() => setFailed((prev) => new Set(prev).add(src))}
          className={`hero-slide ${i === active ? "is-active" : ""}`}
        />
      ))}
    </div>
  );
}

// ---------- home tab ----------

function HomeTab({
  user, token, today, tomorrow, calendar, upcoming, hijriYear, goDua, onRefresh, refreshing, onOpenQibla,
}: {
  user: User;
  token: string;
  today?: DayInfo;
  tomorrow?: DayInfo;
  calendar?: DayInfo[];
  upcoming?: DayInfo[];
  hijriYear: number;
  goDua: () => void;
  onOpenQibla: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const district = findDistrict(user.districtEn);
  if (!today) {
    return (
      <div className="space-y-4">
        <Card><p className="text-[var(--dim)]">আজকের সময় লোড হচ্ছে…</p></Card>
      </div>
    );
  }
  const t = today.timings;
  const firstDay = calendar?.[0];
  const daysUntil = firstDay && !today.isRamadan ? diffDaysISO(today.dateISO, firstDay.dateISO) : 0;
  const hadithIdx = today.isRamadan ? (today.hijriDay - 1) % 30 : (Math.floor(Date.parse(today.dateISO) / 86400000) % 30);
  const hadith = HADITHS[hadithIdx] ?? HADITHS[0]!;
  const inQadrNights = today.isRamadan && today.hijriDay >= 21;
  const tonightOdd = today.hijriDay % 2 === 1;
  const ashra = ashraOfDay(today.hijriDay);

  // Next special fast day (Mon/Thu or Ayyam al-Beed) among the days the
  // app already knows — shown as one quiet line under the prayer times.
  const nextFast = (() => {
    const seen = new Set<string>();
    const pool: DayInfo[] = [];
    for (const d of [today, tomorrow, ...(upcoming ?? []), ...(calendar ?? [])]) {
      if (d && !seen.has(d.dateISO) && d.dateISO >= today.dateISO) {
        seen.add(d.dateISO);
        pool.push(d);
      }
    }
    pool.sort((a, b) => (a.dateISO < b.dateISO ? -1 : 1));
    for (const d of pool) {
      const f = specialFastForDay(d);
      if (f) return { day: d, fast: f };
    }
    return null;
  })();

  // Next important Islamic day (Eid, Arafah, Ashura, a Qadr night, Shabe
  // Barat/Miraj, Miladunnabi) among the days the app already knows —
  // shown as one quiet line right beside the next-special-fast line.
  const nextImportant = (() => {
    const seen = new Set<string>();
    const pool: DayInfo[] = [];
    for (const d of [today, tomorrow, ...(upcoming ?? []), ...(calendar ?? [])]) {
      if (d && !seen.has(d.dateISO) && d.dateISO >= today.dateISO) {
        seen.add(d.dateISO);
        pool.push(d);
      }
    }
    pool.sort((a, b) => (a.dateISO < b.dateISO ? -1 : 1));
    for (const d of pool) {
      const ev = importantDayForDay(d);
      if (ev) return { day: d, ev };
    }
    return null;
  })();

  const prayers: { name: string; time: string; key: string }[] = [
    { name: "ফজর", time: t.fajr, key: "fajr" },
    { name: "সূর্যোদয়", time: t.sunrise, key: "sunrise" },
    { name: "যোহর", time: t.dhuhr, key: "dhuhr" },
    { name: "আসর (হানাফি)", time: t.asr, key: "asr" },
    { name: "মাগরিব", time: t.maghrib, key: "maghrib" },
    { name: "ইশা", time: t.isha, key: "isha" },
  ];
  const nowMs = Date.now();
  const nextKey = (() => {
    for (const p of prayers) {
      if (timeToMs(today.dateISO, p.time) > nowMs) return p.key;
    }
    return "fajr";
  })();

  return (
    <div className="space-y-4">
      <div className="poster-band relative overflow-hidden rounded-[var(--radius)] shadow-[0_12px_32px_-10px_rgba(11,61,46,0.5)] ring-1 ring-[var(--gold)]/50">
        <HeroSlideshow />
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            backgroundImage: `linear-gradient(165deg, rgba(5,32,23,0.90) 0%, rgba(5,32,23,0.74) 52%, rgba(3,20,14,0.88) 100%)`,
          }}
        />
        <div className="relative px-4 py-3">
        <p className="text-center text-sm text-emerald-50">
          {fmtDateBn(today)} • জেলা: {district.bn}
        </p>
        <p className="font-display-bn mt-0.5 text-center text-[1.2rem] font-semibold leading-relaxed text-white">
          {bn(today.hijriDay)} {HIJRI_MONTHS_BN[today.hijriMonth] ?? ""} {bn(today.hijriYear)} হিজরি
        </p>
        {today.isRamadan ? (
          <p className="mt-1 text-center text-xl font-bold text-[var(--gold)]">
            আজ {ordinalBn(today.hijriDay)} রোজা
            <span className="block text-base font-semibold text-white">আশরা: {ashra.name} (রোজা {bn(ashra.startDay)}–{bn(ashra.endDay)})</span>
          </p>
        ) : daysUntil > 0 && firstDay ? (
          <p className="mt-1 text-center text-lg font-semibold text-[var(--gold)]">
            রমজান শুরু হতে বাকি {bn(daysUntil)} দিন
            <span className="block text-sm font-normal text-emerald-50">সম্ভাব্য ১ম রোজা: {fmtDateBn(firstDay)} — চাঁদ দেখা সাপেক্ষে</span>
          </p>
        ) : null}
        <div className="mt-1">
          <Countdown today={today} tomorrow={tomorrow} />
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 text-center">
          <div className="rounded-lg border border-white/25 bg-black/40 px-2 py-1.5">
            <p className="text-sm text-emerald-50">{today.isRamadan ? "সেহরি শেষ" : "ফজর"}</p>
            <p className="text-xl font-bold text-white">{fmtTime(t.fajr)}</p>
          </div>
          <div className="rounded-lg border border-white/25 bg-black/40 px-2 py-1.5">
            <p className="text-sm text-emerald-50">{today.isRamadan ? "ইফতার" : "মাগরিব"}</p>
            <p className="text-xl font-bold text-white">{fmtTime(t.maghrib)}</p>
          </div>
        </div>
        </div>
      </div>

      {today.isRamadan && (
        <Card className="card-greenwash">
          <SectionTitle>তিন আশরা — এখন {ashra.of} আশরা চলছে</SectionTitle>
          <ol className="mt-2 space-y-1.5">
            {ASHRAS.map((a) => (
              <li
                key={a.name}
                className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 ${
                  a.name === ashra.name ? "bg-[var(--sage)] font-bold text-[var(--accent)]" : "text-[var(--dim)]"
                }`}
              >
                <span>{a.name} — রোজা {bn(a.startDay)}–{bn(a.endDay)}</span>
                {a.name === ashra.name && (
                  <span className="rounded bg-[var(--gold)] px-1.5 py-0.5 text-xs font-bold text-[#231a00]">চলছে</span>
                )}
              </li>
            ))}
          </ol>
          <div className="mt-3 border-t border-[var(--border)] pt-3">
            <p className="font-semibold text-[var(--accent)]">{ashra.dua.title}</p>
            <p className="mt-2 text-center text-[1.3rem] leading-[2.1]" dir="rtl" lang="ar">{ashra.dua.arabic}</p>
            <p className="mt-1 leading-relaxed"><span className="font-medium text-[var(--dim)]">উচ্চারণ: </span>{ashra.dua.transliteration}</p>
            <p className="mt-1 leading-relaxed"><span className="font-medium text-[var(--dim)]">অর্থ: </span>{ashra.dua.bengali}</p>
            <p className="mt-1 text-sm text-[var(--dim)]">— {ashra.dua.source}</p>
          </div>
        </Card>
      )}

      {inQadrNights && (
        <section className="rounded-[var(--radius)] bg-[var(--night)] p-4 text-white shadow-sm">
          <h2 className="text-lg font-semibold text-[var(--gold)]">শেষ দশক — লাইলাতুল কদর তালাশ করুন</h2>
          <p className="mt-1 text-sm text-slate-200">
            রমজানের শেষ দশক চলছে। {tonightOdd ? "আজকের রাতটি বেজোড় রাত — কদরের সম্ভাব্য রাত।" : "বেজোড় রাতগুলোতে (২১, ২৩, ২৫, ২৭, ২৯) কদর তালাশ করুন।"} বেশি বেশি ইবাদত ও দোয়া করুন।
          </p>
          <button type="button" onClick={goDua} className="mt-3 rounded-lg bg-[var(--gold)] px-3 py-2 text-sm font-semibold text-[#231a00]">
            কদরের দোয়া দেখুন
          </button>
        </section>
      )}

      <Card>
        <div className="mb-2 flex items-center justify-between">
          <SectionTitle>আজকের নামাজের সময় — {district.bn}</SectionTitle>
          <button type="button" onClick={onRefresh} disabled={refreshing} className={ghostBtn} aria-label="সময় রিফ্রেশ করুন">
            {refreshing ? "হচ্ছে…" : "রিফ্রেশ"}
          </button>
        </div>
        <ul className="divide-y divide-[var(--border)]">
          {prayers.map((p) => (
            <li key={p.key} className={`flex items-center justify-between py-2.5 ${p.key === nextKey ? "font-bold text-[var(--accent)]" : ""}`}>
              <span>{p.name} {p.key === nextKey && <span className="ml-1 rounded bg-[var(--sage)] px-1.5 py-0.5 text-xs">এরপর</span>}</span>
              <span className="tabular-nums">{fmtTime(p.time)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm text-[var(--dim)]">
          সময় ইসলামিক ফাউন্ডেশনের পদ্ধতি (ফজর ১৮°) ও হানাফি আসর অনুযায়ী হিসাব করা। চাঁদ দেখার ভিত্তিতে ইসলামিক ফাউন্ডেশনের চূড়ান্ত ঘোষণাই প্রযোজ্য।
        </p>
      </Card>

      {nextFast && (
        <p className="px-1 text-center text-sm leading-relaxed text-[var(--dim)]">
          {nextFast.day.dateISO === today.dateISO ? (
            <>আজ <span className="font-semibold text-[var(--accent)]">বিশেষ রোজা</span> — {specialFastLabel(nextFast.fast, bn)}</>
          ) : (
            <>পরের <span className="font-semibold text-[var(--accent)]">বিশেষ রোজা</span>: {specialFastLabel(nextFast.fast, bn)} — {fmtDateBn(nextFast.day)}</>
          )}
        </p>
      )}

      {nextImportant && (
        <p className="px-1 text-center text-sm leading-relaxed text-[var(--dim)]">
          {nextImportant.day.dateISO === today.dateISO ? (
            <>আজ <span className="font-semibold text-[var(--accent)]">গুরুত্বপূর্ণ দিন</span> — {importantDayLabel(nextImportant.ev, bn)}</>
          ) : (
            <>সামনের <span className="font-semibold text-[var(--accent)]">গুরুত্বপূর্ণ দিন</span>: {importantDayLabel(nextImportant.ev, bn)} — {fmtDateBn(nextImportant.day)}</>
          )}
        </p>
      )}

      <PrayerTrackerCard token={token} hijriYear={hijriYear} today={today} />

      <button
        type="button"
        onClick={onOpenQibla}
        className="card-pro flex w-full items-center gap-3 p-4 text-left"
        aria-label="কিবলা কম্পাস খুলুন"
      >
        <span className="title-chip" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9.2" />
            <path d="M15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6Z" fill="var(--gold)" stroke="none" />
          </svg>
        </span>
        <span className="flex-1">
          <span className="font-display-bn block text-lg font-bold text-[var(--text)]">কিবলা কম্পাস</span>
          <span className="block text-sm text-[var(--dim)]">কাবা শরীফের দিক দেখুন — ফোন ঘোরালেই ডায়াল ঘুরবে, ইন্টারনেট লাগে না</span>
        </span>
        <span aria-hidden="true" className="text-xl font-bold text-[var(--gold)]">›</span>
      </button>

      <Card className="card-goldwash border-l-4 border-l-[var(--gold)]">
        <SectionTitle>আজকের হাদিস — {hadithTopic(hadithIdx)}</SectionTitle>
        <p className="mt-2 leading-relaxed text-[var(--text)]">{hadith.text}</p>
        <p className="mt-2 text-sm text-[var(--dim)]">সূত্র: {hadith.source}</p>
        <button type="button" onClick={goDua} className="mt-2 text-sm font-medium text-[var(--accent)] underline">
          সব দোয়া ও ৩০ দিনের হাদিসের পূর্ণ বিবরণ দেখুন
        </button>
      </Card>

      <p className="pb-2 text-center text-sm text-[var(--dim)]">রমজান {bn(hijriYear)} হিজরি • কোনো বিজ্ঞাপন নেই</p>
    </div>
  );
}

// ---------- calendar tab ----------

function DayScheduleDetail({ day }: { day: DayInfo }) {
  const t = day.timings;
  const qadrNight = day.hijriDay >= 21 && day.hijriDay % 2 === 1;
  const ashra = ashraOfDay(day.hijriDay);
  // আসর ও ইফতার-এর নাম লম্বা ("আসর (হানাফি)", "ইফতার (মাগরিব)") — আধা
  // প্রস্থের ঘরে সময়সহ বসালে লেখা কার্ডের ডান ধার ছাড়িয়ে বাইরে বেরিয়ে
  // যেত, তাই এই দুটি সারি পুরো প্রস্থ জুড়ে (wide) নিজের আলাদা সারিতে থাকে।
  const rows: { name: string; time: string; strong?: boolean; wide?: boolean }[] = [
    { name: "সেহরি শেষ", time: t.fajr, strong: true },
    { name: "ফজর", time: t.fajr, strong: true },
    { name: "সূর্যোদয়", time: t.sunrise },
    { name: "যোহর", time: t.dhuhr },
    { name: "আসর (হানাফি)", time: t.asr, wide: true },
    { name: "ইফতার (মাগরিব)", time: t.maghrib, strong: true, wide: true },
    { name: "ইশা", time: t.isha },
  ];
  return (
    <div className="rounded-lg bg-[var(--sage)] p-2.5">
      <p className="font-display-bn text-base font-bold leading-snug text-[var(--text)]">
        {ordinalBn(day.hijriDay)} রোজা — {fmtDateBn(day)}
      </p>
      <p className="mt-0.5 text-sm leading-snug text-[var(--dim)]">
        {bn(day.hijriDay)} রমজান {bn(day.hijriYear)} হিজরি • আশরা: {ashra.name} (রোজা {bn(ashra.startDay)}–{bn(ashra.endDay)})
        {qadrNight && <span className="ml-1 font-medium text-[var(--gold)]">• লাইলাতুল কদরের সম্ভাব্য রাত</span>}
      </p>
      <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5">
        {rows.map((r) => (
          <li key={r.name} className={`flex min-w-0 items-baseline justify-between gap-1 border-b border-[var(--border)]/60 py-1 text-sm leading-snug ${r.wide ? "col-span-2" : ""} ${r.strong ? "font-bold text-[var(--accent)]" : ""}`}>
            <span className="min-w-0">{r.name}</span>
            <span className="shrink-0 whitespace-nowrap tabular-nums">{fmtTime(r.time)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CalendarTab({ user, calendar, todayISO }: { user: User; calendar?: DayInfo[]; todayISO: string }) {
  const district = findDistrict(user.districtEn);
  const [selectedISO, setSelectedISO] = useState<string | null>(null);
  // Viewport position of the tapped row — the day's detail floats right
  // there (just above the row, or just below when there is no room above),
  // so the user never has to scroll to see it.
  const [anchor, setAnchor] = useState<{ top: number; bottom: number; left: number; width: number } | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);

  const closePopup = () => {
    setSelectedISO(null);
    setAnchor(null);
  };

  // The floating detail is anchored to the row's on-screen spot; if the
  // page scrolls or resizes, close it instead of leaving it floating loose.
  // (The popup itself never scrolls — the whole schedule fits on one screen.)
  useEffect(() => {
    if (!selectedISO) return;
    const onScroll = () => {
      closePopup();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePopup();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedISO]);

  if (!calendar) return <Card><p className="text-[var(--dim)]">ক্যালেন্ডার লোড হচ্ছে…</p></Card>;
  const selected = calendar.find((d) => d.dateISO === selectedISO) ?? null;

  // Floating panel placement: above the tapped row when it fits, below
  // otherwise; clamped so it never runs off the screen edges.
  let popupStyle: CSSProperties | null = null;
  if (selected && anchor) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(280, Math.min(anchor.width, vw - 24));
    const left = Math.max(12, Math.min(anchor.left, vw - width - 12));
    // The detail is laid out compactly (two-column grid, tight rows, with
    // the two long-named rows spanning full width) so the whole schedule
    // fits on one screen — the popup never scrolls inside.
    const estHeight = 292;
    if (anchor.top - 8 >= estHeight) {
      popupStyle = { left, width, bottom: vh - anchor.top + 8 };
    } else {
      popupStyle = { left, width, top: anchor.bottom + 8 };
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>রমজানের ক্যালেন্ডার — {district.bn}</SectionTitle>
        <p className="mt-1 text-sm text-[var(--dim)]">
          মোট {bn(calendar.length)} দিনের হিসাবি ক্যালেন্ডার। {calendar.length === 29 ? "চাঁদ দেখা গেলে ৩০তম রোজা যোগ হবে। " : ""}চূড়ান্ত তারিখ চাঁদ দেখা ও ইসলামিক ফাউন্ডেশনের ঘোষণা সাপেক্ষে।
        </p>
        <p className="mt-1 text-sm font-medium text-[var(--accent)]">
          যেকোনো দিনের সারিতে চাপ দিলে সেই দিনের পূর্ণ সময়সূচি (সেহরি, ফজর, সূর্যোদয়, যোহর, আসর, ইফতার, ইশা) ঠিক সেখানেই ভেসে উঠবে — স্ক্রল করা লাগবে না। বাইরে চাপ দিলে বা তীর চিহ্নে আবার চাপ দিলে বন্ধ হয়ে যাবে।
        </p>
      </Card>

      <Card>
        <SectionTitle>তিন আশরা — ক্রমানুসারে</SectionTitle>
        <ol className="mt-2 space-y-2">
          {ASHRAS.map((a, i) => (
            <li key={a.name} className="flex gap-3">
              <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--sage)] font-bold text-[var(--accent)]">
                {bn(i + 1)}
              </span>
              <div>
                <p className="font-semibold">{a.of} আশরা — রোজা {bn(a.startDay)}–{bn(a.endDay)}</p>
                <p className="text-sm text-[var(--dim)]">{a.note}</p>
              </div>
            </li>
          ))}
        </ol>
      </Card>

      <div className="overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-[0_2px_10px_rgba(11,61,46,0.07)]">
        <table className="w-full text-left text-sm sm:text-base">
          <thead>
            <tr className="bg-[var(--sage)] text-[var(--text)]">
              <th scope="col" className="px-3 py-2 font-semibold">রোজা</th>
              <th scope="col" className="px-3 py-2 font-semibold">তারিখ</th>
              <th scope="col" className="px-3 py-2 font-semibold">সেহরি শেষ</th>
              <th scope="col" className="px-3 py-2 font-semibold">ইফতার</th>
            </tr>
          </thead>
          <tbody>
            {calendar.map((d) => {
              const isToday = d.dateISO === todayISO;
              const isSelected = d.dateISO === selectedISO;
              const qadrNight = d.hijriDay >= 21 && d.hijriDay % 2 === 1;
              return (
                <tr
                  key={d.dateISO}
                  onClick={(e) => {
                    if (isSelected) {
                      closePopup();
                    } else {
                      const r = e.currentTarget.getBoundingClientRect();
                      setAnchor({ top: r.top, bottom: r.bottom, left: r.left, width: r.width });
                      setSelectedISO(d.dateISO);
                    }
                  }}
                  aria-selected={isSelected}
                  className={`cursor-pointer border-t border-[var(--border)] ${isToday ? "bg-[var(--sage)] font-bold" : ""} ${isSelected ? "bg-[var(--gold)]/15" : ""}`}
                >
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-1">
                      {bn(d.hijriDay)}
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" className={`text-[var(--dim)] transition-transform ${isSelected ? "rotate-180" : ""}`}>
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </span>
                    <span className="mt-0.5 block text-[0.8rem] text-[var(--dim)]">{ashraOfDay(d.hijriDay).name}</span>
                    {qadrNight && <span className="mt-0.5 block text-xs font-medium text-[var(--gold)]">কদরের সম্ভাব্য রাত</span>}
                    {isToday && <span className="mt-0.5 block text-xs">আজ</span>}
                  </td>
                  <td className="px-3 py-2">{fmtDateBn(d)}</td>
                  <td className="px-3 py-2 tabular-nums">{fmtTime(d.timings.fajr)}</td>
                  <td className="px-3 py-2 tabular-nums">{fmtTime(d.timings.maghrib)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-center text-sm text-[var(--dim)]">সারিতে চাপ দিলে ঠিক সেখানেই সেই দিনের সব ওয়াক্তের সময় ভেসে উঠবে।</p>

      {selected && popupStyle && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/30"
            onClick={closePopup}
            aria-hidden="true"
          />
          <div
            ref={popupRef}
            role="dialog"
            aria-label={`${ordinalBn(selected.hijriDay)} রোজার পূর্ণ সময়সূচি`}
            style={popupStyle}
            className="fixed z-50 rounded-[var(--radius)] border-2 border-[var(--gold)] bg-[var(--surface)] p-2.5 shadow-[0_16px_44px_rgba(0,0,0,0.35)]"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <p className="font-bold text-[var(--text)]">দিনের পূর্ণ সময়সূচি</p>
              <button type="button" onClick={closePopup} className={ghostBtn} aria-label="সময়সূচি বন্ধ করুন">
                ✕ বন্ধ করুন
              </button>
            </div>
            <DayScheduleDetail day={selected} />
          </div>
        </>
      )}
    </div>
  );
}

// ---------- amal tab (roza tracker + tasbih) ----------

function AmalTab({
  token, hijriYear, calendar, today,
}: {
  token: string;
  hijriYear: number;
  calendar?: DayInfo[];
  today?: DayInfo;
}) {
  const queryClient = useQueryClient();
  const stateQ = useQuery({
    queryKey: ["mystate", token, hijriYear],
    queryFn: () => api.getMyState({ token, hijriYear }),
    // Seeded from the login/me response right after auth — no instant refetch.
    staleTime: 60_000,
    initialData: () =>
      readCache<ApiResponse<typeof api, "getMyState">>(`mystate|${token}|${hijriYear}`),
  });
  usePersistCache(`mystate|${token}|${hijriYear}`, stateQ.data);
  const totalDays = calendar?.length ?? 30;
  const rozaMap = useMemo(() => {
    const m = new Map<number, "kept" | "qaza">();
    for (const r of stateQ.data?.roza ?? []) m.set(r.day, r.status);
    return m;
  }, [stateQ.data]);
  const kept = [...rozaMap.values()].filter((s) => s === "kept").length;
  const qaza = [...rozaMap.values()].filter((s) => s === "qaza").length;

  const rozaMut = useMutation({
    mutationFn: async (v: { day: number; status: "kept" | "qaza" | "none" }) =>
      await api.setRozaMark({ token, hijriYear, day: v.day, status: v.status }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["mystate", token, hijriYear] }),
    // নীরব: স্বয়ংক্রিয় রোজা-টিকও এই mutation ব্যবহার করে — ব্যর্থ হলে
    // টোস্ট নয়, পরের স্টেট-লোডেই আসল অবস্থা দেখা যাবে।
    onError: () => {},
  });

  function cycleRoza(day: number) {
    const cur = rozaMap.get(day);
    const next = cur === undefined ? "kept" : cur === "kept" ? "qaza" : "none";
    rozaMut.mutate({ day, status: next });
  }

  // Auto-mark: once a Ramadan day is over (its Iftar time has passed) and
  // the user has not marked it, the day ticks itself as "রেখেছি". Days the
  // user already marked (রেখেছি or কাজা) are never touched, so a qaza can
  // still be set by tapping the day afterwards.
  const autoMarkedRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!stateQ.data || !calendar || !today) return;
    const now = Date.now();
    const finished = calendar.filter((d) => {
      if (rozaMap.has(d.hijriDay) || autoMarkedRef.current.has(d.hijriDay)) return false;
      if (today.isRamadan) {
        if (d.hijriDay < today.hijriDay) return true;
        if (d.hijriDay === today.hijriDay) return now > timeToMs(d.dateISO, d.timings.maghrib);
        return false;
      }
      return d.dateISO < today.dateISO;
    });
    for (const d of finished) {
      autoMarkedRef.current.add(d.hijriDay);
      rozaMut.mutate({ day: d.hijriDay, status: "kept" });
    }
    // rozaMut is stable enough for this one-shot pass; rozaMap comes from stateQ.data
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateQ.data, calendar, today]);

  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>রোজা ট্র্যাকার</SectionTitle>
        <p className="mt-1 text-sm text-[var(--dim)]">
          প্রতিটি দিনের বোতাম চাপুন — ফাঁকা → <b>রেখেছি</b> → <b>কাজা</b> → ফাঁকা, এভাবে বদলাবে।
        </p>
        <p className="mt-1 text-sm font-medium text-[var(--accent)]">
          দিন শেষ হলে — ইফতারের সময় পার হলেই — সেদিনের রোজা নিজে থেকেই "রেখেছি" চিহ্নিত হয়ে যায়। কোনো দিন কাজা থাকলে বোতাম চেপে "কাজা" করে নিন।
        </p>
        <p className="mt-2 font-medium">
          রেখেছি: {bn(kept)}টি • কাজা: {bn(qaza)}টি • বাকি: {bn(Math.max(0, totalDays - kept - qaza))}টি
        </p>
        <div className="mt-3 grid grid-cols-5 gap-2 sm:grid-cols-6">
          {Array.from({ length: totalDays }, (_, i) => i + 1).map((day) => {
            const st = rozaMap.get(day);
            const isToday = today?.isRamadan && today.hijriDay === day;
            return (
              <button
                key={day}
                type="button"
                onClick={() => cycleRoza(day)}
                aria-label={`${bn(day)} নম্বর রোজা — ${st === "kept" ? "রেখেছি" : st === "qaza" ? "কাজা" : "চিহ্ন নেই"}`}
                className={`rounded-lg border px-1 py-2 text-center ${
                  st === "kept"
                    ? "border-transparent bg-[var(--accent)] font-bold text-white"
                    : st === "qaza"
                      ? "border-transparent bg-amber-400 font-bold text-amber-950"
                      : "border-[var(--border)] bg-[var(--surface)]"
                } ${isToday ? "ring-2 ring-[var(--gold)]" : ""}`}
              >
                <span className="block text-base leading-tight">{bn(day)}</span>
                <span className="block text-[0.75rem] leading-tight">
                  {st === "kept" ? "রেখেছি" : st === "qaza" ? "কাজা" : "—"}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      {stateQ.data ? (
        <TasbihCard token={token} saved={stateQ.data.tasbih} />
      ) : (
        <Card><p className="text-[var(--dim)]">তসবিহের হিসাব লোড হচ্ছে…</p></Card>
      )}
    </div>
  );
}

function TasbihCard({ token, saved }: { token: string; saved: { dhikr: string; count: number }[] }) {
  const queryClient = useQueryClient();
  const [dhikr, setDhikr] = useState(DHIKRS[0]!.bengali);
  const [target, setTarget] = useState(100);
  const [session, setSession] = useState(0);
  // প্রতিটি জিকিরের নিজস্ব মোট — অ্যাকাউন্টে আলাদা আলাদা সেভ থাকে
  // (tasbih_counts: এক ব্যবহারকারী + এক জিকির = এক সারি)। এই ম্যাপটাই
  // কাউন্টার আর নিচের তালিকা দুটোরই উৎস; প্রতিটি চাপ সঙ্গে সঙ্গে সেই
  // জিকিরের মোটে যোগ হয়, তাই অর্ধেক রাউন্ডও (যেমন ৩৪ বার) হারায় না।
  const [totals, setTotals] = useState<Record<string, number>>(() => {
    const m: Record<string, number> = {};
    for (const s of saved) m[s.dhikr] = s.count;
    return m;
  });
  const editedRef = useRef<Set<string>>(new Set());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{ dhikr: string; count: number } | null>(null);
  const saveMut = useMutation({
    mutationFn: async (v: { dhikr: string; count: number }) => await api.setTasbih({ token, dhikr: v.dhikr, count: v.count }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["mystate", token] }),
  });

  // সার্ভার থেকে নতুন হিসাব এলে (যেমন অন্য ডিভাইসে গোনা) যেসব জিকির এই
  // সেশনে ছোঁয়া হয়নি সেগুলো হালনাগাদ হয়; চলতি গোনা কখনো মুছে যায় না
  useEffect(() => {
    setTotals((prev) => {
      const next = { ...prev };
      for (const s of saved) {
        if (!editedRef.current.has(s.dhikr)) next[s.dhikr] = s.count;
      }
      return next;
    });
  }, [saved]);

  const count = totals[dhikr] ?? 0;

  function scheduleSave(d: string, nextTotal: number) {
    pendingRef.current = { dhikr: d, count: nextTotal };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      if (pendingRef.current) saveMut.mutate(pendingRef.current);
      pendingRef.current = null;
    }, 500);
  }
  function flushSave() {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (pendingRef.current) {
      saveMut.mutate(pendingRef.current);
      pendingRef.current = null;
    }
  }
  function tap() {
    const nextTotal = count + 1;
    editedRef.current.add(dhikr);
    setTotals((prev) => ({ ...prev, [dhikr]: nextTotal }));
    const nextSession = session + 1;
    if (nextSession >= target) {
      setSession(0);
      navigator.vibrate?.(80);
    } else {
      setSession(nextSession);
    }
    scheduleSave(dhikr, nextTotal);
  }
  function switchDhikr(d: string) {
    flushSave();
    setDhikr(d);
    setSession(0);
  }
  function resetCurrent() {
    editedRef.current.add(dhikr);
    setTotals((prev) => ({ ...prev, [dhikr]: 0 }));
    setSession(0);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    pendingRef.current = null;
    saveMut.mutate({ dhikr, count: 0 });
  }

  const current = DHIKRS.find((d) => d.bengali === dhikr) ?? DHIKRS[0]!;

  return (
    <Card>
      <SectionTitle>তসবিহ কাউন্টার</SectionTitle>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="জিকির বাছাই">
        {DHIKRS.map((d) => (
          <button
            key={d.bengali}
            type="button"
            onClick={() => switchDhikr(d.bengali)}
            aria-pressed={dhikr === d.bengali}
            className={`rounded-full px-3 py-1.5 text-sm ${dhikr === d.bengali ? "bg-[var(--accent)] font-semibold text-white" : "border border-[var(--border)]"}`}
          >
            {d.bengali}
          </button>
        ))}
      </div>
      <p className="mt-4 text-center text-2xl leading-relaxed" dir="rtl" lang="ar">{current.arabic}</p>
      <p className="text-center text-[var(--dim)]">{current.bengali}</p>

      <div className="mt-3 flex items-center justify-center gap-2" role="group" aria-label="লক্ষ্য বাছাই">
        {[33, 100, 500, 1000].map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => { setTarget(t); setSession(0); }}
            aria-pressed={target === t}
            className={`rounded-lg px-3 py-1.5 text-sm ${target === t ? "bg-[var(--gold)] font-semibold text-[#231a00]" : "border border-[var(--border)]"}`}
          >
            লক্ষ্য {bn(t)}
          </button>
        ))}
      </div>

      <button
        type="button"
        onClick={tap}
        aria-label={`তসবিহ গুনুন — এখন ${bn(session)} বার হয়েছে, লক্ষ্য ${bn(target)}`}
        className="mx-auto mt-4 flex h-44 w-44 flex-col items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-lg active:scale-95"
      >
        <span className="text-5xl font-bold tabular-nums">{bn(session)}</span>
        <span className="mt-1 text-sm">/ {bn(target)} — চাপ দিন</span>
      </button>
      <div className="mx-auto mt-3 h-2.5 w-44 overflow-hidden rounded-full bg-[var(--sage)]">
        <div className="h-full bg-[var(--gold)] transition-all" style={{ width: `${(session / target) * 100}%` }} />
      </div>
      <p className="mt-3 text-center font-medium">এই জিকিরে সর্বমোট: {bn(count)} বার • এই রাউন্ডে {bn(session)}/{bn(target)}</p>
      <div className="mt-2 text-center">
        <button type="button" onClick={resetCurrent} className={ghostBtn} aria-label="এই জিকিরের হিসাব শূন্য করুন">এই জিকিরের হিসাব রিসেট করুন</button>
      </div>

      <div className="mt-4 border-t border-[var(--border)] pt-3">
        <p className="font-semibold">প্রতিটি জিকিরের মোট হিসাব</p>
        <ul className="mt-1 divide-y divide-[var(--border)]">
          {DHIKRS.map((d) => (
            <li key={d.bengali} className="flex items-center justify-between gap-2 py-2">
              <span className={d.bengali === dhikr ? "font-bold text-[var(--accent)]" : ""}>
                {d.bengali}
                {d.bengali === dhikr && <span className="ml-1 text-sm font-medium text-[var(--dim)]">(এখন পড়ছেন)</span>}
              </span>
              <span className="whitespace-nowrap font-semibold tabular-nums">{bn(totals[d.bengali] ?? 0)} বার</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          প্রতিটি জিকিরের হিসাব আলাদাভাবে আপনার অ্যাকাউন্টে সেভ থাকে — অ্যাপ বন্ধ করে পরে খুললেও প্রতিটির মোট এখানেই দেখা যাবে।
        </p>
      </div>
    </Card>
  );
}

// ---------- khatam tab (its own section: ৩০ দিনে ১ খতম) ----------

function KhatamTab({
  token, hijriYear, today, onOpenPara,
}: {
  token: string;
  hijriYear: number;
  today?: DayInfo;
  onOpenPara?: (para: number) => void;
}) {
  const queryClient = useQueryClient();
  const stateQ = useQuery({
    queryKey: ["mystate", token, hijriYear],
    queryFn: () => api.getMyState({ token, hijriYear }),
    // Seeded from the login/me response right after auth — no instant refetch.
    staleTime: 60_000,
    initialData: () =>
      readCache<ApiResponse<typeof api, "getMyState">>(`mystate|${token}|${hijriYear}`),
  });
  usePersistCache(`mystate|${token}|${hijriYear}`, stateQ.data);
  const khatamSet = useMemo(() => new Set(stateQ.data?.khatamDays ?? []), [stateQ.data]);
  const khatamMut = useMutation({
    mutationFn: async (v: { day: number; done: boolean }) =>
      await api.setKhatamDay({ token, hijriYear, day: v.day, done: v.done }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["mystate", token, hijriYear] }),
  });

  const todayPara = today?.isRamadan ? today.hijriDay : null;
  const todayJuz = todayPara ? KHATAM_PLAN[todayPara - 1] : undefined;
  const donePages = [...khatamSet].reduce((sum, d) => {
    const j = KHATAM_PLAN[d - 1];
    return sum + (j ? j.endPage - j.startPage + 1 : 0);
  }, 0);
  const todayDone = todayPara ? khatamSet.has(todayPara) : false;

  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>কোরআন খতম প্ল্যান — ৩০ দিনে ১ খতম</SectionTitle>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          প্রতিদিন ১ পারা (প্রায় ২০ পৃষ্ঠা) পড়লেই পুরো রমজানে একবার কোরআন খতম হবে। প্রতিদিনের অংশে পারার নামের পাশাপাশি সূরা ও আয়াতের ভাগও দেওয়া আছে — পড়া শেষ হলে টিক দিন, অগ্রগতি আপনার অ্যাকাউন্টে সেভ থাকবে।
        </p>
        <div className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--sage)]" role="progressbar" aria-valuenow={khatamSet.size} aria-valuemin={0} aria-valuemax={30} aria-label="খতম অগ্রগতি">
          <div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${(khatamSet.size / 30) * 100}%` }} />
        </div>
        <p className="mt-1.5 font-medium">
          {bn(khatamSet.size)} / ৩০ দিন সম্পন্ন • {bn(donePages)} / ৬০৪ পৃষ্ঠা পড়া হয়েছে
        </p>
        {khatamSet.size === 30 && (
          <p className="mt-1 font-semibold text-[var(--accent)]">আলহামদুলিল্লাহ! এবারের খতম সম্পন্ন হয়েছে।</p>
        )}
      </Card>

      {todayJuz && todayPara && (
        <Card className="border-[var(--gold)]">
          <SectionTitle>আজকের পড়া — {ordinalBn(todayPara)} রোজা</SectionTitle>
          <div className="mt-2 flex items-start gap-3">
            <input
              type="checkbox"
              id="khatam-today"
              checked={todayDone}
              onChange={(e) => khatamMut.mutate({ day: todayPara, done: e.target.checked })}
              className="mt-1 h-6 w-6 shrink-0 accent-[#0b3d2e]"
            />
            <label htmlFor="khatam-today" className="flex-1">
              <span className="text-lg font-bold">পারা {bn(todayJuz.para)}: {todayJuz.name}</span>
              <span className="block text-[var(--dim)]">{todayJuz.range}</span>
              <span className="block text-sm text-[var(--dim)]">পৃষ্ঠা {bn(todayJuz.startPage)}–{bn(todayJuz.endPage)} (মোট {bn(todayJuz.endPage - todayJuz.startPage + 1)} পৃষ্ঠা)</span>
              <span className="mt-0.5 block text-sm font-medium text-[var(--accent)]">
                {todayDone ? "আজকের পড়া শেষ হয়েছে ✓" : "পড়া শেষ হলে বামে টিক দিন"}
              </span>
            </label>
          </div>
          {onOpenPara && (
            <button
              type="button"
              onClick={() => onOpenPara(todayPara)}
              className="btn-gold mt-3 w-full rounded-lg px-4 py-2.5"
              aria-label={`পারা ${bn(todayPara)} কুরআন ট্যাবে পড়ুন ও শুনুন`}
            >
              ▶ এই পারাটি পড়ুন / শুনুন
            </button>
          )}
        </Card>
      )}

      <Card>
        <SectionTitle>৩০ দিনের পূর্ণ ভাগ</SectionTitle>
        <p className="mt-1 text-sm text-[var(--dim)]">
          বাক্সগুলো আমল ট্যাবের মতো ডান থেকে বামে সাজানো — ১ম দিন সবার ডানে, তারপর বামের দিকে এগিয়ে গেছে। পড়া শেষ হলে সেই দিনের বাক্সে চাপ দিলেই টিক পড়বে; আবার চাপ দিলে টিক উঠে যাবে।
        </p>
        <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5" dir="rtl">
          {KHATAM_PLAN.map((j) => {
            const done = khatamSet.has(j.para);
            const isToday = todayPara === j.para;
            return (
              <div
                key={j.para}
                className={`flex flex-col overflow-hidden rounded-lg border ${
                  done
                    ? "border-transparent bg-[var(--accent)] text-white"
                    : "border-[var(--border)] bg-[var(--surface)]"
                } ${isToday ? "ring-2 ring-[var(--gold)]" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => khatamMut.mutate({ day: j.para, done: !done })}
                  aria-pressed={done}
                  aria-label={`দিন ${bn(j.para)} — পারা ${bn(j.para)}: ${j.name}, ${j.range}, পৃষ্ঠা ${bn(j.startPage)} থেকে ${bn(j.endPage)} — ${done ? "পড়া হয়েছে" : "পড়া হয়নি"}`}
                  className="flex-1 px-1.5 py-2 text-center"
                >
                  <span className="block text-base font-bold leading-tight">দিন {bn(j.para)}</span>
                  <span className="block text-[0.8rem] font-semibold leading-tight">পারা {bn(j.para)}: {j.name}</span>
                  <span className={`mt-0.5 block text-[0.75rem] leading-snug ${done ? "text-white/85" : "text-[var(--dim)]"}`}>{j.range}</span>
                  <span className={`block text-[0.75rem] leading-tight ${done ? "text-white/85" : "text-[var(--dim)]"}`}>পৃষ্ঠা {bn(j.startPage)}–{bn(j.endPage)}</span>
                  <span className="mt-0.5 block text-[0.75rem] font-bold leading-tight">
                    {done ? "✓ পড়া হয়েছে" : isToday ? "আজকের পড়া" : "—"}
                  </span>
                </button>
                {onOpenPara && (
                  <button
                    type="button"
                    onClick={() => onOpenPara(j.para)}
                    aria-label={`পারা ${bn(j.para)} কুরআন ট্যাবে পড়ুন ও শুনুন`}
                    className={`px-1.5 py-1 text-[0.75rem] font-bold ${
                      done ? "bg-white/15 text-white" : "bg-[var(--sage)] text-[var(--accent)]"
                    }`}
                  >
                    ▶ পড়ুন/শুনুন
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

// ---------- morning & evening adhkar (সকাল-সন্ধ্যার আযকার) ----------

type AdhkarPeriod = "morning" | "evening";
type AdhkarProgress = {
  date: string;
  morning: Record<string, number>;
  evening: Record<string, number>;
};
const ADHKAR_CACHE_KEY = "adhkar-progress-v1";

/** স্থানীয় তারিখ "YYYY-MM-DD" আকারে — দৈনিক রিসেটের তুলনার জন্য। */
function localDateKey(d = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function loadAdhkarProgress(): AdhkarProgress {
  const today = localDateKey();
  const saved = readCache<AdhkarProgress>(ADHKAR_CACHE_KEY);
  // সংরক্ষিত তারিখ আজকের না হলে (নতুন দিন) সব হিসাব শূন্য থেকে শুরু।
  if (saved && saved.date === today) {
    return { date: today, morning: saved.morning ?? {}, evening: saved.evening ?? {} };
  }
  return { date: today, morning: {}, evening: {} };
}

function AdhkarSection() {
  const [period, setPeriod] = useState<AdhkarPeriod>(() => (new Date().getHours() < 12 ? "morning" : "evening"));
  const [progress, setProgress] = useState<AdhkarProgress>(loadAdhkarProgress);

  const items: AdhkarItem[] = period === "morning" ? MORNING_ADHKAR : EVENING_ADHKAR;
  const counts = progress[period];
  const periodBn = period === "morning" ? "সকালের" : "সন্ধ্যার";
  const doneCount = items.filter((it) => (counts[it.id] ?? 0) >= it.count).length;
  const allDone = doneCount === items.length;
  // প্রথম অসম্পন্ন আইটেমটিই সক্রিয় — সেটি সোনালি ring দিয়ে হাইলাইট হয়।
  const activeId = items.find((it) => (counts[it.id] ?? 0) < it.count)?.id;

  function save(next: AdhkarProgress) {
    setProgress(next);
    writeCache(ADHKAR_CACHE_KEY, next);
  }

  function tap(item: AdhkarItem) {
    const cur = counts[item.id] ?? 0;
    if (cur >= item.count) return; // সম্পন্ন আইটেমে ট্যাপে কিছু হয় না
    const nextCount = cur + 1;
    const next: AdhkarProgress = {
      ...progress,
      date: localDateKey(),
      [period]: { ...counts, [item.id]: nextCount },
    };
    save(next);
    if (nextCount >= item.count) {
      navigator.vibrate?.(80);
      // অটো-অ্যাডভান্স: পরের অসম্পন্ন আইটেমটি দৃশ্যে নিয়ে আসা।
      const nextItem = items.find((it) => it.id !== item.id && (next[period][it.id] ?? 0) < it.count);
      if (nextItem) {
        setTimeout(() => {
          document.getElementById(`adhkar-${period}-${nextItem.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 60);
      }
    }
  }

  function resetCurrent() {
    save({ ...progress, date: localDateKey(), [period]: {} });
  }

  return (
    <Card>
      <SectionTitle>সকাল-সন্ধ্যার আযকার</SectionTitle>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        হিসনুল মুসলিম অনুযায়ী সকাল ও সন্ধ্যার নির্বাচিত যিকিরসমূহ। প্রতিটি যিকির পড়ে কাউন্টার বোতামে ট্যাপ করুন — হিসাব এই ফোনেই সেভ থাকে, প্রতিদিন সকালে নতুন করে শুরু হয়।
      </p>

      <div className="mt-3 flex gap-2" role="group" aria-label="সকাল বা সন্ধ্যার আযকার বাছাই">
        {(["morning", "evening"] as AdhkarPeriod[]).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPeriod(p)}
            aria-pressed={period === p}
            className={`flex-1 rounded-lg px-3 py-2 font-semibold ${period === p ? "bg-[var(--accent)] text-white" : "border border-[var(--border)]"}`}
          >
            {p === "morning" ? "সকাল" : "সন্ধ্যা"}
          </button>
        ))}
      </div>

      <p className="mt-3 font-medium">আজকের {periodBn} আযকার: {bn(doneCount)}/{bn(items.length)} সম্পন্ন</p>
      <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-[var(--sage)]" role="progressbar" aria-valuenow={doneCount} aria-valuemin={0} aria-valuemax={items.length} aria-label={`${periodBn} আযকারের অগ্রগতি`}>
        <div className="h-full bg-[var(--gold)] transition-all" style={{ width: `${items.length ? (doneCount / items.length) * 100 : 0}%` }} />
      </div>
      {allDone && (
        <p className="mt-2 font-semibold text-[var(--accent)]">আলহামদুলিল্লাহ! আজকের {periodBn} আযকার সম্পন্ন হয়েছে।</p>
      )}

      <div className="mt-4 space-y-4">
        {items.map((item) => {
          const cur = Math.min(counts[item.id] ?? 0, item.count);
          const done = cur >= item.count;
          const isActive = !allDone && item.id === activeId;
          return (
            <article
              key={item.id}
              id={`adhkar-${period}-${item.id}`}
              className={`rounded-lg border p-3 ${done ? "border-[var(--gold)] bg-[var(--sage)]/40" : "border-[var(--border)]"} ${isActive ? "ring-2 ring-[var(--gold)]" : ""}`}
            >
              <h3 className="font-semibold text-[var(--accent)]">
                {item.title}
                {done && <span className="ml-2 rounded bg-[var(--sage)] px-1.5 py-0.5 text-xs font-medium text-[var(--text)]">সম্পন্ন ✓</span>}
                {!done && isActive && <span className="ml-2 rounded bg-[var(--gold)] px-1.5 py-0.5 text-xs font-medium text-[#231a00]">এখন পড়ুন</span>}
              </h3>
              <p className="mt-2 text-center text-[1.35rem] leading-[2.2]" dir="rtl" lang="ar">{item.arabic}</p>
              <p className="mt-2 leading-relaxed"><span className="font-medium text-[var(--dim)]">উচ্চারণ: </span>{item.transliteration}</p>
              <p className="mt-1 leading-relaxed"><span className="font-medium text-[var(--dim)]">অর্থ: </span>{item.bengali}</p>
              <p className="mt-1 text-sm text-[var(--dim)]">— {item.source}</p>
              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={() => tap(item)}
                  disabled={done}
                  aria-label={`${item.title} — ${bn(cur)}/${bn(item.count)} বার হয়েছে${done ? ", সম্পন্ন" : ", গুনতে ট্যাপ করুন"}`}
                  className={`inline-flex h-20 w-20 flex-col items-center justify-center rounded-full shadow-lg transition-transform ${done ? "bg-[var(--gold)] font-bold text-[#231a00]" : "bg-[var(--accent)] text-white active:scale-95"}`}
                >
                  {done ? (
                    <>
                      <span className="text-2xl leading-none">✓</span>
                      <span className="mt-1 text-sm tabular-nums">{bn(cur)}/{bn(item.count)}</span>
                    </>
                  ) : (
                    <>
                      <span className="text-2xl font-bold tabular-nums">{bn(cur)}/{bn(item.count)}</span>
                      <span className="mt-0.5 text-xs">ট্যাপ করুন</span>
                    </>
                  )}
                </button>
              </div>
            </article>
          );
        })}
      </div>

      <div className="mt-4 text-center">
        <button type="button" onClick={resetCurrent} className={ghostBtn} aria-label={`${periodBn} আযকারের হিসাব আবার শুরু করুন`}>
          আবার শুরু করুন
        </button>
      </div>
    </Card>
  );
}

// ---------- asmaul husna (আসমাউল হুসনা — আল্লাহর ৯৯ নাম) ----------

/** সেকেন্ড → "মি:সে" বাংলা সংখ্যায় (প্লেয়ারের সময় দেখানোর জন্য)। */
function fmtClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "০:০০";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${bn(m)}:${bn(String(s).padStart(2, "0"))}`;
}

function AsmaulHusnaSection() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  // তিলাওয়াত শুধু অনলাইন স্ট্রিম — অ্যাপে কোনো অডিও বান্ডল থাকে না।
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
    };
  }, []);

  function playOnline() {
    const audio = audioRef.current;
    if (!audio) return;
    setError(null);
    audio.src = ASMAUL_ONLINE_URL;
    void audio.play().catch(() => handleSourceError());
  }

  function handleSourceError() {
    // তিলাওয়াত শুধু অনলাইন — নেট না থাকলে সেই বার্তাই দেখায়।
    setPlaying(false);
    setError(
      typeof navigator !== "undefined" && navigator.onLine === false
        ? "তিলাওয়াত শুনতে ইন্টারনেট সংযোগ লাগবে।"
        : "অডিও চালানো যাচ্ছে না — আবার চেষ্টা করুন।",
    );
  }

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (!started) {
      // নেট না থাকলে স্ট্রিম চেষ্টাই নয় — সরাসরি বার্তা দেখায়।
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setError("তিলাওয়াত শুনতে ইন্টারনেট সংযোগ লাগবে।");
        return;
      }
      setStarted(true);
      playOnline();
      return;
    }
    if (audio.paused) {
      setError(null);
      void audio.play().catch(() => handleSourceError());
    } else {
      audio.pause();
    }
  }

  function seek(v: number) {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = v;
    setCur(v);
  }

  return (
    <Card>
      <SectionTitle>আসমাউল হুসনা — আল্লাহর ৯৯ নাম</SectionTitle>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        নবীজি (সা.) বলেছেন, আল্লাহর ৯৯টি নাম রয়েছে; যে ব্যক্তি সেগুলো মুখস্থ ও সংরক্ষণ করবে, সে জান্নাতে প্রবেশ করবে (বুখারি, মুসলিম)। নামগুলো পড়ুন অর্থসহ (পড়া সবসময় অফলাইনেই যাবে), আর পুরো তিলাওয়াত শুনুন অনলাইনে — শুনতে ইন্টারনেট সংযোগ লাগবে।
      </p>

      <div className="mt-3 rounded-lg bg-[var(--night)] p-4 text-white">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "তিলাওয়াত থামান" : "৯৯ নামের তিলাওয়াত শুনুন"}
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-2xl font-bold text-[#231a00] shadow-lg transition-transform active:scale-95"
          >
            {playing ? "⏸" : "▶"}
          </button>
          <div className="min-w-0">
            <p className="font-semibold text-[var(--gold)]">৯৯ নামের তিলাওয়াত</p>
            <p className="text-sm text-slate-300">
              {started ? "বাজছে: অনলাইন তিলাওয়াত" : "শুনতে প্লে বোতাম চাপুন"}
            </p>
          </div>
          <span className="ml-auto shrink-0 text-sm tabular-nums text-slate-300">
            {fmtClock(cur)} / {fmtClock(dur)}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={dur || 0}
          step={1}
          value={Math.min(cur, dur || 0)}
          onChange={(e) => seek(Number(e.target.value))}
          disabled={!started}
          aria-label="তিলাওয়াতের অবস্থান"
          className="mt-3 w-full accent-[var(--gold)]"
        />
        {error && <p className="mt-2 text-sm text-amber-300">{error}</p>}
        <audio
          ref={audioRef}
          preload="none"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setCur(0);
          }}
          onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
          onError={() => {
            if (started) handleSourceError();
          }}
        />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        {ASMAUL_HUSNA.map((n, i) => (
          <article key={i} className="rounded-lg border border-[var(--border)] p-3 text-center">
            <span className="inline-block rounded-full bg-[var(--sage)] px-2 py-0.5 text-xs font-semibold text-[var(--text)]">
              {bn(i + 1)}
            </span>
            <p className="mt-1.5 text-[1.45rem] leading-[1.9]" dir="rtl" lang="ar">{n.arabic}</p>
            <p className="font-semibold text-[var(--accent)]">{n.bn}</p>
            <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{n.meaning}</p>
          </article>
        ))}
      </div>

      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        তিলাওয়াতের উৎস: Wikimedia Commons (CC0 — পাবলিক ডোমেইন)।
      </p>
    </Card>
  );
}

// ---------- dua tab ----------

type DuaSectionId = "adhkar" | "qadr" | "hadith" | "ashra" | "duas" | "hadith30";

// দোয়া ট্যাবের অংশগুলো — ট্যাব খুললেই বর্গাকার কার্ডের গ্রিডে সবগুলো
// একসঙ্গে দেখা যায়; কার্ডে চাপ দিলে সেই অংশ খোলে, "← ফিরুন" বোতামে
// গ্রিডে ফেরা যায়। (আসমাউল হুসনা এখন নিজের আলাদা প্রধান ট্যাবে — তাই
// এই তালিকায় নেই।) অংশগুলো লুকানো অবস্থায়ও মাউন্ট থাকে, যাতে
// কাউন্টারসহ কোনো আচরণ বদলে না যায়।
const DUA_SECTIONS: { id: DuaSectionId; label: string; path: string }[] = [
  { id: "adhkar", label: "আযকার", path: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" },
  { id: "qadr", label: "লাইলাতুল কদর", path: "M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11ZM18.5 3.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6Z" },
  { id: "hadith", label: "আজকের হাদিস", path: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4H6.5A2.5 2.5 0 0 0 4 6.5v13ZM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5M8.5 8h7M8.5 11.5h4.5" },
  { id: "ashra", label: "আশরার দোয়া", path: "M12 3.5 13.8 8l4.7.4-3.5 3.1 1 4.6L12 13.7l-4 2.4 1-4.6L5.5 8.4 10.2 8Z" },
  { id: "duas", label: "দোয়াসমূহ", path: "M12 20.5C7 16.5 3 13.3 3 9.6 3 7 5 5 7.5 5c1.7 0 3.4.9 4.5 2.4C13.1 5.9 14.8 5 16.5 5 19 5 21 7 21 9.6c0 3.7-4 6.9-9 10.9Z" },
  { id: "hadith30", label: "৩০ দিনের হাদিস", path: "M8.5 6H21M8.5 12H21M8.5 18H21M3.6 6h.01M3.6 12h.01M3.6 18h.01" },
];

function DuaTab({ today }: { today?: DayInfo }) {
  const [section, setSection] = useState<DuaSectionId | null>(null);
  const hadithIdx = today?.isRamadan ? (today.hijriDay - 1) % 30 : 0;
  const qadrDua = DUAS.find((d) => d.title.includes("লাইলাতুল কদর")) ?? DUAS[3]!;
  const openLabel = DUA_SECTIONS.find((s) => s.id === section)?.label;
  return (
    <div className="space-y-4">
      {section === null ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="দোয়া ট্যাবের অংশসমূহ">
          {DUA_SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSection(s.id)}
              aria-label={`${s.label} খুলুন`}
              className="dua-grid-card flex aspect-square flex-col items-center justify-center gap-2.5 rounded-[var(--radius)] border border-[var(--gold)]/50 bg-[var(--surface)] p-3 text-center shadow-sm transition-transform active:scale-[0.97]"
            >
              <span className="tab-pill-active flex h-14 w-14 items-center justify-center rounded-2xl text-[var(--accent)]">
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={s.path} />
                </svg>
              </span>
              <span className="font-display-bn text-[1.05rem] font-semibold leading-snug text-[var(--text)]">{s.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setSection(null)}
            aria-label="সব অংশের তালিকায় ফিরুন"
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--gold)]/60 bg-[var(--surface)] px-3.5 py-2 text-sm font-semibold text-[var(--text)] shadow-sm transition-colors hover:bg-[var(--sage)]"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
            ফিরুন
          </button>
          <p className="font-display-bn text-lg font-semibold text-[var(--accent)]">{openLabel}</p>
        </div>
      )}

      <div hidden={section !== "adhkar"}>
        <AdhkarSection />
      </div>

      <div hidden={section !== "qadr"}>
      <section className="rounded-[var(--radius)] bg-[var(--night)] p-4 text-white shadow-sm">
        <h2 className="text-lg font-semibold text-[var(--gold)]">লাইলাতুল কদর</h2>
        <p className="mt-1 text-sm leading-relaxed text-slate-200">
          লাইলাতুল কদর হাজার মাসের চেয়েও উত্তম (সূরা আল-কদর: ৩)। রমজানের শেষ দশকের বেজোড় রাতগুলোতে (২১, ২৩, ২৫, ২৭, ২৯) এই রাত তালাশ করুন। আয়েশা (রা.)-কে নবীজি (সা.) এই দোয়াটি শিখিয়েছিলেন:
        </p>
        <p className="mt-3 text-center text-2xl leading-relaxed" dir="rtl" lang="ar">{qadrDua.arabic}</p>
        <p className="mt-2 leading-relaxed"><span className="text-slate-300">উচ্চারণ: </span>{qadrDua.transliteration}</p>
        <p className="mt-1 leading-relaxed"><span className="text-slate-300">অর্থ: </span>{qadrDua.bengali}</p>
        <p className="mt-1 text-sm text-slate-300">— {qadrDua.source}</p>
      </section>
      </div>

      <div hidden={section !== "hadith"}>
      <Card className="border-l-4 border-l-[var(--gold)]">
        <SectionTitle>{today?.isRamadan ? `${ordinalBn(today.hijriDay)} রোজার হাদিস` : "আজকের হাদিস"} — {hadithTopic(hadithIdx)}</SectionTitle>
        <p className="mt-2 leading-relaxed">{(HADITHS[hadithIdx] ?? HADITHS[0]!).text}</p>
        <p className="mt-2 text-sm text-[var(--dim)]">সূত্র: {(HADITHS[hadithIdx] ?? HADITHS[0]!).source}</p>
      </Card>
      </div>

      <div hidden={section !== "ashra"}>
      <Card>
        <SectionTitle>তিন আশরার দোয়া</SectionTitle>
        <p className="mt-1 text-sm text-[var(--dim)]">
          রমজানের তিন আশরা ক্রমানুসারে — প্রথম ১০ দিন রহমত, মাঝের ১০ দিন মাগফিরাত, শেষ ১০ দিন নাজাত। প্রতিটি আশরার জন্য একটি দোয়া আরবি, বাংলা উচ্চারণ ও অর্থসহ:
        </p>
        <div className="mt-2 space-y-5">
          {ASHRAS.map((a) => (
            <article key={a.name} className="border-b border-[var(--border)] pb-4 last:border-0 last:pb-0">
              <h3 className="font-semibold text-[var(--accent)]">
                {a.of} আশরা (রোজা {bn(a.startDay)}–{bn(a.endDay)}) — {a.dua.title}
                {today?.isRamadan && today.hijriDay >= a.startDay && today.hijriDay <= a.endDay && (
                  <span className="ml-2 rounded bg-[var(--sage)] px-1.5 py-0.5 text-xs font-medium text-[var(--text)]">চলছে</span>
                )}
              </h3>
              <p className="mt-1 text-sm text-[var(--dim)]">{a.note}</p>
              <p className="mt-2 text-center text-[1.35rem] leading-[2.2]" dir="rtl" lang="ar">{a.dua.arabic}</p>
              <p className="mt-2 leading-relaxed"><span className="font-medium text-[var(--dim)]">উচ্চারণ: </span>{a.dua.transliteration}</p>
              <p className="mt-1 leading-relaxed"><span className="font-medium text-[var(--dim)]">অর্থ: </span>{a.dua.bengali}</p>
              <p className="mt-1 text-sm text-[var(--dim)]">— {a.dua.source}</p>
            </article>
          ))}
        </div>
      </Card>

      </div>

      <div hidden={section !== "duas"}>
      <Card>
        <SectionTitle>প্রয়োজনীয় দোয়াসমূহ</SectionTitle>
        <div className="mt-2 space-y-5">
          {DUAS.map((d) => (
            <article key={d.title} className="border-b border-[var(--border)] pb-4 last:border-0 last:pb-0">
              <h3 className="font-semibold text-[var(--accent)]">{d.title}</h3>
              <p className="mt-2 text-center text-[1.35rem] leading-[2.2]" dir="rtl" lang="ar">{d.arabic}</p>
              <p className="mt-2 leading-relaxed"><span className="font-medium text-[var(--dim)]">উচ্চারণ: </span>{d.transliteration}</p>
              <p className="mt-1 leading-relaxed"><span className="font-medium text-[var(--dim)]">অর্থ: </span>{d.bengali}</p>
              <p className="mt-1 text-sm text-[var(--dim)]">— {d.source}</p>
            </article>
          ))}
        </div>
      </Card>

      </div>

      <div hidden={section !== "hadith30"}>
      <Card>
        <SectionTitle>৩০ দিনের হাদিস — পূর্ণ বিবরণ</SectionTitle>
        <p className="mt-1 text-sm text-[var(--dim)]">
          প্রতিদিনের হাদিসের সম্পূর্ণ বাংলা অর্থ ও সূত্র।
        </p>
        <ol className="mt-3 space-y-4">
          {HADITHS.map((h, i) => (
            <li key={i} className="border-b border-[var(--border)] pb-3 last:border-0 last:pb-0">
              <p className="font-semibold text-[var(--accent)]">
                {ordinalBn(i + 1)} রোজা — {hadithTopic(i)}
                {today?.isRamadan && today.hijriDay === i + 1 && (
                  <span className="ml-2 rounded bg-[var(--sage)] px-1.5 py-0.5 text-xs font-medium text-[var(--text)]">আজকের</span>
                )}
              </p>
              <p className="mt-1 leading-relaxed">{h.text}</p>
              <p className="mt-1 text-sm text-[var(--dim)]">সূত্র: {h.source}</p>
            </li>
          ))}
        </ol>
      </Card>
      </div>
    </div>
  );
}

// ---------- hisab tab (zakat + fitra) ----------

function HisabTab() {
  // Zakat state (all in taka except vori amounts)
  const [cash, setCash] = useState("");
  const [goldVori, setGoldVori] = useState("");
  const [goldPrice, setGoldPrice] = useState("");
  const [silverVori, setSilverVori] = useState("");
  const [silverPrice, setSilverPrice] = useState("");
  const [business, setBusiness] = useState("");
  const [debt, setDebt] = useState("");
  const num = (s: string) => {
    const v = Number(s.replace(/[^0-9.]/g, ""));
    return Number.isFinite(v) ? v : 0;
  };
  const goldValue = num(goldVori) * num(goldPrice);
  const silverValue = num(silverVori) * num(silverPrice);
  const totalAssets = num(cash) + goldValue + silverValue + num(business);
  const net = totalAssets - num(debt);
  const nisabGold = num(goldPrice) > 0 ? 7.5 * num(goldPrice) : null;
  const nisabSilver = num(silverPrice) > 0 ? 52.5 * num(silverPrice) : null;
  const nisab = nisabSilver ?? nisabGold;
  const zakatDue = nisab !== null && net >= nisab ? net * 0.025 : 0;

  // Fitra state — the rates come from the server, which stores the Islamic
  // Foundation's latest announced rate and updates itself when a new rate is
  // announced. The last fetched rates are cached on the phone, so offline
  // the calculator still shows (and uses) the newest rate it ever received.
  const fitraQ = useQuery({
    queryKey: ["fitra"],
    queryFn: () => api.getFitraRates({}),
    initialData: () => readCache<ApiResponse<typeof api, "getFitraRates">>("fitra"),
  });
  usePersistCache("fitra", fitraQ.data);
  const fitra = fitraQ.data?.fitra;
  const fitraRates = fitra?.rates ?? FITRA_RATES;
  const fitraYear = fitra?.hijriYear ?? 1447;
  const [fitraItem, setFitraItem] = useState<string | null>(null);
  const [fitraPersons, setFitraPersons] = useState("1");
  const selectedRate = fitraRates.find((r) => r.item === fitraItem) ?? fitraRates[0];
  const effectiveRate = selectedRate?.rate ?? 0;
  const fitraTotal = effectiveRate * Math.max(0, Math.floor(num(fitraPersons)));

  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>যাকাত ক্যালকুলেটর (টাকায়)</SectionTitle>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          নিসাব: স্বর্ণ ৭.৫ ভরি (৮৭.৪৮ গ্রাম) অথবা রৌপ্য ৫২.৫ ভরি (৬১২.৩৬ গ্রাম) সমমূল্যের সম্পদ এক বছর থাকলে যাকাত ফরজ হয়। যাকাতের হার মোট সম্পদের ২.৫%। স্বর্ণ-রৌপ্যের আজকের বাজারদর নিজে বসান — দর বসালেই নিসাব হিসাব হবে।
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="zk-cash" className="mb-1 block text-sm font-medium">নগদ টাকা ও ব্যাংক জমা (৳)</label>
            <input id="zk-cash" className={inputCls} inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} placeholder="০" />
          </div>
          <div>
            <label htmlFor="zk-biz" className="mb-1 block text-sm font-medium">ব্যবসার মাল ও অন্যান্য সম্পদ (৳)</label>
            <input id="zk-biz" className={inputCls} inputMode="decimal" value={business} onChange={(e) => setBusiness(e.target.value)} placeholder="০" />
          </div>
          <div>
            <label htmlFor="zk-gold" className="mb-1 block text-sm font-medium">স্বর্ণ (ভরি)</label>
            <input id="zk-gold" className={inputCls} inputMode="decimal" value={goldVori} onChange={(e) => setGoldVori(e.target.value)} placeholder="০" />
          </div>
          <div>
            <label htmlFor="zk-goldprice" className="mb-1 block text-sm font-medium">প্রতি ভরি স্বর্ণের দাম (৳)</label>
            <input id="zk-goldprice" className={inputCls} inputMode="decimal" value={goldPrice} onChange={(e) => setGoldPrice(e.target.value)} placeholder="আজকের বাজারদর" />
          </div>
          <div>
            <label htmlFor="zk-silver" className="mb-1 block text-sm font-medium">রৌপ্য (ভরি)</label>
            <input id="zk-silver" className={inputCls} inputMode="decimal" value={silverVori} onChange={(e) => setSilverVori(e.target.value)} placeholder="০" />
          </div>
          <div>
            <label htmlFor="zk-silverprice" className="mb-1 block text-sm font-medium">প্রতি ভরি রৌপ্যের দাম (৳)</label>
            <input id="zk-silverprice" className={inputCls} inputMode="decimal" value={silverPrice} onChange={(e) => setSilverPrice(e.target.value)} placeholder="আজকের বাজারদর" />
          </div>
          <div>
            <label htmlFor="zk-debt" className="mb-1 block text-sm font-medium">ঋণ / দেনা (৳) — বাদ যাবে</label>
            <input id="zk-debt" className={inputCls} inputMode="decimal" value={debt} onChange={(e) => setDebt(e.target.value)} placeholder="০" />
          </div>
        </div>
        <div className="mt-4 rounded-lg bg-[var(--sage)] p-3 leading-relaxed">
          <p>মোট সম্পদ: <b>{money(totalAssets)}</b> • ঋণ বাদে: <b>{money(Math.max(0, net))}</b></p>
          {nisabGold !== null && <p>স্বর্ণের নিসাব: {money(nisabGold)}</p>}
          {nisabSilver !== null && <p>রৌপ্যের নিসাব: {money(nisabSilver)}</p>}
          {nisab === null ? (
            <p className="mt-1 font-medium">নিসাব যাচাইয়ের জন্য স্বর্ণ বা রৌপ্যের বর্তমান বাজারদর বসান।</p>
          ) : net >= nisab ? (
            <p className="mt-1 text-lg font-bold text-[var(--accent)]">আপনার যাকাত এসেছে: {money(zakatDue)}</p>
          ) : (
            <p className="mt-1 font-medium">আপনার সম্পদ নিসাবের নিচে — এই হিসাব অনুযায়ী যাকাত ফরজ হয়নি।</p>
          )}
          <p className="mt-1 text-sm text-[var(--dim)]">সাধারণ হিসাবের জন্য এই ক্যালকুলেটর; জটিল ক্ষেত্রে নির্ভরযোগ্য আলেমের পরামর্শ নিন।</p>
        </div>
      </Card>

      <Card>
        <SectionTitle>ফিতরার হিসাব</SectionTitle>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          নিচের হার ইসলামিক ফাউন্ডেশনের সর্বশেষ ঘোষিত ({bn(fitraYear)} হিজরি) হার। নতুন হার ঘোষণা হলেই তা নিজে থেকে এখানে এসে যাবে — আপনাকে কিছুই করতে হবে না। ইন্টারনেট না থাকলেও সর্বশেষ পাওয়া হারটাই এখানে দেখাবে ও হিসাব হবে।
        </p>
        <div className="mt-3 space-y-2" role="radiogroup" aria-label="ফিতরার ধরন">
          {fitraRates.map((r) => (
            <label key={r.item} className="flex cursor-pointer items-center gap-3 rounded-lg border border-[var(--border)] px-3 py-2">
              <input
                type="radio"
                name="fitra-rate"
                checked={selectedRate?.item === r.item}
                onChange={() => setFitraItem(r.item)}
                className="h-5 w-5 accent-[#0b3d2e]"
              />
              <span className="flex-1">{r.item}</span>
              <b>{money(r.rate)}</b>
            </label>
          ))}
        </div>
        <div className="mt-3">
          <label htmlFor="ft-persons" className="mb-1 block text-sm font-medium">পরিবারের সদস্য সংখ্যা</label>
          <input id="ft-persons" className={inputCls} inputMode="numeric" value={fitraPersons} onChange={(e) => setFitraPersons(e.target.value)} placeholder="১" />
        </div>
        <p className="mt-3 rounded-lg bg-[var(--sage)] p-3 text-lg font-bold text-[var(--accent)]">
          মোট ফিতরা: {money(fitraTotal)} <span className="text-sm font-normal text-[var(--dim)]">({bn(Math.max(0, Math.floor(num(fitraPersons))))} জন × {money(effectiveRate)})</span>
        </p>
        <p className="mt-1 text-sm text-[var(--dim)]">ফিতরা ঈদের নামাজের আগেই গরিব-মিসকিনের কাছে পৌঁছে দেওয়া উত্তম।</p>
        {fitra && (
          <p className="mt-1 text-sm text-[var(--dim)]">
            সূত্র: {fitra.sourceName}
            {fitra.announcedOn ? ` • ঘোষণা: ${fmtISODateBn(fitra.announcedOn)}` : ""}
            {fitra.sourceUrl && (
              <>
                {" • "}
                <a href={fitra.sourceUrl} target="_blank" rel="noreferrer" className="underline">ঘোষণার খবরটি দেখুন</a>
              </>
            )}
          </p>
        )}
      </Card>
    </div>
  );
}

// ---------- notifications card (permission + hadith schedule) ----------

function NotificationCard({
  hadithNotif, onToggleHadithNotif, waqtHadith, onToggleWaqtHadith,
  fastRemind, onToggleFastRemind, impDays, onToggleImpDays,
  lockNames, onToggleLockNames, lockNamesInterval, onChangeLockNamesInterval,
}: {
  hadithNotif: boolean;
  onToggleHadithNotif: (on: boolean) => void;
  waqtHadith: boolean;
  onToggleWaqtHadith: (on: boolean) => void;
  fastRemind: boolean;
  onToggleFastRemind: (on: boolean) => void;
  impDays: boolean;
  onToggleImpDays: (on: boolean) => void;
  lockNames: boolean;
  onToggleLockNames: (on: boolean) => void;
  lockNamesInterval: number;
  onChangeLockNamesInterval: (min: number) => void;
}) {
  const native = isNativeShell();
  const [perm, setPerm] = useState(() => notificationPermission());
  // The OS permission state is the source of truth for this card. The
  // localStorage copy is only a first-paint hint, so a returning user who
  // already granted permission does not see the "turn on" button flash
  // before the real check lands; the check runs on mount and on every
  // return to the foreground and immediately corrects the hint — also
  // when permission was revoked in the phone's own settings.
  const [nativePerm, setNativePerm] = useState<NativePermState>(() => {
    try {
      return localStorage.getItem("ramadan-notif-perm") === "granted" ? "granted" : "unsupported";
    } catch {
      return "unsupported";
    }
  });
  const [exactState, setExactState] = useState<"granted" | "denied" | "unsupported">("unsupported");
  const [testMsg, setTestMsg] = useState("");

  // Re-read the real OS permission states and settle the UI from them.
  const refreshNativePerms = useCallback(async () => {
    const p = await nativeCheckPermission();
    setNativePerm(p);
    try {
      localStorage.setItem("ramadan-notif-perm", p);
    } catch {
      // hint just won't persist; the OS check still governs this session
    }
    if (p === "granted") {
      // Let the app-level OS schedule sync re-run now that permission is
      // known to be granted; it reconciles by stable ids, so nothing is
      // scheduled twice.
      window.dispatchEvent(new Event("amolkhata:notif-perm"));
    }
    void nativeExactAlarmState().then(setExactState);
  }, []);

  useEffect(() => {
    if (!native) {
      const onVis = () => {
        if (document.visibilityState === "visible") setPerm(notificationPermission());
      };
      document.addEventListener("visibilitychange", onVis);
      window.addEventListener("focus", onVis);
      return () => {
        document.removeEventListener("visibilitychange", onVis);
        window.removeEventListener("focus", onVis);
      };
    }
    void refreshNativePerms();
    const onVis = () => {
      if (document.visibilityState === "visible") void refreshNativePerms();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onVis);
    };
  }, [native, refreshNativePerms]);

  async function enable() {
    const p = await requestNotificationPermission();
    setPerm(p);
  }
  async function enableNative() {
    await nativeRequestPermission();
    // Android can resolve the permission request with the pre-dialog
    // state, so never trust its return value — settle the UI from fresh
    // OS checks, now and once more shortly after (a grant can land a
    // beat after the dialog closes).
    await refreshNativePerms();
    window.setTimeout(() => void refreshNativePerms(), 700);
  }
  async function test() {
    setTestMsg("");
    const ok = await showNotification(
      "আজকের হাদিস — সেহরির বরকত",
      "তোমরা সেহরি খাও; কেননা সেহরিতে বরকত রয়েছে।\n— সহিহ বুখারি: ১৯২৩",
      "hadith-test",
    );
    setTestMsg(ok ? "পরীক্ষামূলক নোটিফিকেশন পাঠানো হয়েছে — ফোনের নোটিফিকেশন প্যানেলে দেখুন।" : "নোটিফিকেশন পাঠানো যায়নি — অনুমতি দেওয়া আছে কিনা দেখুন।");
  }
  async function testNative() {
    setTestMsg("");
    const ok = await nativeShowNow(
      "আজকের হাদিস — সেহরির বরকত",
      "তোমরা সেহরি খাও; কেননা সেহরিতে বরকত রয়েছে।\n— সহিহ বুখারি: ১৯২৩",
    );
    setTestMsg(ok ? "পরীক্ষামূলক নোটিফিকেশন পাঠানো হয়েছে — ফোনের নোটিফিকেশন প্যানেলে দেখুন।" : "নোটিফিকেশন পাঠানো যায়নি — অনুমতি দেওয়া আছে কিনা দেখুন।");
  }

  if (native) {
    return (
      <Card>
        <SectionTitle>নোটিফিকেশন</SectionTitle>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          এই Android অ্যাপে হাদিসের নোটিফিকেশন ও সেহরির অ্যালার্ম ফোনের নিজের সিস্টেমে সময়মতো সেট হয়ে থাকে — অ্যাপ পুরোপুরি বন্ধ থাকলেও, এমনকি ফোন রিস্টার্ট হলেও ঠিক সময়ে আসবে।
        </p>

        {nativePerm !== "granted" && (
          <button type="button" onClick={enableNative} className={`${primaryBtn} mt-3`} aria-label="নোটিফিকেশনের অনুমতি দিন">
            নোটিফিকেশন চালু করুন
          </button>
        )}
        {nativePerm === "denied" && (
          <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-200">
            নোটিফিকেশনের অনুমতি বন্ধ করা আছে। চালু করতে ফোনের Settings → Apps → আমলখাতা → Notifications থেকে Allow করুন।
          </p>
        )}
        {nativePerm === "granted" && (
          <>
            <p className="mt-3 text-sm font-medium text-[var(--accent)]">নোটিফিকেশন চালু আছে ✓</p>
            <button type="button" onClick={testNative} className={`${ghostBtn} mt-2`} aria-label="পরীক্ষামূলক নোটিফিকেশন পাঠান">
              পরীক্ষামূলক নোটিফিকেশন পাঠান
            </button>
            {testMsg && <p role="status" className="mt-2 text-sm text-[var(--dim)]">{testMsg}</p>}
          </>
        )}

        {nativePerm === "granted" && exactState === "denied" && (
          <div className="mt-3 rounded-lg bg-[var(--sage)] px-3 py-2">
            <p className="text-sm leading-relaxed">
              ঠিক মিনিটে বাজতে অ্যালার্মের আলাদা অনুমতি লাগে (Android-এর নিয়ম)। অনুমতি না দিলে নোটিফিকেশন কয়েক মিনিট দেরিতে আসতে পারে।
            </p>
            <button
              type="button"
              onClick={() => void nativeOpenExactAlarmSettings()}
              className={`${ghostBtn} mt-2`}
              aria-label="সঠিক সময়ের অ্যালার্মের অনুমতি দিন"
            >
              সঠিক সময়ের অ্যালার্মের অনুমতি দিন
            </button>
          </div>
        )}
        {nativePerm === "granted" && exactState === "granted" && (
          <p className="mt-2 text-sm text-[var(--dim)]">সঠিক সময়ের অ্যালার্মের অনুমতিও দেওয়া আছে ✓</p>
        )}

        <label className="mt-4 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={hadithNotif}
            onChange={(e) => onToggleHadithNotif(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
            aria-label="প্রতিদিন দুইবার হাদিসের নোটিফিকেশন"
          />
          <span className="font-medium">প্রতিদিন দুইবার হাদিসের নোটিফিকেশন</span>
        </label>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={waqtHadith}
            onChange={(e) => onToggleWaqtHadith(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
            aria-label="ওয়াক্তে নামাজের হাদিস"
          />
          <span className="font-medium">ওয়াক্তে নামাজের হাদিস</span>
        </label>
        <p className="mt-1 pl-9 text-xs leading-relaxed text-[var(--dim)]">
          প্রতিটি ওয়াক্ত শুরুতে (ফজর, যোহর, আসর, মাগরিব, এশা) নামাজের ফজিলতের একটি সহীহ হাদিস আসবে — আপনার জেলার সময় অনুযায়ী।
        </p>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={fastRemind}
            onChange={(e) => onToggleFastRemind(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
            aria-label="বিশেষ রোজার রিমাইন্ডার"
          />
          <span className="font-medium">বিশেষ রোজার রিমাইন্ডার</span>
        </label>
        <p className="mt-1 pl-9 text-xs leading-relaxed text-[var(--dim)]">
          প্রতি সোমবার ও বৃহস্পতিবার এবং প্রতি হিজরি মাসের আইয়ামে বীজে (১৩, ১৪, ১৫ তারিখ) নফল রোজার জন্য আগের দিন সন্ধ্যায় একটি রিমাইন্ডার ও ওই দিন ফজরের ৪৫ মিনিট আগে সেহরির রিমাইন্ডার আসবে। রমজান মাসে এই রিমাইন্ডার আসবে না।
        </p>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={impDays}
            onChange={(e) => onToggleImpDays(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
            aria-label="গুরুত্বপূর্ণ দিনের সতর্কতা"
          />
          <span className="font-medium">গুরুত্বপূর্ণ দিনের সতর্কতা</span>
        </label>
        <p className="mt-1 pl-9 text-xs leading-relaxed text-[var(--dim)]">
          ঈদুল ফিতর ও ঈদুল আজহার ৩ দিন আগে একটি আগাম সতর্কতা এবং প্রতিটি গুরুত্বপূর্ণ দিনের — আরাফা, আশুরা, লাইলাতুল কদরের বেজোড় রাতগুলো, শবে বরাত, শবে মেরাজ ও ঈদে মিলাদুন্নবী (সা.) — আগের সন্ধ্যায় একটি সতর্কতা আসবে।
        </p>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={lockNames}
            onChange={(e) => onToggleLockNames(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
            aria-label="লক স্ক্রিনে ৯৯ নাম"
          />
          <span className="font-medium">লক স্ক্রিনে ৯৯ নাম</span>
        </label>
        <p className="mt-1 pl-9 text-xs leading-relaxed text-[var(--dim)]">
          ফোনের লক স্ক্রিনে একটি নীরব কার্ডে আল্লাহর ৯৯ নামের একটি করে বাংলা নাম (❤️ সহ) থাকবে — নির্দিষ্ট ব্যবধানে নিজে নিজে পরের নামটি এসে আগেরটির জায়গা নেবে, পরপর ১ থেকে ৯৯ পর্যন্ত ঘুরে। কোনো শব্দ বা ভাইব্রেশন হবে না, আর ফোনের ওয়ালপেপার একদমই বদলাবে না। কার্ডের চেহারা ফোনের সিস্টেমই ঠিক করে।
        </p>
        {lockNames && (
          <>
            <p className="mt-3 pl-9 text-sm font-medium">কতক্ষণ পর পর নাম বদলাবে</p>
            <div className="mt-2 grid grid-cols-3 gap-2 pl-9" role="group" aria-label="নাম বদলানোর ব্যবধান">
              {[
                { v: 15, label: "১৫ মিনিট" },
                { v: 30, label: "৩০ মিনিট" },
                { v: 60, label: "৬০ মিনিট" },
              ].map((o) => (
                <button
                  key={o.v}
                  type="button"
                  aria-pressed={lockNamesInterval === o.v}
                  onClick={() => onChangeLockNamesInterval(o.v)}
                  className={`rounded-lg px-2 py-2 font-medium ${lockNamesInterval === o.v ? "bg-[var(--accent)] text-white" : "border border-[var(--border)]"}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </>
        )}
      </Card>
    );
  }

  return (
    <Card>
      <SectionTitle>নোটিফিকেশন</SectionTitle>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        নোটিফিকেশন চালু থাকলে সেহরির অ্যালার্ম ও প্রতিদিনের হাদিস ফোনের নোটিফিকেশন প্যানেলে আসবে — অ্যাপ সামনে খোলা না থাকলেও, যতক্ষণ অ্যাপটি ব্যাকগ্রাউন্ডে আছে।
      </p>

      {perm === "unsupported" && (
        <p className="mt-3 rounded-lg bg-[var(--sage)] px-3 py-2 text-sm">
          এই ব্রাউজারে নোটিফিকেশনের সুবিধা নেই — অ্যালার্ম ও হাদিস অ্যাপের ভেতরেই দেখতে পাবেন।
        </p>
      )}
      {perm === "default" && (
        <button type="button" onClick={enable} className={`${primaryBtn} mt-3`} aria-label="নোটিফিকেশনের অনুমতি দিন">
          নোটিফিকেশন চালু করুন
        </button>
      )}
      {perm === "denied" && (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-200">
          নোটিফিকেশনের অনুমতি বন্ধ করা আছে। চালু করতে ব্রাউজারের সাইট সেটিংস থেকে এই অ্যাপের নোটিফিকেশন Allow করুন।
        </p>
      )}
      {perm === "granted" && (
        <>
          <p className="mt-3 text-sm font-medium text-[var(--accent)]">নোটিফিকেশন চালু আছে ✓</p>
          <button type="button" onClick={test} className={`${ghostBtn} mt-2`} aria-label="পরীক্ষামূলক নোটিফিকেশন পাঠান">
            পরীক্ষামূলক নোটিফিকেশন পাঠান
          </button>
          {testMsg && <p role="status" className="mt-2 text-sm text-[var(--dim)]">{testMsg}</p>}
        </>
      )}

      <label className="mt-4 flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={hadithNotif}
          onChange={(e) => onToggleHadithNotif(e.target.checked)}
          className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
          aria-label="প্রতিদিন দুইবার হাদিসের নোটিফিকেশন"
        />
        <span className="font-medium">প্রতিদিন দুইবার হাদিসের নোটিফিকেশন</span>
      </label>
    </Card>
  );
}

// ---------- settings + admin tab ----------

function SettingsTab({
  user, token, onLogout, hadithNotif, onToggleHadithNotif, waqtHadith, onToggleWaqtHadith,
  fastRemind, onToggleFastRemind, impDays, onToggleImpDays, darkMode, onToggleDarkMode,
  lockNames, onToggleLockNames, lockNamesInterval, onChangeLockNamesInterval,
}: {
  user: User;
  token: string;
  onLogout: () => void;
  hadithNotif: boolean;
  onToggleHadithNotif: (on: boolean) => void;
  waqtHadith: boolean;
  onToggleWaqtHadith: (on: boolean) => void;
  fastRemind: boolean;
  onToggleFastRemind: (on: boolean) => void;
  impDays: boolean;
  onToggleImpDays: (on: boolean) => void;
  lockNames: boolean;
  onToggleLockNames: (on: boolean) => void;
  lockNamesInterval: number;
  onChangeLockNamesInterval: (min: number) => void;
  darkMode: boolean;
  onToggleDarkMode: (on: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(user.name);
  const [savedMsg, setSavedMsg] = useState("");
  const update = useMutation({
    mutationFn: async (v: Parameters<typeof api.updateSettings>[0]) => await api.updateSettings(v),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["me", token] });
      setSavedMsg("সেভ হয়েছে ✓");
      setTimeout(() => setSavedMsg(""), 2500);
    },
    onError: () => setSavedMsg("সেভ হয়নি — আবার চেষ্টা করুন"),
  });

  const adminQ = useQuery({
    queryKey: ["admin", token],
    queryFn: () => api.adminStats({ token }),
    enabled: user.isAdmin,
  });

  return (
    <div className="space-y-4">
      <Card>
        <SectionTitle>আমার তথ্য</SectionTitle>
        <div className="mt-3 space-y-3">
          <div>
            <label htmlFor="st-name" className="mb-1 block text-sm font-medium">নাম</label>
            <input id="st-name" {...FIELDS.updateSettings.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <p className="text-sm text-[var(--dim)]">মোবাইল: {bn(user.phone)}</p>
          <div>
            <label htmlFor="st-district" className="mb-1 block text-sm font-medium">আমার জেলা</label>
            <select
              id="st-district"
              className={inputCls}
              value={user.districtEn}
              onChange={(e) => update.mutate({ token, districtEn: e.target.value })}
              aria-label="আমার জেলা"
            >
              {DISTRICTS.map((d) => (
                <option key={d.en} value={d.en}>{d.bn}</option>
              ))}
            </select>
          </div>
          <button type="button" className={primaryBtn} disabled={update.isPending || name.trim().length < 2}
            onClick={() => update.mutate({ token, name: name.trim() })}>
            নাম সেভ করুন
          </button>
          {savedMsg && <p role="status" className="text-sm font-medium text-[var(--accent)]">{savedMsg}</p>}
        </div>
      </Card>

      <Card>
        <SectionTitle>অক্ষরের আকার</SectionTitle>
        <p className="mt-1 text-sm text-[var(--dim)]">পড়তে সুবিধার জন্য বড় অক্ষর বেছে নিন।</p>
        <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="অক্ষরের আকার">
          {([
            { v: "normal", label: "স্বাভাবিক" },
            { v: "large", label: "বড়" },
            { v: "xlarge", label: "আরও বড়" },
          ] as const).map((o) => (
            <button
              key={o.v}
              type="button"
              aria-pressed={user.fontSize === o.v}
              onClick={() => update.mutate({ token, fontSize: o.v })}
              className={`rounded-lg px-2 py-2 font-medium ${user.fontSize === o.v ? "bg-[var(--accent)] text-white" : "border border-[var(--border)]"}`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </Card>

      <Card>
        <SectionTitle>ডার্ক মোড</SectionTitle>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={darkMode}
            onChange={(e) => onToggleDarkMode(e.target.checked)}
            className="h-6 w-6 shrink-0 accent-[#0b3d2e]"
            aria-label="ডার্ক মোড"
          />
          <span className="font-medium">ডার্ক মোড চালু রাখুন</span>
        </label>
        <p className="mt-1 pl-9 text-sm leading-relaxed text-[var(--dim)]">
          চালু করলে পুরো অ্যাপ গাঢ় সবুজ-কালো প্রো রূপ নেবে — রাতে বা কম আলোতে পড়তে আরাম। পছন্দটি এই ফোনেই সেভ থাকবে।
        </p>
      </Card>

      <NotificationCard
        hadithNotif={hadithNotif}
        onToggleHadithNotif={onToggleHadithNotif}
        waqtHadith={waqtHadith}
        onToggleWaqtHadith={onToggleWaqtHadith}
        fastRemind={fastRemind}
        onToggleFastRemind={onToggleFastRemind}
        impDays={impDays}
        onToggleImpDays={onToggleImpDays}
        lockNames={lockNames}
        onToggleLockNames={onToggleLockNames}
        lockNamesInterval={lockNamesInterval}
        onChangeLockNamesInterval={onChangeLockNamesInterval}
      />

      <Card>
        <SectionTitle>অফলাইনেও সব চলবে</SectionTitle>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          অ্যাপের সব জরুরি তথ্য — নামাজের সময়সূচি, রমজানের ক্যালেন্ডার, দোয়া-হাদিস, খতমের পরিকল্পনা আর ফিতরার সর্বশেষ হার — আপনার ফোনেই সংরক্ষিত থাকে। তাই ইন্টারনেট না থাকলেও অ্যাপ পুরোপুরি চলবে এবং সর্বশেষ তথ্যটাই দেখাবে। আর যখনই ইন্টারনেট আসবে, নতুন আপডেটগুলো নিজে থেকে এসে এখানেই হালনাগাদ হয়ে যাবে — আপনাকে কিছুই করতে হবে না।
        </p>
      </Card>

      <Card>
        <SectionTitle>সেহরির অ্যালার্ম</SectionTitle>
        <label className="mt-3 flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={user.alarmEnabled}
            onChange={(e) => update.mutate({ token, alarmEnabled: e.target.checked })}
            className="h-6 w-6 accent-[#0b3d2e]"
            aria-label="সেহরির অ্যালার্ম চালু"
          />
          <span className="font-medium">অ্যালার্ম চালু রাখুন</span>
        </label>
        <div className="mt-3">
          <label htmlFor="st-alarm-min" className="mb-1 block text-sm font-medium">সেহরি শেষ হওয়ার কত মিনিট আগে বাজবে</label>
          <select
            id="st-alarm-min"
            className={inputCls}
            value={user.alarmMinutes}
            onChange={(e) => update.mutate({ token, alarmMinutes: Number(e.target.value) })}
            aria-label="অ্যালার্মের সময়"
          >
            {[15, 30, 45, 60, 90].map((m) => (
              <option key={m} value={m}>{bn(m)} মিনিট আগে</option>
            ))}
          </select>
        </div>
        <button type="button" className={`${ghostBtn} mt-3`} onClick={() => playAlarmSound()} aria-label="অ্যালার্মের শব্দ পরীক্ষা করুন">
          অ্যালার্ম পরীক্ষা করুন
        </button>
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
          অ্যালার্ম চালু থাকলে নির্ধারিত সময়ে শব্দসহ ব্যানার ও (অনুমতি দিলে) নোটিফিকেশন আসবে — অ্যাপ ব্যাকগ্রাউন্ডে থাকলেও বাজবে, যতক্ষণ ফোন চালু আছে ও অ্যাপটি পুরোপুরি বন্ধ করে দেওয়া হয়নি। ফোন বন্ধ/রিস্টার্ট হলে বা অ্যাপ জোর করে বন্ধ করলে ওয়েব অ্যাপের অ্যালার্ম বাজতে পারে না — তাই নিশ্চিত ঘুম ভাঙানোর জন্য ফোনের নিজের অ্যালার্মও সেট করে রাখুন।
        </p>
      </Card>

      {user.isAdmin && (
        <Card>
          <SectionTitle>অ্যাডমিন — অ্যাপ ব্যবহারের হিসাব</SectionTitle>
          <p className="mt-1 text-sm text-[var(--dim)]">এই তথ্য শুধু আপনি (অ্যাডমিন) দেখতে পারছেন। সাধারণ ব্যবহারকারীরা এটি দেখতে পান না।</p>
          {adminQ.isPending && <p className="mt-2 text-[var(--dim)]">লোড হচ্ছে…</p>}
          {adminQ.data && (
            <>
              <div className="mt-3 grid grid-cols-2 gap-3 text-center">
                <div className="rounded-lg bg-[var(--sage)] p-3">
                  <p className="text-3xl font-bold">{bn(adminQ.data.totalUsers)}</p>
                  <p className="text-sm">মোট অ্যাকাউন্ট</p>
                </div>
                <div className="rounded-lg bg-[var(--sage)] p-3">
                  <p className="text-3xl font-bold">{bn(adminQ.data.active24h)}</p>
                  <p className="text-sm">গত ২৪ ঘণ্টায় ব্যবহার করেছেন</p>
                </div>
                <div className="rounded-lg bg-[var(--sage)] p-3">
                  <p className="text-3xl font-bold">{bn(adminQ.data.active7d)}</p>
                  <p className="text-sm">গত ৭ দিনে ব্যবহার করেছেন</p>
                </div>
                <div className="rounded-lg bg-[var(--sage)] p-3">
                  <p className="text-3xl font-bold">{bn(adminQ.data.totalRozaMarks)}</p>
                  <p className="text-sm">মোট রোজার হিসাব রাখা হয়েছে</p>
                </div>
              </div>
              <h3 className="mt-4 font-semibold">সব অ্যাকাউন্ট</h3>
              <ul className="mt-1 divide-y divide-[var(--border)]">
                {adminQ.data.users.map((u) => (
                  <li key={u.id} className="py-2">
                    <p className="font-medium">
                      {u.name} {u.isAdmin && <span className="rounded bg-[var(--gold)] px-1.5 py-0.5 text-xs font-bold text-[#231a00]">অ্যাডমিন</span>}
                    </p>
                    <p className="text-sm text-[var(--dim)]">
                      {bn(u.phone)} • {findDistrict(u.districtEn).bn} • শেষ ব্যবহার: {bn(new Date(u.lastActiveAt).toLocaleString("en-GB"))}
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      )}

      <Card>
        <SectionTitle>সময়ের উৎস</SectionTitle>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          নামাজ ও সেহরি-ইফতারের সময় প্রতিটি জেলার অবস্থান অনুযায়ী ইসলামিক ফাউন্ডেশনের অনুসৃত পদ্ধতিতে (ফজর ১৮°, হানাফি আসর) হিসাব করা হয়। রমজানের শুরু ও শেষ চাঁদ দেখার উপর নির্ভরশীল — জাতীয় চাঁদ দেখা কমিটি ও ইসলামিক ফাউন্ডেশনের চূড়ান্ত ঘোষণাই প্রযোজ্য।
        </p>
        <button type="button" onClick={onLogout} className="mt-3 w-full rounded-lg border border-red-300 px-4 py-2.5 font-semibold text-red-700 dark:border-red-800 dark:text-red-300" aria-label="লগ আউট করুন">
          লগ আউট
        </button>
      </Card>
    </div>
  );
}

// ---------- app root ----------

export function App() {
  const queryClient = useQueryClient();
  const [token, setToken] = useState<string>(() => localStorage.getItem("ramadan-app-token") ?? "");
  const [tab, setTab] = useState<TabId>("home");
  const [menuOpen, setMenuOpen] = useState(false);
  const [quranPara, setQuranPara] = useState<number | null>(null);
  const [qiblaOpen, setQiblaOpen] = useState(false);
  // A tap on a waqt prayer-hadith notification lands here: the route is
  // kept (and persisted, so a cold start or a detour through the login
  // screen cannot lose it) until the user is in the app, then the exact
  // hadith opens in its own full view (waqtView) over the dua tab.
  const [pendingRoute, setPendingRoute] = useState<WaqtHadithRoute | null>(() => {
    try {
      const raw = localStorage.getItem("ramadan-pending-route");
      if (!raw) return null;
      const p = JSON.parse(raw) as Partial<WaqtHadithRoute>;
      if (
        typeof p.dateISO === "string" &&
        typeof p.waqtIdx === "number" &&
        typeof p.hadithIdx === "number"
      ) {
        return { dateISO: p.dateISO, waqtIdx: p.waqtIdx, hadithIdx: p.hadithIdx };
      }
    } catch {
      // unreadable state — no route to honour
    }
    return null;
  });
  const [waqtView, setWaqtView] = useState<WaqtHadithRoute | null>(null);
  // When the last fresh login/register happened — used to skip the
  // redundant heartbeat + me refetch right after it.
  const freshAuthAtRef = useRef(0);
  // The Quran tab stays mounted once first opened so a recitation in
  // progress (and the reading/focus position) survives switching to
  // other tabs and back.
  const [quranMounted, setQuranMounted] = useState(false);
  if (tab === "quran" && !quranMounted) setQuranMounted(true);
  const openParaInQuran = (para: number) => {
    setQuranPara(para);
    setTab("quran");
  };
  const [todayISO, setTodayISO] = useState(() => isoOf(dhakaNow()));
  const alarmRungFor = useRef<string>("");
  const [alarmBanner, setAlarmBanner] = useState(false);
  const [hadithNotif, setHadithNotif] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ramadan-hadith-notif") !== "off";
    } catch {
      return true;
    }
  });

  function toggleHadithNotif(on: boolean) {
    setHadithNotif(on);
    try {
      localStorage.setItem("ramadan-hadith-notif", on ? "on" : "off");
    } catch {
      // preference just won't persist across restarts
    }
  }

  // Prayer hadith at each waqt start (native shell only — scheduled with
  // the OS via syncNativeSchedule). Device-local preference, same pattern
  // as the twice-daily hadith toggle above; defaults to on.
  const [waqtHadith, setWaqtHadith] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ramadan-waqt-hadith") !== "off";
    } catch {
      return true;
    }
  });

  function toggleWaqtHadith(on: boolean) {
    setWaqtHadith(on);
    try {
      localStorage.setItem("ramadan-waqt-hadith", on ? "on" : "off");
    } catch {
      // preference just won't persist across restarts
    }
  }

  // Special-fast reminders (Mon/Thu + Ayyam al-Beed) — native shell only,
  // scheduled with the OS via syncNativeSchedule. Device-local
  // preference, same pattern as the toggles above; defaults to on.
  const [fastRemind, setFastRemind] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ramadan-fasting-remind") !== "off";
    } catch {
      return true;
    }
  });

  function toggleFastRemind(on: boolean) {
    setFastRemind(on);
    try {
      localStorage.setItem("ramadan-fasting-remind", on ? "on" : "off");
    } catch {
      // preference just won't persist across restarts
    }
  }

  // Important-day alerts (the two Eids, Arafah, Ashura, the odd Qadr
  // nights, Shabe Barat/Miraj, Miladunnabi) — native shell only,
  // scheduled with the OS via syncNativeSchedule. Device-local
  // preference, same pattern as the toggles above; defaults to on.
  const [impDays, setImpDays] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ramadan-important-days") !== "off";
    } catch {
      return true;
    }
  });

  function toggleImpDays(on: boolean) {
    setImpDays(on);
    try {
      localStorage.setItem("ramadan-important-days", on ? "on" : "off");
    } catch {
      // preference just won't persist across restarts
    }
  }

  // Lock-screen 99-names card — a silent OS notification resting on
  // the lock screen with one Bangla name at a time, replaced by the
  // next name every interval (native shell only, scheduled with the
  // OS via syncNativeSchedule; the sequence anchor lives in
  // native-notify.ts). Device-local preferences, same pattern as the
  // toggles above; defaults to on, every 15 minutes.
  const [lockNames, setLockNames] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ramadan-lock-names") !== "off";
    } catch {
      return true;
    }
  });

  function toggleLockNames(on: boolean) {
    setLockNames(on);
    try {
      localStorage.setItem("ramadan-lock-names", on ? "on" : "off");
    } catch {
      // preference just won't persist across restarts
    }
  }

  const [lockNamesInterval, setLockNamesInterval] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("ramadan-lock-names-interval"));
      return [15, 30, 60].includes(v) ? v : 15;
    } catch {
      return 15;
    }
  });

  function changeLockNamesInterval(min: number) {
    setLockNamesInterval(min);
    try {
      localStorage.setItem("ramadan-lock-names-interval", String(min));
    } catch {
      // preference just won't persist across restarts
    }
  }

  // Dark mode — device-local preference, same pattern as the toggles
  // above. With no saved choice yet, the phone's own dark/light setting
  // decides (the behaviour the app always had). The choice is applied as
  // a data-theme attribute on <html>, which theme.css keys the whole
  // palette off; index.html sets it before first paint to avoid a flash.
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("ramadan-dark-mode");
      if (saved === "on") return true;
      if (saved === "off") return false;
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
  }, [darkMode]);

  function toggleDarkMode(on: boolean) {
    setDarkMode(on);
    try {
      localStorage.setItem("ramadan-dark-mode", on ? "on" : "off");
    } catch {
      // preference just won't persist across restarts
    }
  }

  // Bumped whenever the settings notification card confirms the OS
  // notification permission is granted, so the native schedule sync
  // below re-runs and (re)builds the OS schedule right away instead of
  // waiting for the next app start or data change.
  const [permTick, setPermTick] = useState(0);
  useEffect(() => {
    const h = () => setPermTick((t) => t + 1);
    window.addEventListener("amolkhata:notif-perm", h);
    return () => window.removeEventListener("amolkhata:notif-perm", h);
  }, []);

  // keep the Dhaka date fresh
  useEffect(() => {
    const t = setInterval(() => setTodayISO(isoOf(dhakaNow())), 30000);
    return () => clearInterval(t);
  }, []);

  const meQ = useQuery({
    queryKey: ["me", token],
    queryFn: () => api.me({ token }),
    enabled: token.length > 0,
    // Right after login/register the response already carried the profile
    // (seeded by handleAuthed) — don't refetch it immediately.
    staleTime: 60_000,
    // Offline: the last known profile opens the app; online it refreshes.
    initialData: () =>
      token ? readCache<ApiResponse<typeof api, "me">>(`me|${token}`) : undefined,
  });
  usePersistCache(token ? `me|${token}` : null, meQ.data);
  const user = meQ.data?.user ?? null;

  // The API also embeds the amal state in the `me` response — seed the
  // mystate query + on-device cache from it so the amal/khatam tabs don't
  // need their own round trip right after app open either.
  const meSeed = meQ.data as
    | (ApiResponse<typeof api, "me"> & { state?: AuthStateSeed; stateYear?: number })
    | undefined;
  useEffect(() => {
    if (meSeed?.state && meSeed.stateYear && token) {
      queryClient.setQueryData(["mystate", token, meSeed.stateYear], meSeed.state);
      writeCache(`mystate|${token}|${meSeed.stateYear}`, meSeed.state);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meQ.data, token]);

  useEffect(() => {
    if (token && meQ.data && meQ.data.user === null) {
      localStorage.removeItem("ramadan-app-token");
      setToken("");
    }
  }, [token, meQ.data]);

  // font size (বড় অক্ষর) — scales the whole UI through the root font size
  useEffect(() => {
    const size = !user ? 16 : user.fontSize === "large" ? 18.5 : user.fontSize === "xlarge" ? 21 : 16;
    document.documentElement.style.fontSize = `${size}px`;
    return () => {
      document.documentElement.style.fontSize = "";
    };
  }, [user]);

  const districtEn = user?.districtEn ?? "Dhaka";
  const todayQ = useQuery({
    queryKey: ["day", districtEn, todayISO],
    queryFn: () => api.getDayTimings({ districtEn, dateISO: todayISO, force: false }),
    enabled: !!user,
    initialData: () =>
      readCache<ApiResponse<typeof api, "getDayTimings">>(`day|${districtEn}|${todayISO}`),
  });
  usePersistCache(`day|${districtEn}|${todayISO}`, todayQ.data);
  const tomorrowISO = addDaysISO(todayISO, 1);
  const tomorrowQ = useQuery({
    queryKey: ["day", districtEn, tomorrowISO],
    queryFn: () => api.getDayTimings({ districtEn, dateISO: tomorrowISO, force: false }),
    enabled: !!user,
    initialData: () =>
      readCache<ApiResponse<typeof api, "getDayTimings">>(`day|${districtEn}|${tomorrowISO}`),
  });
  usePersistCache(`day|${districtEn}|${tomorrowISO}`, tomorrowQ.data);
  // Coming weeks' timings — the native notification sync pre-schedules
  // the waqt prayer-hadith and the special-fast reminders (Mon/Thu +
  // Ayyam al-Beed) a few weeks ahead, so it needs more days than the
  // home screen's today/tomorrow. Native shell only (the web build
  // never schedules with the OS); each fetched day is written to the
  // same per-day cache the today/tomorrow queries use, so a later
  // offline open can still seed from it.
  const weekQ = useQuery({
    queryKey: ["week", districtEn, todayISO],
    queryFn: async () => {
      const out: DayInfo[] = [];
      for (let i = 0; i < 28; i++) {
        const iso = addDaysISO(todayISO, i);
        const r = await api.getDayTimings({ districtEn, dateISO: iso, force: false });
        writeCache(`day|${districtEn}|${iso}`, r);
        out.push(r.day);
      }
      return out;
    },
    enabled: !!user && isNativeShell(),
    staleTime: 6 * 3600 * 1000,
    initialData: () => {
      const out: DayInfo[] = [];
      for (let i = 0; i < 28; i++) {
        const c = readCache<ApiResponse<typeof api, "getDayTimings">>(
          `day|${districtEn}|${addDaysISO(todayISO, i)}`,
        );
        if (c?.day) out.push(c.day);
      }
      return out.length > 0 ? out : undefined;
    },
  });
  const today = todayQ.data?.day;
  const hijriYear = useMemo(() => {
    if (!today) return 1448;
    if (today.hijriMonth < 9) return today.hijriYear;
    if (today.hijriMonth === 9) return today.hijriYear;
    return today.hijriYear + 1;
  }, [today]);
  const calQ = useQuery({
    queryKey: ["cal", districtEn, hijriYear],
    queryFn: () => api.getRamadanCalendar({ districtEn, hijriYear, force: false }),
    enabled: !!user && !!today,
    initialData: () =>
      readCache<ApiResponse<typeof api, "getRamadanCalendar">>(`cal|${districtEn}|${hijriYear}`),
  });
  usePersistCache(`cal|${districtEn}|${hijriYear}`, calQ.data);

  const heartbeat = useMutation({
    mutationFn: async () => await api.heartbeat({ token }),
    // সম্পূর্ণ ব্যাকগ্রাউন্ডের — ব্যর্থ হলেও কোনো নোটিস নয়।
    onError: () => {},
  });
  useEffect(() => {
    // A fresh login/register already stamped lastActiveAt on the server —
    // skip the heartbeat round trip in that case.
    if (user && Date.now() - freshAuthAtRef.current > 60_000) heartbeat.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Sehri alarm watcher — at the set time it plays the sound, shows the
  // banner and sends a notification; if the app returns within 90 minutes
  // after the time, it still fires once as a catch-up.
  useEffect(() => {
    if (!user?.alarmEnabled || !today) return;
    const check = () => {
      const target = timeToMs(today.dateISO, today.timings.fajr) - user.alarmMinutes * 60000;
      const key = `alarm|${today.dateISO}|${user.alarmMinutes}`;
      const now = Date.now();
      if (now >= target && now < target + 90 * 60000 && !alreadyFired(key)) {
        markFired(key);
        alarmRungFor.current = key;
        playAlarmSound();
        setAlarmBanner(true);
        void showNotification(
          "সেহরির অ্যালার্ম",
          `সেহরি শেষ হতে ${bn(user.alarmMinutes)} মিনিট বাকি — আজ সেহরি শেষ ${fmtTime(today.timings.fajr)}। তাড়াতাড়ি সেহরি সেরে নিন।`,
          key,
        );
      }
    };
    check();
    const t = setInterval(check, 15000);
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [user, today]);

  // Twice-daily hadith notifications: morning at 08:00 sharp, and in the
  // evening 10 minutes before that day's Iftar in the user's district.
  // Timers are set for today and tomorrow while the app is open or in the
  // background; a slot missed within the last 4 hours is delivered when the
  // app comes back, so the day's hadith is never silently dropped.
  const tomorrow = tomorrowQ.data?.day;
  useEffect(() => {
    if (!user || !today || !hadithNotif) return;
    const timers: number[] = [];
    const days: DayInfo[] = tomorrow ? [today, tomorrow] : [today];
    const fire = (day: DayInfo, slotId: string) => {
      const key = `hadith|${day.dateISO}|${slotId}`;
      if (alreadyFired(key)) return;
      if (notificationPermission() !== "granted") return;
      markFired(key);
      const n = hadithNotification(day);
      void showNotification(n.title, n.body, key);
    };
    const catchUp = () => {
      const now = Date.now();
      for (const day of days) {
        for (const slot of hadithSlotsForDay(day)) {
          if (now >= slot.atMs && now < slot.atMs + 4 * 3600 * 1000) {
            fire(day, slot.id);
          }
        }
      }
    };
    for (const day of days) {
      for (const slot of hadithSlotsForDay(day)) {
        const delay = slot.atMs - Date.now();
        if (delay > 0 && delay < 36 * 3600 * 1000) {
          timers.push(window.setTimeout(() => fire(day, slot.id), delay));
        }
      }
    }
    catchUp();
    const onVis = () => { if (document.visibilityState === "visible") catchUp(); };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      timers.forEach((t) => clearTimeout(t));
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [user, today, tomorrow, hadithNotif]);

  // Notification taps (native shell only): a tap on a waqt prayer-hadith
  // notification records its route — persisted as well as held in state,
  // so a cold start that lands on the login screen still delivers the
  // hadith once the user is in. Registered once, on mount.
  useEffect(() => {
    setNotificationTapHandler((route) => {
      try {
        localStorage.setItem("ramadan-pending-route", JSON.stringify(route));
      } catch {
        // state below still carries it for this session
      }
      setPendingRoute(route);
    });
  }, []);

  // Deliver a kept route as soon as the user is inside the app: switch
  // to the dua tab and open the exact hadith in its full view.
  useEffect(() => {
    if (!user || !pendingRoute) return;
    setPendingRoute(null);
    try {
      localStorage.removeItem("ramadan-pending-route");
    } catch {
      // nothing to clean up
    }
    setTab("dua");
    setWaqtView(pendingRoute);
  }, [user, pendingRoute]);

  // Native shell (Android APK): hand the whole schedule to the phone's OS
  // so the hadith reminders and the Sehri alarm fire at the exact time
  // even when the app is fully closed. The sync rebuilds the OS schedule
  // from today, tomorrow and the full Ramadan calendar on every open and
  // whenever the district, alarm setting or hadith toggle changes. In a
  // browser this does nothing — the timers above are the mechanism there.
  const calendarDays = calQ.data?.days;
  const weekDays = weekQ.data;
  useEffect(() => {
    if (!isNativeShell() || !user || !today) return;
    const days: DayInfo[] = [];
    const seen = new Set<string>();
    for (const d of [today, tomorrow, ...(weekDays ?? []), ...(calendarDays ?? [])]) {
      if (d && !seen.has(d.dateISO)) {
        seen.add(d.dateISO);
        days.push(d);
      }
    }
    void syncNativeSchedule({
      days,
      hadithEnabled: hadithNotif,
      waqtHadithEnabled: waqtHadith,
      fastingEnabled: fastRemind,
      importantEnabled: impDays,
      lockNamesEnabled: lockNames,
      lockNamesIntervalMin: lockNamesInterval,
      alarmEnabled: user.alarmEnabled,
      alarmMinutes: user.alarmMinutes,
      fmtTime,
      bn,
    });
  }, [user, today, tomorrow, weekDays, calendarDays, hadithNotif, waqtHadith, fastRemind, impDays, lockNames, lockNamesInterval, permTick]);

  function handleAuthed(a: AuthResult) {
    freshAuthAtRef.current = Date.now();
    localStorage.setItem("ramadan-app-token", a.token);
    setToken(a.token);
    // The login/register response already carries the profile and the
    // amal state — seed both caches so the home screen opens at once,
    // without the extra me/getMyState round trips that used to follow.
    if (a.user) {
      const meVal = { user: a.user };
      queryClient.setQueryData(["me", a.token], meVal);
      writeCache(`me|${a.token}`, meVal);
    }
    if (a.state && a.stateYear) {
      queryClient.setQueryData(["mystate", a.token, a.stateYear], a.state);
      writeCache(`mystate|${a.token}|${a.stateYear}`, a.state);
    }
  }
  function handleLogout() {
    if (token) void api.logout({ token }).catch(() => undefined);
    // The OS-level schedule belongs to this account — remove it on logout.
    void cancelAllNative();
    localStorage.removeItem("ramadan-app-token");
    setToken("");
    setTab("home");
    setQuranMounted(false);
    queryClient.clear();
  }
  function refreshTimes() {
    if (!user) return;
    void api.getDayTimings({ districtEn, dateISO: todayISO, force: true }).then(() => {
      queryClient.invalidateQueries({ queryKey: ["day", districtEn, todayISO] });
    });
    void api.getRamadanCalendar({ districtEn, hijriYear, force: true }).then(() => {
      queryClient.invalidateQueries({ queryKey: ["cal", districtEn, hijriYear] });
    });
  }

  return (
    <div className="app-shell min-h-screen text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {!token || !user ? (
        token && meQ.isPending ? (
          <p className="px-4 py-16 text-center text-[var(--dim)]">লোড হচ্ছে…</p>
        ) : (
          <AuthScreen onAuthed={handleAuthed} />
        )
      ) : (
        <>
          {alarmBanner && (
            <div role="alert" className="fixed inset-x-3 top-3 z-50 rounded-[var(--radius)] bg-[var(--night)] p-4 text-white shadow-xl">
              <p className="text-lg font-bold">সেহরির সময় হয়ে এসেছে!</p>
              <p className="text-sm text-slate-200">সেহরি শেষ হতে {bn(user.alarmMinutes)} মিনিটের কম বাকি থাকতে পারে — তাড়াতাড়ি সেহরি সেরে নিন।</p>
              <button type="button" onClick={() => setAlarmBanner(false)} className="mt-2 rounded-lg bg-[var(--gold)] px-3 py-2 font-semibold text-[#231a00]" aria-label="অ্যালার্ম বন্ধ করুন">
                ঠিক আছে, বন্ধ করুন
              </button>
            </div>
          )}
          <main className="mx-auto w-full max-w-2xl px-3 pb-28 pt-4 sm:px-4">
            <header className="mb-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setMenuOpen(true)}
                    aria-label="সাইড মেনু খুলুন"
                    className="tab-pill-idle flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-[var(--accent)] transition-transform active:scale-95"
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M4 7h16M4 12h16M4 17h16" />
                    </svg>
                  </button>
                  <p className="font-display-bn flex min-w-0 items-center gap-2 font-semibold">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="var(--gold)" aria-hidden="true" className="shrink-0">
                      <path d="M20.6 14.2A8.8 8.8 0 0 1 9.8 3.4a.6.6 0 0 0-.8-.8 10.5 10.5 0 1 0 12.4 12.4.6.6 0 0 0-.8-.8Z" />
                    </svg>
                    <span className="truncate">আসসালামু আলাইকুম, {user.name}</span>
                  </p>
                </div>
                <span className="shrink-0 rounded-full bg-[var(--gold-soft)] px-2.5 py-1 text-sm font-semibold text-[var(--accent)] ring-1 ring-[var(--gold)]/50">{findDistrict(user.districtEn).bn}</span>
              </div>
              <div className="gold-divider mt-3" aria-hidden="true" />
            </header>
            {todayQ.isError && !today && (
              <Card className="mb-4">
                <p className="font-medium">আজকের সময় আনতে সমস্যা হয়েছে।</p>
                <button type="button" onClick={() => todayQ.refetch()} className={`${ghostBtn} mt-2`} aria-label="আবার চেষ্টা করুন">আবার চেষ্টা করুন</button>
              </Card>
            )}
            {todayQ.isError && today && (
              <p className="mb-4 rounded-lg bg-[var(--sage)] px-3 py-2 text-sm leading-relaxed" role="status">
                এখন ইন্টারনেট নেই — ফোনে সংরক্ষিত সর্বশেষ তথ্যই দেখানো হচ্ছে। ইন্টারনেট এলেই সব নিজে থেকে হালনাগাদ হয়ে যাবে।
              </p>
            )}
            {tab === "home" && (
              <HomeTab
                user={user}
                token={token}
                today={today}
                tomorrow={tomorrowQ.data?.day}
                calendar={calQ.data?.days}
                upcoming={weekDays}
                hijriYear={hijriYear}
                goDua={() => setTab("dua")}
                onRefresh={refreshTimes}
                refreshing={todayQ.isFetching}
                onOpenQibla={() => setQiblaOpen(true)}
              />
            )}
            {tab === "calendar" && <CalendarTab user={user} calendar={calQ.data?.days} todayISO={todayISO} />}
            {tab === "amal" && <AmalTab token={token} hijriYear={hijriYear} calendar={calQ.data?.days} today={today} />}
            {tab === "khatam" && <KhatamTab token={token} hijriYear={hijriYear} today={today} onOpenPara={openParaInQuran} />}
            {quranMounted && (
              <QuranTab
                initialPara={quranPara}
                onConsumeInitialPara={() => setQuranPara(null)}
                visible={tab === "quran"}
                onShowSelf={() => setTab("quran")}
              />
            )}
            {tab === "dua" && <DuaTab today={today} />}
            {tab === "asmaul" && <AsmaulHusnaSection />}
            {tab === "hisab" && <HisabTab />}
            {tab === "settings" && (
              <SettingsTab
                user={user}
                token={token}
                onLogout={handleLogout}
                hadithNotif={hadithNotif}
                onToggleHadithNotif={toggleHadithNotif}
                waqtHadith={waqtHadith}
                onToggleWaqtHadith={toggleWaqtHadith}
                fastRemind={fastRemind}
                onToggleFastRemind={toggleFastRemind}
                impDays={impDays}
                onToggleImpDays={toggleImpDays}
                lockNames={lockNames}
                onToggleLockNames={toggleLockNames}
                lockNamesInterval={lockNamesInterval}
                onChangeLockNamesInterval={changeLockNamesInterval}
                darkMode={darkMode}
                onToggleDarkMode={toggleDarkMode}
              />
            )}
          </main>
          {qiblaOpen && (
            <QiblaCompass district={findDistrict(user.districtEn)} onClose={() => setQiblaOpen(false)} />
          )}
          {waqtView && (() => {
            // The hadith the tapped notification carried — the index in
            // the route is authoritative; if it ever falls outside the
            // set, the deterministic rotation names the same hadith.
            const epochDay = Math.floor(Date.parse(`${waqtView.dateISO}T00:00:00Z`) / 86400000);
            const idx = PRAYER_HADITHS[waqtView.hadithIdx]
              ? waqtView.hadithIdx
              : prayerHadithIndex(epochDay, waqtView.waqtIdx, PRAYER_HADITHS.length);
            const h = PRAYER_HADITHS[idx] ?? PRAYER_HADITHS[0]!;
            const w = WAQTS[waqtView.waqtIdx];
            return (
              <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="নামাজের হাদিস">
                <div className="w-full max-w-lg rounded-[var(--radius)] border border-[var(--gold)]/50 bg-[var(--surface)] p-5 shadow-xl">
                  <p className="font-display-bn text-lg font-semibold text-[var(--accent)]">{w?.label} — নামাজের হাদিস</p>
                  <p className="mt-3 text-lg leading-relaxed">{h.text}</p>
                  <p className="mt-3 text-sm text-[var(--dim)]">— {h.source}</p>
                  <button
                    type="button"
                    onClick={() => setWaqtView(null)}
                    aria-label="হাদিসের দৃশ্য বন্ধ করুন"
                    className="mt-4 w-full rounded-lg bg-[var(--gold)] px-3 py-2.5 font-semibold text-[#231a00]"
                  >
                    বন্ধ করুন
                  </button>
                </div>
              </div>
            );
          })()}
          <SideMenu open={menuOpen} onClose={() => setMenuOpen(false)} tab={tab} setTab={setTab} userName={user.name} />
          <TabBar tab={tab} setTab={setTab} />
        </>
      )}
    </div>
  );
}
