// Native (Capacitor/Android) notification bridge.
//
// This web app is also wrapped into an Android APK with Capacitor (see
// capacitor.config.ts and ANDROID-BUILD.md). Inside that native shell the
// browser Notification API cannot fire while the app is closed, so the
// hadith reminders and the Sehri alarm are instead handed to the phone's
// OS-level local-notification / exact-alarm system through the
// @capacitor/local-notifications plugin: once scheduled, Android itself
// delivers them at the exact time — app open, backgrounded, fully closed,
// or even after a phone restart (the plugin re-registers them on boot).
//
// In a plain browser nothing here activates: isNativeShell() is false and
// the existing in-page timers in notify.ts remain the only mechanism.
//
// Scheduling model: syncNativeSchedule() rebuilds the whole pending set
// from the days the app already knows (today, tomorrow, the coming four
// weeks and the full Ramadan calendar when loaded) — hadith at 08:00 and
// at Iftar−10 min, a prayer hadith at each of the five waqt starts, Sehri
// alarm at Fajr−alarmMinutes, special-fast reminders (evening before
// + Fajr−45 min) for Monday/Thursday and Ayyam al-Beed days,
// important-day alerts (three days ahead for the two Eids, evening
// before for every occasion), and the lock-screen 99-names card (one
// silent name card per interval slot for the next 24 hours) — then
// reconciles against what the OS already holds: stale entries are
// cancelled, missing ones are added, and entries whose time or text
// changed are replaced. Entries the OS already holds unchanged are
// left completely untouched, so a repeat sync registers nothing new
// with the OS. It runs on every app open and whenever the
// underlying data or settings change, so the OS schedule is always a
// fresh copy of the app's own schedule.
//
// The pending set is deliberately kept small (day-based entries only
// 14 days out, the name-card window 24 hours, scheduling in batches
// of 50): an app holding many hundreds of exact alarms can be killed
// by Android / aggressive OEM power managers while sitting in the
// background, and every alarm firing wakes the plugin's receiver
// over the whole persisted set.

import { Capacitor } from "@capacitor/core";
import {
  LocalNotifications,
  type LocalNotificationSchema,
} from "@capacitor/local-notifications";
import { hadithNotification, hadithSlotsForDay, type DayLike } from "./notify";
import { PRAYER_HADITHS, WAQTS, prayerHadithIndex } from "./prayer-hadiths";
import { specialFastForDay, specialFastLabel } from "./fasting-days";
import { importantDayForDay, importantAlertsFor } from "./important-days";
import {
  isLockNameId,
  planLockNameSlots,
  type LockNameAnchor,
} from "./lock-names";

/** True only inside the Capacitor native shell (the Android APK). */
export function isNativeShell(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

// ---------- stable notification ids ----------
// Android notification ids are 32-bit ints. Ours pack the day's epoch-day
// number and a kind digit: id = epochDay * 10 + kind, so the same slot
// always maps to the same id and re-syncs replace instead of duplicate.
const KIND_HADITH_MORNING = 1;
const KIND_HADITH_EVENING = 2;
const KIND_SEHRI_ALARM = 3;
// Waqt prayer-hadith kinds: Fajr 4, Dhuhr 5, Asr 6, Maghrib 7, Isha 8.
const KIND_WAQT = [4, 5, 6, 7, 8];
// Special-fast reminders, both keyed to the FAST day's dateISO: kind 9 is
// the evening-before reminder (fires 19:30 on the previous day) and
// kind 0 is the Sehri reminder on the fast day itself (Fajr − 45 min).
const KIND_FAST_EVE = 9;
const KIND_FAST_SEHRI = 0;
// Important-day alerts use a two-digit packing so they can never collide
// with the kinds above: id = epochDay * 100 + 10 + slot, keyed to the
// EVENT day's dateISO (slot 0 = the three-days-before heads-up for the
// two Eids, slot 1 = the evening-before reminder).
const SPECIAL_SLOT_BASE = 10;

function specialIdFor(dateISO: string, slot: number): number {
  return epochDayOf(dateISO) * 100 + SPECIAL_SLOT_BASE + slot;
}

/** True when an OS pending-notification id is one of ours: every id we
 *  schedule is epochDay * 10 + kind (kind 0–9) or, for important-day
 *  alerts, epochDay * 100 + 10 + slot — for a plausible epoch day
 *  (≈ 2022–2079). The two ranges are disjoint (a *100 id's day-part
 *  under /10 is ≥ 190000, a *10 id's under /100 is ≤ 4000), so anything
 *  in either shape belongs to this app. Lock-screen name cards use a
 *  third, again disjoint, packing: epochMinute * 10 + 7 (see
 *  lock-names.ts). */
function isOurId(id: number): boolean {
  const day10 = Math.floor(id / 10);
  if (day10 >= 19000 && day10 <= 40000) return true;
  const day100 = Math.floor(id / 100);
  if (day100 >= 19000 && day100 <= 40000) return true;
  return isLockNameId(id);
}

function epochDayOf(dateISO: string): number {
  return Math.floor(Date.parse(`${dateISO}T00:00:00Z`) / 86400000);
}

function idFor(dateISO: string, kind: number): number {
  return epochDayOf(dateISO) * 10 + kind;
}

// Android notification channels (created once; re-creating is a no-op).
// The alarm channel is high-importance so it rings and pops up like an
// alarm even on a locked phone.
const HADITH_CHANNEL = "hadith-reminders";
const ALARM_CHANNEL = "sehri-alarm";
const WAQT_CHANNEL = "waqt-hadith";
const FAST_CHANNEL = "special-fasting";
const SPECIAL_CHANNEL = "important-days";
// Lock-screen 99-names card: public lock-screen visibility at DEFAULT
// importance, but no sound and no vibration, so exactly one name card
// rests visibly on the lock screen and is silently replaced at each
// interval. Two hard-won details:
//  - Importance must NOT be low: OEM skins (realme/ColorOS) hide
//    low-importance ("silent") notifications from the lock screen
//    entirely, which is why the card never appeared there. Default
//    importance shows on the lock screen without a heads-up pop-up
//    (peeking needs high importance) and — because this channel is
//    created without a sound — stays silent.
//  - The id carries a "-v2" suffix because Android freezes a channel's
//    settings at first creation: the original "lock-names" channel
//    already exists on users' phones at low importance and re-creating
//    it with new settings is a no-op. A fresh id is the only way the
//    new importance actually takes effect; the legacy channel is
//    deleted once by the sync (see LOCK_CHANNEL_MIGRATED_KEY below).
const LOCKNAMES_CHANNEL = "lock-names-v2";
const LEGACY_LOCKNAMES_CHANNEL = "lock-names";
const LOCK_CHANNEL_MIGRATED_KEY = "ramadan-lock-channel-v2";

async function ensureChannels(): Promise<void> {
  try {
    await LocalNotifications.createChannel({
      id: HADITH_CHANNEL,
      name: "প্রতিদিনের হাদিস",
      description: "প্রতিদিন সকাল ৮টায় ও ইফতারের ১০ মিনিট আগে আজকের হাদিস",
      importance: 4,
      vibration: true,
      visibility: 1,
    });
    await LocalNotifications.createChannel({
      id: ALARM_CHANNEL,
      name: "সেহরির অ্যালার্ম",
      description: "সেহরি শেষ হওয়ার আগে বাজানো অ্যালার্ম",
      importance: 5,
      vibration: true,
      visibility: 1,
    });
    await LocalNotifications.createChannel({
      id: WAQT_CHANNEL,
      name: "ওয়াক্তে নামাজের হাদিস",
      description: "প্রতিটি নামাজের ওয়াক্ত শুরুতে নামাজের ফজিলতের হাদিস",
      importance: 4,
      vibration: true,
      visibility: 1,
    });
    await LocalNotifications.createChannel({
      id: FAST_CHANNEL,
      name: "বিশেষ রোজার রিমাইন্ডার",
      description: "সোমবার, বৃহস্পতিবার ও আইয়ামে বীজের নফল রোজার আগের সন্ধ্যার ও সেহরির রিমাইন্ডার",
      importance: 4,
      vibration: true,
      visibility: 1,
    });
    await LocalNotifications.createChannel({
      id: SPECIAL_CHANNEL,
      name: "গুরুত্বপূর্ণ দিনের সতর্কতা",
      description: "ঈদ, আরাফা, আশুরা, লাইলাতুল কদর, শবে বরাত, শবে মেরাজ ও ঈদে মিলাদুন্নবীর আগাম সতর্কতা",
      importance: 4,
      vibration: true,
      visibility: 1,
    });
    await LocalNotifications.createChannel({
      id: LOCKNAMES_CHANNEL,
      name: "লক স্ক্রিনে ৯৯ নাম",
      description: "লক স্ক্রিনে আল্লাহর ৯৯ নামের একটি করে বাংলা নাম — শব্দ ছাড়াই নির্দিষ্ট ব্যবধানে বদলায়",
      importance: 3,
      vibration: false,
      visibility: 1,
    });
  } catch {
    // channels are Android-only niceties; scheduling works without them
  }
}

// ---------- permissions ----------

export type NativePermState = "granted" | "denied" | "prompt" | "unsupported";

export async function nativeCheckPermission(): Promise<NativePermState> {
  if (!isNativeShell()) return "unsupported";
  try {
    const s = await LocalNotifications.checkPermissions();
    if (s.display === "granted") return "granted";
    if (s.display === "denied") return "denied";
    return "prompt";
  } catch {
    return "unsupported";
  }
}

export async function nativeRequestPermission(): Promise<NativePermState> {
  if (!isNativeShell()) return "unsupported";
  try {
    const s = await LocalNotifications.requestPermissions();
    if (s.display === "granted") return "granted";
    if (s.display === "denied") return "denied";
    return "prompt";
  } catch {
    return "unsupported";
  }
}

/** Whether Android's exact-alarm permission (needed for on-the-minute
 *  delivery on Android 12+) is granted. "unsupported" outside the shell. */
export async function nativeExactAlarmState(): Promise<
  "granted" | "denied" | "unsupported"
> {
  if (!isNativeShell()) return "unsupported";
  try {
    const s = await LocalNotifications.checkExactNotificationSetting();
    return s.exact_alarm === "granted" ? "granted" : "denied";
  } catch {
    return "unsupported";
  }
}

/** Opens the system settings page where the user can allow exact alarms. */
export async function nativeOpenExactAlarmSettings(): Promise<void> {
  if (!isNativeShell()) return;
  try {
    await LocalNotifications.changeExactNotificationSetting();
  } catch {
    // best effort — the settings card explains the manual path too
  }
}

// ---------- immediate notification (test button / parity with web) ----------

export async function nativeShowNow(
  title: string,
  body: string,
): Promise<boolean> {
  if (!isNativeShell()) return false;
  if ((await nativeCheckPermission()) !== "granted") return false;
  try {
    await ensureChannels();
    await LocalNotifications.schedule({
      notifications: [
        {
          id: 900001,
          title,
          body,
          channelId: HADITH_CHANNEL,
          schedule: { at: new Date(Date.now() + 500), allowWhileIdle: true },
        },
      ],
    });
    return true;
  } catch {
    return false;
  }
}

// ---------- the schedule sync ----------

export interface NativeSyncDay extends DayLike {
  weekdayEn: string;
  hijriMonth: number;
  timings: {
    fajr: string;
    dhuhr: string;
    asr: string;
    maghrib: string;
    isha: string;
  };
}

export interface NativeSyncInput {
  days: NativeSyncDay[];
  hadithEnabled: boolean;
  waqtHadithEnabled: boolean;
  fastingEnabled: boolean;
  importantEnabled: boolean;
  alarmEnabled: boolean;
  alarmMinutes: number;
  /** Lock-screen 99-names card (silent notification, one name at a
   *  time, changing on its own — see lock-names.ts). */
  lockNamesEnabled: boolean;
  /** Minutes between name changes: 15, 30 or 60. */
  lockNamesIntervalMin: number;
  /** "ভোর ৫:১৯" style label for the alarm body, built by the caller. */
  fmtTime: (hhmm: string) => string;
  /** Bengali digits for the alarm body, built by the caller. */
  bn: (n: number | string) => string;
}

interface Wanted {
  id: number;
  title: string;
  body: string;
  atMs: number;
  channelId: string;
  /** Android notification group key (lock-name cards group together
   *  in the shade instead of piling up as separate entries). */
  group?: string;
  /** Tap-routing payload carried with the notification (waqt hadiths):
   *  read back by the localNotificationActionPerformed listener so a
   *  tap opens exactly the hadith the notification carried. */
  extra?: Record<string, unknown>;
}

/** Day-based notifications (daily hadith, waqt hadiths, special-fast
 *  reminders) are pre-scheduled at most this far ahead. The sync
 *  re-runs on every app open, so the window refills long before it
 *  could run out — while the OS pending-alarm count stays far below
 *  the level where Android / OEM power managers start choking on an
 *  app's alarm set. (The Ramadan Sehri alarm and the sparse
 *  important-day alerts are exempt: at most ~30 and ~10 entries.) */
const DAY_HORIZON_MS = 14 * 86400000;

/** Notifications per LocalNotifications.schedule()/cancel() call.
 *  One giant batch of hundreds is a heavy IPC + persistence operation
 *  on a low-end phone; small batches fail independently and never
 *  abort the rest of the sync. */
const SCHEDULE_BATCH = 50;

// ---------- lock-screen 99-names sequence state ----------
// The (slot, index) anchor lives on the device so the 1→99 sequence
// continues where it left off across app opens and phone restarts.
const LOCK_NAMES_SEQ_KEY = "ramadan-lock-names-seq";

function loadLockNameAnchor(): LockNameAnchor | null {
  try {
    const raw = localStorage.getItem(LOCK_NAMES_SEQ_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<LockNameAnchor>;
    if (
      typeof p.idx === "number" &&
      typeof p.slot === "number" &&
      typeof p.intervalMin === "number"
    ) {
      return { idx: p.idx, slot: p.slot, intervalMin: p.intervalMin };
    }
  } catch {
    // unreadable state — the sequence simply restarts
  }
  return null;
}

function saveLockNameAnchor(a: LockNameAnchor): void {
  try {
    localStorage.setItem(LOCK_NAMES_SEQ_KEY, JSON.stringify(a));
  } catch {
    // state just won't persist across restarts
  }
}

/** Dhaka-local wall time ("HH:MM" on dateISO) as epoch ms (Dhaka = UTC+6). */
function localMs(dateISO: string, hhmm: string): number | null {
  const m = (hhmm ?? "").match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const [y = 2027, mo = 1, d = 1] = dateISO.split("-").map(Number);
  return Date.UTC(y, mo - 1, d, Number(m[1]) - 6, Number(m[2]), 0);
}

function buildWanted(input: NativeSyncInput): Wanted[] {
  const out: Wanted[] = [];
  const now = Date.now();
  const horizon = now + DAY_HORIZON_MS;
  const seen = new Set<string>();
  for (const day of input.days) {
    if (!day?.dateISO || seen.has(day.dateISO)) continue;
    seen.add(day.dateISO);
    if (input.hadithEnabled) {
      const n = hadithNotification(day);
      for (const slot of hadithSlotsForDay(day)) {
        const id = idFor(
          day.dateISO,
          slot.id === "morning" ? KIND_HADITH_MORNING : KIND_HADITH_EVENING,
        );
        if (slot.atMs > now && slot.atMs <= horizon) {
          out.push({
            id,
            title: n.title,
            body: n.body,
            atMs: slot.atMs,
            channelId: HADITH_CHANNEL,
          });
        }
      }
    }
    if (input.waqtHadithEnabled) {
      // One prayer hadith at the start of each of the five waqts, from
      // the verified rotating set — a different hadith per waqt per day.
      WAQTS.forEach((w, wi) => {
        const kind = KIND_WAQT[wi];
        if (kind === undefined) return;
        const atMs = localMs(day.dateISO, day.timings[w.key]);
        if (atMs === null || atMs <= now || atMs > horizon) return;
        const hadithIdx = prayerHadithIndex(
          epochDayOf(day.dateISO),
          wi,
          PRAYER_HADITHS.length,
        );
        const h = PRAYER_HADITHS[hadithIdx];
        if (!h) return;
        out.push({
          id: idFor(day.dateISO, kind),
          title: `${w.label} — নামাজের হাদিস`,
          body: `${h.text}\n— ${h.source}`,
          atMs,
          channelId: WAQT_CHANNEL,
          // A tap on this notification opens this exact hadith (see
          // setNotificationTapHandler below). The route is fully
          // determined by (dateISO, waqtIdx); hadithIdx rides along as
          // a cross-check and is recomputed on open if it ever drifts.
          extra: {
            route: "waqt-hadith",
            dateISO: day.dateISO,
            waqtIdx: wi,
            hadithIdx,
          },
        });
      });
    }
    if (input.alarmEnabled && day.isRamadan) {
      const m = day.timings.fajr.match(/(\d{1,2}):(\d{2})/);
      if (m) {
        const [y = 2027, mo = 1, d = 1] = day.dateISO.split("-").map(Number);
        const fajrMs = Date.UTC(y, mo - 1, d, Number(m[1]) - 6, Number(m[2]), 0);
        const atMs = fajrMs - input.alarmMinutes * 60000;
        if (atMs > now) {
          out.push({
            id: idFor(day.dateISO, KIND_SEHRI_ALARM),
            title: "সেহরির অ্যালার্ম",
            body: `সেহরি শেষ হতে ${input.bn(input.alarmMinutes)} মিনিট বাকি — আজ সেহরি শেষ ${input.fmtTime(day.timings.fajr)}। তাড়াতাড়ি সেহরি সেরে নিন।`,
            atMs,
            channelId: ALARM_CHANNEL,
          });
        }
      }
    }
    if (input.fastingEnabled) {
      // Special voluntary fasts (Mon/Thu + Ayyam al-Beed; never in
      // Ramadan — specialFastForDay excludes it): an evening-before
      // reminder at 19:30 and a Sehri reminder at Fajr − 45 min on the
      // fast day, on their own channel and ids so they never clash with
      // the Ramadan Sehri alarm above.
      const f = specialFastForDay(day);
      if (f) {
        const label = specialFastLabel(f, input.bn);
        const eveBase = localMs(day.dateISO, "19:30");
        if (eveBase !== null) {
          const eveMs = eveBase - 86400000;
          if (eveMs > now && eveMs <= horizon) {
            out.push({
              id: idFor(day.dateISO, KIND_FAST_EVE),
              title: "আগামীকাল বিশেষ রোজা",
              body: `আগামীকাল ${label} — নফল রোজা রাখতে পারেন।`,
              atMs: eveMs,
              channelId: FAST_CHANNEL,
            });
          }
        }
        const m = day.timings.fajr.match(/(\d{1,2}):(\d{2})/);
        if (m) {
          const [y = 2027, mo = 1, d = 1] = day.dateISO.split("-").map(Number);
          const fajrMs = Date.UTC(y, mo - 1, d, Number(m[1]) - 6, Number(m[2]), 0);
          const atMs = fajrMs - 45 * 60000;
          if (atMs > now && atMs <= horizon) {
            out.push({
              id: idFor(day.dateISO, KIND_FAST_SEHRI),
              title: "সেহরির রিমাইন্ডার — বিশেষ রোজা",
              body: `আজ ${label} — সেহরি শেষ হতে ${input.bn(45)} মিনিট বাকি, আজ সেহরি শেষ ${input.fmtTime(day.timings.fajr)}। তাড়াতাড়ি সেহরি সেরে নিন।`,
              atMs,
              channelId: FAST_CHANNEL,
            });
          }
        }
      }
    }
    if (input.importantEnabled) {
      // Important Islamic days (the two Eids, Arafah, Ashura, the odd
      // Qadr nights of the last ten days of Ramadan, Shabe Barat, Shabe
      // Miraj, Miladunnabi): a morning heads-up three days before each
      // Eid and an evening-before reminder at 19:30 for every occasion,
      // on their own channel and in the two-digit id space so they never
      // clash with any slot above.
      const ev = importantDayForDay(day);
      if (ev) {
        for (const a of importantAlertsFor(ev, input.bn)) {
          const base = localMs(day.dateISO, a.time);
          if (base === null) continue;
          const atMs = base - a.daysBefore * 86400000;
          if (atMs > now) {
            out.push({
              id: specialIdFor(day.dateISO, a.slot),
              title: a.title,
              body: a.body,
              atMs,
              channelId: SPECIAL_CHANNEL,
            });
          }
        }
      }
    }
  }
  if (input.lockNamesEnabled) {
    // Lock-screen 99-names card: one silent notification per interval
    // slot for the next 24 hours, each carrying just one Bangla name
    // ("❤️ আর-রাহমান"). The slots are time-based (not day-based), so
    // they are planned here after the day loop; the persisted anchor
    // keeps the 1→99→1 sequence continuous across syncs. All cards
    // share one Android group so the shade shows them grouped, not as
    // a long pile.
    const plan = planLockNameSlots(
      now,
      input.lockNamesIntervalMin,
      loadLockNameAnchor(),
    );
    saveLockNameAnchor(plan.anchor);
    for (const s of plan.slots) {
      out.push({
        id: s.id,
        title: `❤️ ${s.nameBn}`,
        body: "আল্লাহর ৯৯ নাম",
        atMs: s.atMs,
        channelId: LOCKNAMES_CHANNEL,
        group: LOCKNAMES_CHANNEL,
      });
    }
  }
  return out;
}

/** True when an OS-pending notification already matches the wanted
 *  entry — same fire time (small tolerance: the plugin may round-trip
 *  the Date) and same title/body where the OS reports them. Matching
 *  entries are left untouched, which is what makes repeat syncs
 *  idempotent. */
function sameEntry(p: LocalNotificationSchema, w: Wanted): boolean {
  const at = p.schedule?.at;
  if (!at) return false;
  const ms =
    at instanceof Date
      ? at.getTime()
      : new Date(at as unknown as string).getTime();
  if (!Number.isFinite(ms) || Math.abs(ms - w.atMs) > 1500) return false;
  if (p.title !== undefined && p.title !== w.title) return false;
  if (p.body !== undefined && p.body !== w.body) return false;
  // An entry resting on a superseded channel (the pre-v2 lock-names
  // channel) or missing its tap-routing payload counts as changed, so
  // the first sync after an update replaces it in place.
  if (p.channelId !== undefined && p.channelId !== w.channelId) return false;
  if (w.extra) {
    const pe = p.extra as Record<string, unknown> | undefined;
    if (
      !pe ||
      pe.route !== w.extra.route ||
      pe.dateISO !== w.extra.dateISO ||
      pe.waqtIdx !== w.extra.waqtIdx ||
      pe.hadithIdx !== w.extra.hadithIdx
    ) {
      return false;
    }
  }
  return true;
}

// Overlapping syncs (data changes, foreground returns and the
// permission-grant signal can all land within the same second) would
// multiply the OS alarm churn for nothing — coalesce them.
let syncInFlight = false;

/**
 * Reconciles the OS-level pending notifications with the app's schedule.
 * Returns how many notifications are now scheduled with the OS, or -1 when
 * not in the native shell / permission missing / a sync is already
 * running / anything failed (the web fallback timers keep working
 * regardless). Nothing in here may throw: every plugin call is guarded,
 * and scheduling/cancelling happens in small batches so one bad batch
 * never aborts the rest.
 */
export async function syncNativeSchedule(
  input: NativeSyncInput,
): Promise<number> {
  if (!isNativeShell()) return -1;
  if (syncInFlight) return -1;
  syncInFlight = true;
  try {
    if ((await nativeCheckPermission()) !== "granted") return -1;
    await ensureChannels();
    const wanted = buildWanted(input);
    const wantedById = new Map(wanted.map((w) => [w.id, w]));

    let pending: LocalNotificationSchema[] = [];
    try {
      pending = (await LocalNotifications.getPending()).notifications ?? [];
    } catch {
      pending = [];
    }
    const pendingById = new Map(pending.map((p) => [p.id, p]));

    // Cancel anything the OS holds that we no longer want (our ids only —
    // the id arithmetic marks them: epochDay*10 + kind 0..9, plus the
    // important-day epochDay*100 + 10 + slot space).
    const toCancel = pending
      .filter((p) => isOurId(p.id) && !wantedById.has(p.id))
      .map((p) => ({ id: p.id }));
    for (let i = 0; i < toCancel.length; i += SCHEDULE_BATCH) {
      try {
        await LocalNotifications.cancel({
          notifications: toCancel.slice(i, i + SCHEDULE_BATCH),
        });
      } catch {
        // one bad batch must not abort the sync
      }
    }

    // Schedule only what is missing or changed. Entries the OS already
    // holds with the same time and text are skipped, so re-running the
    // sync on every app open / foreground return registers nothing new
    // with the OS instead of re-registering hundreds of alarms.
    const toSchedule: LocalNotificationSchema[] = [];
    for (const w of wanted) {
      const p = pendingById.get(w.id);
      if (p && sameEntry(p, w)) continue;
      toSchedule.push({
        id: w.id,
        title: w.title,
        body: w.body,
        channelId: w.channelId,
        ...(w.group ? { group: w.group } : {}),
        ...(w.extra ? { extra: w.extra } : {}),
        schedule: { at: new Date(w.atMs), allowWhileIdle: true },
      });
    }
    for (let i = 0; i < toSchedule.length; i += SCHEDULE_BATCH) {
      try {
        await LocalNotifications.schedule({
          notifications: toSchedule.slice(i, i + SCHEDULE_BATCH),
        });
      } catch {
        // keep going with the remaining batches
      }
    }
    // One-time migration: delete the legacy low-importance lock-names
    // channel. By this point every pending name card has been replaced
    // onto the v2 channel (the channelId check in sameEntry forced the
    // re-schedule), so nothing live still points at the old channel;
    // deleting it also removes it from the phone's channel settings.
    try {
      if (localStorage.getItem(LOCK_CHANNEL_MIGRATED_KEY) !== "yes") {
        await LocalNotifications.deleteChannel({
          id: LEGACY_LOCKNAMES_CHANNEL,
        });
        localStorage.setItem(LOCK_CHANNEL_MIGRATED_KEY, "yes");
      }
    } catch {
      // best effort — the v2 channel works whether or not this runs
    }
    return wanted.length;
  } catch {
    return -1;
  } finally {
    syncInFlight = false;
  }
}

// ---------- notification tap routing ----------

/** Where a tap on a waqt prayer-hadith notification should land: the
 *  exact hadith that notification carried, identified by the day it
 *  was scheduled for and the waqt index (0–4, Fajr…Isha). */
export interface WaqtHadithRoute {
  dateISO: string;
  waqtIdx: number;
  hadithIdx: number;
}

/** Validates a notification's extra payload as a waqt-hadith route.
 *  The hadith index is recomputed from (dateISO, waqtIdx) whenever the
 *  carried one is missing or out of range — the rotation is
 *  deterministic, so the recomputation always names the same hadith
 *  the notification displayed. Returns null for anything else. */
export function parseWaqtHadithRoute(extra: unknown): WaqtHadithRoute | null {
  if (!extra || typeof extra !== "object") return null;
  const e = extra as Record<string, unknown>;
  if (e.route !== "waqt-hadith") return null;
  if (typeof e.dateISO !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.dateISO)) {
    return null;
  }
  const waqtIdx = typeof e.waqtIdx === "number" ? e.waqtIdx : -1;
  if (!Number.isInteger(waqtIdx) || waqtIdx < 0 || waqtIdx >= WAQTS.length) {
    return null;
  }
  let hadithIdx = typeof e.hadithIdx === "number" ? e.hadithIdx : -1;
  if (
    !Number.isInteger(hadithIdx) ||
    hadithIdx < 0 ||
    hadithIdx >= PRAYER_HADITHS.length
  ) {
    hadithIdx = prayerHadithIndex(
      epochDayOf(e.dateISO),
      waqtIdx,
      PRAYER_HADITHS.length,
    );
  }
  return { dateISO: e.dateISO, waqtIdx, hadithIdx };
}

let tapHandler: ((route: WaqtHadithRoute) => void) | null = null;
let tapListenerStarted = false;

/**
 * Registers the (single) notification-tap listener and the handler it
 * delivers waqt-hadith routes to. The Capacitor plugin fires
 * "localNotificationActionPerformed" both for taps while the app is
 * running and for the tap that cold-starts the app from a notification
 * (the launch intent is delivered to listeners once they register), so
 * registering this early in the app's life covers both paths. The
 * handler itself decides what to do when the user is logged out — the
 * route is kept and delivered after login (see App.tsx).
 */
export function setNotificationTapHandler(
  handler: (route: WaqtHadithRoute) => void,
): void {
  tapHandler = handler;
  if (tapListenerStarted || !isNativeShell()) return;
  tapListenerStarted = true;
  void LocalNotifications.addListener(
    "localNotificationActionPerformed",
    (event) => {
      try {
        const route = parseWaqtHadithRoute(event?.notification?.extra);
        if (route && tapHandler) tapHandler(route);
      } catch {
        // a malformed payload must never break the app
      }
    },
  ).catch(() => {
    tapListenerStarted = false;
  });
}

/** Removes every OS-scheduled notification this app owns (logout / off). */
export async function cancelAllNative(): Promise<void> {
  if (!isNativeShell()) return;
  try {
    const pending = await LocalNotifications.getPending();
    const ours = pending.notifications
      .filter((p) => isOurId(p.id))
      .map((p) => ({ id: p.id }));
    if (ours.length > 0) {
      await LocalNotifications.cancel({ notifications: ours });
    }
  } catch {
    // nothing to clean up
  }
}
