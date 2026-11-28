// Important Islamic days: the two Eids, the Day of Arafah, Ashura, the
// odd nights of the last ten days of Ramadan (Laylatul Qadr), Shabe
// Barat, Shabe Miraj and Eid-e-Miladunnabi.
//
// Classification is pure and works off the same DayInfo fields the rest
// of the app already displays (Hijri day + month from the server's
// Islamic Foundation-based calendar), so an alert can never disagree
// with the date shown on the home screen. Every alert is keyed to the
// EVENT day: the two Eids also get a heads-up three days ahead, and
// every occasion gets a reminder on the evening before at 19:30 — the
// same keying the special-fast reminders use, so scheduling stays a
// pure function of the days the app already knows.

import { HIJRI_MONTHS_BN } from "./fasting-days";

export interface ImportantDayLike {
  dateISO: string;
  hijriDay: number;
  hijriMonth: number;
}

export type ImportantKind =
  | "eid-fitr"
  | "eid-adha"
  | "arafah"
  | "ashura"
  | "qadr"
  | "shabe-barat"
  | "shabe-miraj"
  | "milad";

export interface ImportantDay {
  dateISO: string;
  kind: ImportantKind;
  hijriDay: number;
  hijriMonth: number;
  /** Display name, e.g. "ঈদুল ফিতর". */
  name: string;
}

/** The odd nights of the last ten days of Ramadan — Qadr is sought in them. */
const QADR_NIGHTS = [21, 23, 25, 27, 29];

/** Classifies one day, or returns null when it is not an important day. */
export function importantDayForDay(day: ImportantDayLike): ImportantDay | null {
  if (!day) return null;
  const { hijriDay: d, hijriMonth: m } = day;
  const base = { dateISO: day.dateISO, hijriDay: d, hijriMonth: m };
  if (m === 10 && d === 1) return { ...base, kind: "eid-fitr", name: "ঈদুল ফিতর" };
  if (m === 12 && d === 10) return { ...base, kind: "eid-adha", name: "ঈদুল আজহা" };
  if (m === 12 && d === 9) return { ...base, kind: "arafah", name: "আরাফার দিন" };
  if (m === 1 && d === 10) return { ...base, kind: "ashura", name: "আশুরা" };
  if (m === 9 && QADR_NIGHTS.includes(d)) {
    return { ...base, kind: "qadr", name: "লাইলাতুল কদর (সম্ভাব্য রাত)" };
  }
  if (m === 8 && d === 15) return { ...base, kind: "shabe-barat", name: "শবে বরাত" };
  if (m === 7 && d === 27) return { ...base, kind: "shabe-miraj", name: "শবে মেরাজ" };
  if (m === 3 && d === 12) return { ...base, kind: "milad", name: "ঈদে মিলাদুন্নবী (সা.)" };
  return null;
}

/**
 * Sentence-ready Bengali label with the Hijri date, e.g.
 * "ঈদুল ফিতর (১ শাওয়াল)" or "লাইলাতুল কদর (সম্ভাব্য রাত) (২৭ রমজান)".
 */
export function importantDayLabel(
  ev: ImportantDay,
  bn: (n: number | string) => string,
): string {
  return `${ev.name} (${bn(ev.hijriDay)} ${HIJRI_MONTHS_BN[ev.hijriMonth] ?? ""})`;
}

export interface ImportantAlert {
  /** Notification id slot: 0 = three-days-before heads-up (Eids only),
   *  1 = evening-before reminder (every occasion). */
  slot: 0 | 1;
  /** How many days before the event day the alert fires. */
  daysBefore: number;
  /** "HH:MM" Dhaka wall time on the fire day. */
  time: string;
  title: string;
  body: string;
}

/**
 * The alerts for one important day. The Eids get a morning heads-up
 * three days ahead plus the evening-before reminder (Chand Raat for
 * Eid al-Fitr); every other occasion gets just the evening-before
 * reminder at 19:30. Arafah's reminder carries the fasting call, and
 * Ashura's mentions pairing the fast with the 9th or the 11th.
 */
export function importantAlertsFor(
  ev: ImportantDay,
  bn: (n: number | string) => string,
): ImportantAlert[] {
  const dateBn = `${bn(ev.hijriDay)} ${HIJRI_MONTHS_BN[ev.hijriMonth] ?? ""}`;
  const alerts: ImportantAlert[] = [];
  if (ev.kind === "eid-fitr" || ev.kind === "eid-adha") {
    alerts.push({
      slot: 0,
      daysBefore: 3,
      time: "09:00",
      title: `${ev.name} আসছে`,
      body: `আর ${bn(3)} দিন পর ${ev.name} (${dateBn})। প্রস্তুতি নিয়ে রাখুন — আল্লাহ আমাদের ইবাদত কবুল করুন।`,
    });
  }
  let title: string;
  let body: string;
  switch (ev.kind) {
    case "eid-fitr":
      title = "আগামীকাল ঈদুল ফিতর";
      body = `চাঁদরাত মুবারক! আগামীকাল ঈদুল ফিতর (${dateBn})। ফিতরা দেওয়া ও ঈদের নামাজের প্রস্তুতি নিন।`;
      break;
    case "eid-adha":
      title = "আগামীকাল ঈদুল আজহা";
      body = `আগামীকাল ঈদুল আজহা (${dateBn})। কুরবানি ও ঈদের নামাজের প্রস্তুতি নিন।`;
      break;
    case "arafah":
      title = "আগামীকাল আরাফার দিন";
      body = `আগামীকাল আরাফার দিন (${dateBn}) — রোজা রাখুন ও বেশি বেশি দোয়া করুন। এই একটি রোজায় আগের ও পরের বছরের গুনাহ মাফের আশা করা হয়।`;
      break;
    case "ashura":
      title = "আগামীকাল আশুরা";
      body = `আগামীকাল আশুরা (${dateBn})। আশুরার রোজা রাখুন — সঙ্গে ${bn(9)} বা ${bn(11)} তারিখের রোজা মেলানো উত্তম।`;
      break;
    case "qadr":
      if (ev.hijriDay === 27) {
        title = "আজ রাত লাইলাতুল কদরের সম্ভাব্য রাত";
        body = `আজ ${dateBn} — বেশিরভাগ আলেমের মতে এই রাতেই লাইলাতুল কদর হওয়ার সম্ভাবনা বেশি। রাত জেগে ইবাদত, কুরআন তিলাওয়াত ও দোয়া করুন।`;
      } else {
        title = "আজ রাতে লাইলাতুল কদর হতে পারে";
        body = `আজ রাত রমজানের বেজোড় রাত (${dateBn}) — লাইলাতুল কদর তালাশ করুন। বেশি বেশি ইবাদত, কুরআন তিলাওয়াত ও দোয়া করুন।`;
      }
      break;
    case "shabe-barat":
      title = "আজ রাত শবে বরাত";
      body = `আজ রাত শবে বরাত (${dateBn})। নফল ইবাদত, কুরআন তিলাওয়াত ও দোয়া করুন।`;
      break;
    case "shabe-miraj":
      title = "আজ রাত শবে মেরাজ";
      body = `আজ রাত শবে মেরাজ (${dateBn}) — মহানবী (সা.)-এর মেরাজের স্মরণীয় রাত। নফল ইবাদত ও দোয়া করুন।`;
      break;
    case "milad":
      title = "আগামীকাল ঈদে মিলাদুন্নবী (সা.)";
      body = `আগামীকাল ঈদে মিলাদুন্নবী (সা.) (${dateBn})। দরুদ পাঠ করুন ও মহানবী (সা.)-এর সীরাত পড়ুন।`;
      break;
  }
  alerts.push({ slot: 1, daysBefore: 1, time: "19:30", title, body });
  return alerts;
}
