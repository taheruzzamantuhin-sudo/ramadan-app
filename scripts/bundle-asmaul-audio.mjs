// আসমাউল হুসনা অডিও বান্ডল প্রস্তুতি — বিল্ডের ধাপ (package.json: build:client)।
//
// আল্লাহর ৯৯ নামের তিলাওয়াতের অফলাইন অনুলিপি (Opus mono 32 kbps,
// ~০.৮ MB) Cloudflare Pages মিরর (amolkhata-audio.pages.dev/asmaul-husna/)
// থেকে নামিয়ে ওয়েব বান্ডলের পাশে client/dist/asmaul-husna/asmaul-husna.opus
// হিসেবে বসায় — হিরো ছবির (bundle-hero-images.mjs) মতোই একই পদ্ধতি, কারণ
// GitHub রিপোতে বাইনারি ফাইল সরাসরি রাখা যায় না (push শুধু টেক্সট ফাইলের)।
//
// তিলাওয়াতের উৎস: "Asma Ul Husna.ogg" — Wikimedia Commons (শিল্পী
// DBHCorner), লাইসেন্স CC0 1.0 (পাবলিক ডোমেইন)। অনলাইন স্ট্রিমের পরিষ্কার
// MP3 অনুলিপিও একই মিররে আছে (asmaul-husna.mp3) — অ্যাপ নেট থাকলে সেটি
// বাজায়, না থাকলে এই বান্ডল করা ফাইলটি।
//
// ফাইল নামাতে ব্যর্থ হলে বিল্ড থামে না — শুধু সতর্কবার্তা ছাপে। অ্যাপের
// প্লেয়ার এমনভাবে বানানো যে অফলাইন ফাইল না থাকলে অনলাইন উৎসে চলে যায়।

import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE =
  process.env.ASMAUL_AUDIO_BASE_URL ||
  "https://amolkhata-audio.pages.dev/asmaul-husna";
const FILE = "asmaul-husna.opus";
const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 13; Amolkhata) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchAudio(destDir) {
  const dest = path.join(destDir, FILE);
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(`${BASE}/${FILE}`, {
        headers: FETCH_HEADERS,
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      // Ogg কনটেইনারের স্বাক্ষর "OggS" — ভুল/খালি ফাইল ধরা পড়বে।
      const isOgg = buf.length > 500000 && buf.toString("ascii", 0, 4) === "OggS";
      if (!isOgg) throw new Error(`not an Ogg file / too small: ${buf.length} bytes`);
      const tmp = `${dest}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, dest);
      return buf.length;
    } catch (e) {
      lastErr = e;
      await sleep(1000 * attempt);
    }
  }
  throw lastErr;
}

async function main() {
  if (process.env.ASMAUL_AUDIO_SKIP === "1") {
    console.log("[asmaul-audio] skipped (ASMAUL_AUDIO_SKIP=1)");
    return;
  }
  const distCandidates = [
    path.join(ROOT, "client", "dist"),
    path.join(ROOT, "client", "dist-cvm"),
  ];
  const targets = distCandidates.filter((d) => existsSync(d));
  if (targets.length === 0) {
    console.warn("[asmaul-audio] no dist folder found — skipping");
    return;
  }
  for (const dist of targets) {
    mkdirSync(path.join(dist, "asmaul-husna"), { recursive: true });
  }
  try {
    const size = await fetchAudio(path.join(targets[0], "asmaul-husna"));
    for (const extra of targets.slice(1)) {
      await fetchAudio(path.join(extra, "asmaul-husna")).catch(() => 0);
    }
    console.log(`[asmaul-audio] ${FILE} — ${(size / 1024).toFixed(0)} KB bundled`);
  } catch (e) {
    console.warn(`[asmaul-audio] WARNING: ${FILE} failed (${e}) — offline copy missing, player will use the online source`);
  }
}

await main();
