// Special (voluntary) fast days: the weekly Sunnah fasts on Monday and
// Thursday, and Ayyam al-Beed — the 13th, 14th and 15th of every Hijri
// month.
//
// Classification is pure and works off the same DayInfo fields the rest
// of the app already displays (weekday + Hijri date from the server's
// Islamic Foundation-based calendar), so a reminder can never disagree
// with the date shown on the home screen. Ramadan days are never
// "special" fasts — every day of Ramadan is already an obligatory fast,
// so the weekly/Beed reminders stay silent for the whole month.

export interface FastDayLike {
  dateISO: string;
  weekdayEn: string;
  hijriDay: number;
  hijriMonth: number;
  isRamadan: boolean;
}

export interface SpecialFast {
  dateISO: string;
  /** Monday/Thursday weekly Sunnah fast. */
  weekly: boolean;
  /** Ayyam al-Beed (Hijri 13th, 14th or 15th). */
  beed: boolean;
  /** "সোমবার" / "বৃহস্পতিবার" ("" when not a weekly fast day). */
  weekdayBn: string;
  hijriDay: number;
  hijriMonth: number;
}

const WEEKDAY_BN: Record<string, string> = {
  Monday: "সোমবার",
  Thursday: "বৃহস্পতিবার",
};

// Same month names the home screen shows (App.tsx HIJRI_MONTHS_BN) — kept
// here too so this module stays self-contained for the notify bridge.
export const HIJRI_MONTHS_BN: Record<number, string> = {
  1: "মুহাররম", 2: "সফর", 3: "রবিউল আউয়াল", 4: "রবিউস সানি",
  5: "জুমাদাল উলা", 6: "জুমাদাল আখিরা", 7: "রজব", 8: "শাবান",
  9: "রমজান", 10: "শাওয়াল", 11: "জিলকদ", 12: "জিলহজ",
};

/** Classifies one day, or returns null when it is not a special fast day. */
export function specialFastForDay(day: FastDayLike): SpecialFast | null {
  if (!day || day.isRamadan || day.hijriMonth === 9) return null;
  const weekly = day.weekdayEn === "Monday" || day.weekdayEn === "Thursday";
  const beed = day.hijriDay >= 13 && day.hijriDay <= 15;
  if (!weekly && !beed) return null;
  return {
    dateISO: day.dateISO,
    weekly,
    beed,
    weekdayBn: WEEKDAY_BN[day.weekdayEn] ?? "",
    hijriDay: day.hijriDay,
    hijriMonth: day.hijriMonth,
  };
}

/**
 * Sentence-ready Bengali label for a special fast, e.g.
 * "সোমবার", "আইয়ামে বীজের রোজা (১৪ জুমাদাল আখিরা)" or, when a Monday is
 * also a Beed day, "সোমবার ও আইয়ামে বীজের রোজা (১৩ রজব)".
 */
export function specialFastLabel(
  f: SpecialFast,
  bn: (n: number | string) => string,
): string {
  const parts: string[] = [];
  if (f.weekly) parts.push(f.weekdayBn);
  if (f.beed) {
    parts.push(
      `আইয়ামে বীজের রোজা (${bn(f.hijriDay)} ${HIJRI_MONTHS_BN[f.hijriMonth] ?? ""})`,
    );
  }
  return parts.join(" ও ");
}
