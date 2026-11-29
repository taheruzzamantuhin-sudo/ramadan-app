// লক স্ক্রিনে ৯৯ নাম — নোটিফিকেশন কার্ডের পরিকল্পনা (বিশুদ্ধ লজিক)।
//
// লাইভ ওয়ালপেপারের বদলে এখন ফোনের লক স্ক্রিনে একটি নীরব
// নোটিফিকেশন কার্ডে আল্লাহর ৯৯ নামের একটি করে বাংলা নাম (❤️ সহ)
// দেখা যায়। কার্ডটি নির্দিষ্ট ব্যবধানে (ডিফল্ট ১৫ মিনিট) নিজে নিজে
// বদলায়: OS-এ আগামী ২৪ ঘণ্টার স্লটগুলো আগে থেকে শিডিউল করে রাখা
// হয় (native-notify.ts), আর কোন স্লটে কোন নাম যাবে তা এই ফাইলের
// বিশুদ্ধ ফাংশনগুলো ঠিক করে — যাতে লজিকটা আলাদাভাবে পরীক্ষা করা যায়।
//
// ক্রম: ১ → ৯৯ → আবার ১। একটি "anchor" (কোন স্লটে কোন সূচক) ডিভাইসে
// সেভ থাকে, তাই অ্যাপ আবার খুললেও বা ফোন রিস্টার্ট হলেও ক্রম যেখানে
// ছিল সেখান থেকেই এগিয়ে যায়।

import { ASMAUL_HUSNA } from "./asmaul-husna";

/** বেছে নেওয়া যায় এমন ব্যবধানগুলো (মিনিট)। */
export const LOCK_NAME_INTERVALS = [15, 30, 60] as const;
export const DEFAULT_LOCK_NAME_INTERVAL = 15;

/** কত ঘণ্টা সামনে পর্যন্ত OS-এ শিডিউল করে রাখা হবে। ২৪ ঘণ্টা রাখা
 * হয়েছে যাতে OS-এর কাছে জমে থাকা অ্যালার্মের মোট সংখ্যা কম থাকে
 * (অ্যাপ প্রতিবার খুললেই সিঙ্ক হয়ে উইন্ডোটা আবার ভরে যায়)। */
export const LOCK_NAME_WINDOW_HOURS = 24;

// নোটিফিকেশন id প্যাকিং: id = epochMinute * 10 + 7। epochMinute
// (২০২৬ সালে ≈ ২৯.৫ মিলিয়ন) epochDay-ভিত্তিক বাকি সব স্কিমের
// (≈ ২০ হাজার) চেয়ে অনেক বড়, তাই কোনো সংঘর্ষ সম্ভব নয়।
export const LOCK_NAME_ID_KIND = 7;

export function lockNameId(atMs: number): number {
  return Math.floor(atMs / 60000) * 10 + LOCK_NAME_ID_KIND;
}

/** এই id-টি লক-নামের কার্ডের কিনা (isOurId-এর অংশ হিসেবে ব্যবহৃত)। */
export function isLockNameId(id: number): boolean {
  const minute = Math.floor(id / 10);
  return minute >= 27000000 && minute <= 35000000;
}

/**
 * ডিভাইসে সেভ থাকা ক্রম-অবস্থা — একটি সত্য (slot, idx) জোড়া:
 * `slot` নম্বর স্লটে `idx` সূচকের নাম দেখা যায়। যেকোনো স্লট s-এর
 * সূচক = (idx + (s − slot)) mod ৯৯।
 */
export interface LockNameAnchor {
  idx: number;
  slot: number;
  intervalMin: number;
}

export interface LockNameSlot {
  id: number;
  /** ASMAUL_HUSNA-তে সূচক (0–98)। */
  index: number;
  /** বাংলা নাম, যেমন "আর-রাহমান"। */
  nameBn: string;
  /** OS-এ বাজানোর সময় (epoch ms) — স্লটের ঠিক শুরু। */
  atMs: number;
}

function normalizeInterval(intervalMin: number): number {
  return (LOCK_NAME_INTERVALS as readonly number[]).includes(intervalMin)
    ? intervalMin
    : DEFAULT_LOCK_NAME_INTERVAL;
}

/**
 * এখন থেকে পরবর্তী ২৪ ঘণ্টার কার্ড-স্লটগুলোর পরিকল্পনা করে এবং
 * ক্রমের নতুন anchor ফেরত দেয় (কলার সেটি সেভ করে রাখবে)।
 * প্রথম স্লটটি হলো বর্তমান স্লটের পরের সীমানা — অতীতের সময়ে কিছু
 * শিডিউল হয় না, তাই অ্যাপ খুললেই অপ্রত্যাশিত কার্ড পপ হয় না;
 * প্রথম নামটি সর্বোচ্চ এক ব্যবধানের মধ্যেই এসে যায়।
 */
export function planLockNameSlots(
  nowMs: number,
  intervalMin: number,
  anchor: LockNameAnchor | null,
): { slots: LockNameSlot[]; anchor: LockNameAnchor } {
  const interval = normalizeInterval(intervalMin);
  const intervalMs = interval * 60000;
  const count = ASMAUL_HUSNA.length;
  const slotNow = Math.floor(nowMs / intervalMs);

  let a: LockNameAnchor;
  if (!anchor || anchor.intervalMin !== interval) {
    // প্রথমবার অথবা ব্যবধান বদলেছে — পরের স্লট থেকেই গোনা শুরু:
    // প্রথম কার্ডেই প্রথম নামটি (বা আগের ক্রমের বর্তমান নামটি) আসে।
    let idx = 0;
    if (anchor) {
      // পুরনো ব্যবধানে বর্তমান স্লটের নামটি বের করে ধারাবাহিকতা রাখা।
      const oldMs = anchor.intervalMin * 60000;
      const oldSlotNow = Math.floor(nowMs / oldMs);
      idx =
        oldSlotNow >= anchor.slot
          ? (anchor.idx + (oldSlotNow - anchor.slot)) % count
          : anchor.idx;
      if (idx < 0 || idx >= count) idx = 0;
    }
    a = { idx, slot: slotNow + 1, intervalMin: interval };
  } else if (slotNow >= anchor.slot) {
    // সময় এগিয়ে গেছে — anchor-কে বর্তমান স্লটের সত্য জোড়ায় আনো।
    a = {
      idx: (anchor.idx + (slotNow - anchor.slot)) % count,
      slot: slotNow,
      intervalMin: interval,
    };
  } else {
    // anchor এখনো ভবিষ্যতে (একই স্লটে দ্বিতীয় সিঙ্ক) বা ঘড়ি পিছিয়েছে
    // — সত্য জোড়াটি যেমন আছে তেমনই থাকে।
    a = { idx: anchor.idx, slot: anchor.slot, intervalMin: interval };
  }

  const total = (LOCK_NAME_WINDOW_HOURS * 60) / interval;
  const slots: LockNameSlot[] = [];
  for (let s = slotNow + 1; s <= slotNow + total; s++) {
    const index = (a.idx + (s - a.slot)) % count;
    const name = ASMAUL_HUSNA[index];
    if (!name) continue;
    const atMs = s * intervalMs;
    slots.push({ id: lockNameId(atMs), index, nameBn: name.bn, atMs });
  }
  return { slots, anchor: a };
}
