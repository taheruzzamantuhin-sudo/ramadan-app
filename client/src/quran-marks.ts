// কুরআন বুকমার্ক — শেষ-পড়া অবস্থান ও প্রিয় আয়াতের তালিকা।
// দুটোই শুধু এই ডিভাইসে (localStorage) থাকে — সম্পূর্ণ অফলাইন, কোনো
// সার্ভার-সিঙ্ক নেই। cache.ts-এর readCache/writeCache ব্যবহার করা হয়।

import { readCache, writeCache } from "./cache";

// ---------- শেষ-পড়া অবস্থান ----------

export interface LastRead {
  /** কোন মোডে পড়ছিলেন */
  kind: "surah" | "para";
  /** সূরা নম্বর (kind=surah) অথবা পারা নম্বর (kind=para) */
  n: number;
  /** গ্লোবাল আয়াত নম্বর (১–৬২৩৬) — স্ক্রল করে পৌঁছানোর চাবি */
  g: number;
  /** ওই আয়াতটি কোন সূরার */
  surah: number;
  /** সূরার ভেতরে আয়াত নম্বর */
  i: number;
  /** কখন সংরক্ষিত হয়েছিল (epoch ms) */
  at: number;
}

const LAST_READ_KEY = "quran-last-read";

export function readLastRead(): LastRead | null {
  const v = readCache<LastRead>(LAST_READ_KEY);
  if (!v || (v.kind !== "surah" && v.kind !== "para") || !v.g) return null;
  return v;
}

export function saveLastRead(mark: Omit<LastRead, "at">): void {
  writeCache(LAST_READ_KEY, { ...mark, at: Date.now() });
}

// ---------- প্রিয় আয়াত ----------

export interface FavAyah {
  /** গ্লোবাল আয়াত নম্বর (১–৬২৩৬) */
  g: number;
  /** কোন সূরার আয়াত */
  surah: number;
  /** সূরার ভেতরে আয়াত নম্বর */
  i: number;
}

const FAVS_KEY = "quran-favs";

export function readFavs(): FavAyah[] {
  const v = readCache<FavAyah[]>(FAVS_KEY);
  if (!Array.isArray(v)) return [];
  return v
    .filter((f) => f && typeof f.g === "number")
    .sort((a, b) => a.g - b.g);
}

export function isFav(favs: FavAyah[], g: number): boolean {
  return favs.some((f) => f.g === g);
}

/** প্রিয়তে যোগ/তুলে দেয়; হালনাগাদ তালিকা ফেরত দেয়। */
export function toggleFav(favs: FavAyah[], mark: FavAyah): FavAyah[] {
  const next = isFav(favs, mark.g)
    ? favs.filter((f) => f.g !== mark.g)
    : [...favs, mark].sort((a, b) => a.g - b.g);
  writeCache(FAVS_KEY, next);
  return next;
}
