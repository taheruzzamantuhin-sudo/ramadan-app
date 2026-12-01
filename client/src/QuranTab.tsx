// আল-কুরআন ট্যাব — পারা ও সূরা অনুযায়ী তিলাওয়াত পাঠ, আয়াতভিত্তিক
// অডিও, বাংলা অর্থ ও উচ্চারণসহ। তিলাওয়াতের অডিও শুধু অনলাইন স্ট্রিম
// (CDN, 64 kbps) — শুনতে ইন্টারনেট লাগে; পড়ার সব টেক্সট সম্পূর্ণ
// অফলাইন। শেষ-পড়া বুকমার্ক ও প্রিয় আয়াত
// ডিভাইসেই থাকে (./quran-marks.ts)। ডেটা ও অডিও লজিক: ./quran.ts

import { useEffect, useMemo, useRef, useState } from "react";
import { KHATAM_PLAN } from "./content";
import {
  SURAHS,
  audioUrl,
  loadPara,
  loadSurah,
  type ParaAyah,
  type SurahMeta,
} from "./quran";
import {
  clearPlayback,
  isFav,
  readFavs,
  readLastRead,
  readPlayback,
  saveLastRead,
  savePlayback,
  toggleFav,
  type FavAyah,
  type LastRead,
  type PlaybackState,
} from "./quran-marks";

// ---------- helpers ----------

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
function bn(n: number | string): string {
  return String(n).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)] ?? d);
}

function surahMeta(n: number): SurahMeta | undefined {
  return SURAHS.find((s) => s.n === n);
}

// ---------- view state ----------

type View =
  | { kind: "list" }
  | { kind: "surah"; n: number }
  | { kind: "para"; para: number }
  | { kind: "favs" };

interface Reading {
  ayahs: ParaAyah[];
  bismillah: string | null;
}

interface NowPlaying {
  index: number;
  ayah: ParaAyah;
}

const AUDIO_ERROR_TEXT = "অডিও চালু হয়নি — আবার চেষ্টা করুন";
const NO_NET_TEXT = "তিলাওয়াত শুনতে ইন্টারনেট সংযোগ লাগবে";

export default function QuranTab({
  initialPara,
  onConsumeInitialPara,
  visible = true,
  onShowSelf,
}: {
  initialPara?: number | null;
  onConsumeInitialPara?: () => void;
  /** false while another app tab is active: the tab content hides but the
   *  audio element and the mini player stay alive, so a recitation in
   *  progress keeps playing across tabs and the reading position is kept. */
  visible?: boolean;
  /** Called when the user taps the mini player while this tab is hidden. */
  onShowSelf?: () => void;
}) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [mode, setMode] = useState<"para" | "surah">("para");
  const [query, setQuery] = useState("");

  // ----- reading page data -----
  const [reading, setReading] = useState<Reading | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // ----- one-ayah focus mode -----
  // When on, the reading page shows a single ayah in place of the list.
  // The shown ayah follows playback (playAt sets focusIdx, so when one
  // ayah's audio ends and the next starts, the card swaps to it), and the
  // user can also step manually with the prev/next buttons.
  const [focus, setFocus] = useState(false);
  const [focusIdx, setFocusIdx] = useState(0);
  // The previously shown focus ayah, kept one render behind so the card
  // can slide in from the direction of travel (next vs previous ayah).
  const prevFocusIdxRef = useRef(0);
  useEffect(() => {
    prevFocusIdxRef.current = focusIdx;
  }, [focusIdx]);

  // ----- audio player -----
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [paused, setPaused] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const nowPlayingRef = useRef<NowPlaying | null>(null);
  const queueRef = useRef<ParaAyah[]>([]);
  const playTokenRef = useRef(0);
  const ayahRefs = useRef(new Map<number, HTMLElement>());

  // ----- তিলাওয়াতের অবস্থান সংরক্ষণ ও পুনরুদ্ধার -----
  // প্লেয়ারের অবস্থা (কোন সূরা/পারা, কোন আয়াত, ক্লিপের কত সেকেন্ড)
  // localStorage-এ থাকে (quran-marks.ts)। ব্যবহারকারী অন্য অ্যাপে গেলে
  // বা সিস্টেম অ্যাপটি বন্ধ করে দিলেও ফিরে এসে প্লেয়ার ঠিক সেই
  // আয়াতের সেই জায়গায় থেমে থাকে — চাপ দিলেই সেখান থেকে চলবে।
  // মাউন্টের সময় একবারই পড়া হয়; পুনরুদ্ধার একবারই ঘটে।
  const savedPlaybackRef = useRef<PlaybackState | null | undefined>(
    undefined,
  );
  if (savedPlaybackRef.current === undefined) {
    savedPlaybackRef.current = readPlayback();
  }
  // পুনরুদ্ধার চলাকালে: কোন আয়াতে (g) কত সেকেন্ডে সিক করতে হবে
  const pendingSeekRef = useRef<{ g: number; t: number } | null>(null);
  // timeupdate থেকে সংরক্ষণ থ্রটল করার জন্য শেষ সংরক্ষণের সময়
  const lastSaveRef = useRef(0);

  // ----- বুকমার্ক: শেষ-পড়া ও প্রিয় আয়াত (ডিভাইসে সংরক্ষিত) -----
  const [lastRead, setLastRead] = useState<LastRead | null>(() =>
    readLastRead(),
  );
  const [favs, setFavs] = useState<FavAyah[]>(() => readFavs());
  // তালিকা/শেষ-পড়া থেকে লাফ দিয়ে এলে এই আয়াতে স্ক্রল + হাইলাইট হবে
  const [jumpG, setJumpG] = useState<number | null>(null);
  const [highlightG, setHighlightG] = useState<number | null>(null);
  // প্রিয় তালিকার পৃষ্ঠায় দেখানোর জন্য লোড করা আয়াত-পাঠ (g → আয়াত)
  const [favTexts, setFavTexts] = useState<Map<number, ParaAyah>>(new Map());

  const viewRef = useRef(view);
  viewRef.current = view;
  nowPlayingRef.current = nowPlaying;
  queueRef.current = reading?.ayahs ?? [];

  // ----- initial para deep-link (খতম প্ল্যান থেকে) -----
  const consumedRef = useRef(false);
  useEffect(() => {
    if (initialPara == null) {
      consumedRef.current = false;
      return;
    }
    if (consumedRef.current) return;
    consumedRef.current = true;
    if (initialPara >= 1 && initialPara <= 30) {
      setView({ kind: "para", para: initialPara });
    }
    onConsumeInitialPara?.();
  }, [initialPara, onConsumeInitialPara]);

  // ----- সংরক্ষিত তিলাওয়াতের অবস্থানে ফেরা (মাউন্টে একবার) -----
  // আগের সেশনে তিলাওয়াত যেখানে থেমেছিল, অ্যাপ আবার খুললে সেই
  // সূরা/পারাটি খুলে দেওয়া হয়; ডেটা লোড হলেই (নিচের ইফেক্টে) প্লেয়ার
  // সেই আয়াতের ঠিক সেই জায়গায় থেমে থাকবে। খতম-প্ল্যানের ডিপ-লিংক
  // এলে সেটাই প্রাধান্য পায় — তখন পুনরুদ্ধার হয় না।
  const restoreNavDoneRef = useRef(false);
  useEffect(() => {
    if (restoreNavDoneRef.current) return;
    restoreNavDoneRef.current = true;
    if (initialPara != null) return;
    const saved = savedPlaybackRef.current;
    if (!saved) return;
    setView(
      saved.kind === "surah"
        ? { kind: "surah", n: saved.n }
        : { kind: "para", para: saved.n },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ----- load reading data -----
  useEffect(() => {
    if (view.kind === "list" || view.kind === "favs") return;
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    setReading(null);
    setFocusIdx(0);
    ayahRefs.current.clear();
    (async () => {
      try {
        if (view.kind === "surah") {
          const data = await loadSurah(view.n);
          if (cancelled) return;
          setReading({
            bismillah: data.bismillah,
            ayahs: data.ayahs.map((a) => ({ ...a, surah: view.n })),
          });
        } else {
          const ayahs = await loadPara(view.para);
          if (cancelled) return;
          setReading({ bismillah: null, ayahs });
        }
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [view, reloadKey]);

  // ----- বুকমার্ক হেল্পার -----

  /** বর্তমান ভিউ অনুযায়ী শেষ-পড়া অবস্থান সংরক্ষণ করে। */
  function markRead(ayah: ParaAyah) {
    const v = viewRef.current;
    if (v.kind !== "surah" && v.kind !== "para") return;
    const mark: Omit<LastRead, "at"> = {
      kind: v.kind,
      n: v.kind === "surah" ? v.n : v.para,
      g: ayah.g,
      surah: ayah.surah,
      i: ayah.i,
    };
    saveLastRead(mark);
    setLastRead({ ...mark, at: Date.now() });
  }

  /** সূরা/পারা খুলে নির্দিষ্ট আয়াতে স্ক্রল করে হাইলাইট করে। */
  function jumpTo(kind: "surah" | "para", n: number, g: number) {
    stopAudio();
    setAudioError(null);
    setJumpG(g);
    setView(kind === "surah" ? { kind: "surah", n } : { kind: "para", para: n });
  }

  function onToggleFav(ayah: { g: number; surah: number; i: number }) {
    setFavs((prev) =>
      toggleFav(prev, { g: ayah.g, surah: ayah.surah, i: ayah.i }),
    );
  }

  // লাফ দিয়ে এলে: ডেটা লোড শেষে ওই আয়াতে স্ক্রল + হাইলাইট + ফোকাস অবস্থান
  useEffect(() => {
    if (!reading || jumpG == null) return;
    const idx = reading.ayahs.findIndex((a) => a.g === jumpG);
    if (idx < 0) return;
    setFocusIdx(idx);
    setHighlightG(jumpG);
    setJumpG(null);
    const t = setTimeout(() => {
      ayahRefs.current
        .get(jumpG)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 120);
    const t2 = setTimeout(() => setHighlightG(null), 4000);
    return () => {
      clearTimeout(t);
      clearTimeout(t2);
    };
  }, [reading, jumpG]);

  // তালিকা-ভিউতে স্ক্রল করার সময় মাঝখান দিয়ে যাওয়া আয়াতটাই শেষ-পড়া
  useEffect(() => {
    if (!reading || focus) return;
    if (view.kind !== "surah" && view.kind !== "para") return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const g = Number((e.target as HTMLElement).dataset.g);
          const ayah = reading.ayahs.find((a) => a.g === g);
          if (ayah) markRead(ayah);
        }
      },
      { rootMargin: "-40% 0px -55% 0px" },
    );
    ayahRefs.current.forEach((el, g) => {
      el.dataset.g = String(g);
      io.observe(el);
    });
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, focus, view]);

  // ফোকাস মোডে দেখানো আয়াত বদলালেই শেষ-পড়া হালনাগাদ
  useEffect(() => {
    if (!reading || !focus) return;
    const ayah = reading.ayahs[focusIdx];
    if (ayah) markRead(ayah);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusIdx, focus, reading]);

  // ----- প্লেব্যাক অবস্থান: সংরক্ষণ -----

  /**
   * বর্তমান প্লেয়ার অবস্থা localStorage-এ লিখে রাখে। শুধু তখনই লেখে
   * যখন চলমান আয়াতটি বর্তমান ভিউয়ের লোড-হওয়া তালিকাতেই আছে (ভিউ
   * বদলে গেলে পুরনো অবস্থা নতুন ভিউয়ের নামে লেখা হয় না)। ক্লিপ
   * স্বাভাবিকভাবে শেষ হয়ে গেলে (ended) সংরক্ষণ হয় না — শেষ আয়াত
   * শেষ হলে handleEnded সংরক্ষিত অবস্থান মুছে দেয়।
   */
  function persistPlayback() {
    const current = nowPlayingRef.current;
    const audio = audioRef.current;
    const v = viewRef.current;
    // readyState 0 মানে src বদলাচ্ছে/সরানো হয়েছে — ওই মুহূর্তের
    // currentTime নির্ভরযোগ্য নয়, সংরক্ষণ করা হয় না।
    if (!current || !audio || audio.ended || audio.readyState === 0) return;
    if (v.kind !== "surah" && v.kind !== "para") return;
    const idx = queueRef.current.findIndex((a) => a.g === current.ayah.g);
    if (idx < 0) return;
    savePlayback({
      kind: v.kind,
      n: v.kind === "surah" ? v.n : v.para,
      g: current.ayah.g,
      index: idx,
      t: Math.max(0, audio.currentTime || 0),
    });
    lastSaveRef.current = Date.now();
  }
  const persistRef = useRef(persistPlayback);
  persistRef.current = persistPlayback;

  /** timeupdate থেকে থ্রটলসহ সংরক্ষণ (প্রতি ২ সেকেন্ডে সর্বোচ্চ একবার)। */
  function handleTimeUpdate() {
    const now = Date.now();
    if (now - lastSaveRef.current < 2000) return;
    persistPlayback();
  }

  // অ্যাপ ব্যাকগ্রাউন্ডে গেলে / পেজ লুকালে / বন্ধ হলে তখনকার অবস্থান
  // সংরক্ষণ — প্রসেস মরে গেলেও ফিরে এসে ঠিক সেখান থেকেই শুরু হবে।
  useEffect(() => {
    const save = () => persistRef.current();
    const onVis = () => {
      if (document.visibilityState === "hidden") save();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
      save();
    };
  }, []);

  // ----- প্লেব্যাক অবস্থান: পুনরুদ্ধার প্রয়োগ -----
  // পুনরুদ্ধারের জন্য খোলা সূরা/পারার ডেটা লোড হলেই প্লেয়ারকে সেই
  // আয়াতে বসানো হয়: nowPlaying ও ফোকাস সেই আয়াতে, অডিওর src ওই
  // আয়াতের ক্লিপ, আর মেটাডেটা এলেই currentTime সংরক্ষিত সেকেন্ডে —
  // সব থেমে থাকা (paused) অবস্থায়; চালানো ব্যবহারকারীর চাপেই হবে।
  useEffect(() => {
    const saved = savedPlaybackRef.current;
    if (!saved || !reading) return;
    const v = view;
    if (v.kind !== saved.kind) return;
    const vn = v.kind === "surah" ? v.n : v.kind === "para" ? v.para : null;
    if (vn !== saved.n) return;
    // একবারই প্রয়োগ হয়; পরে ব্যবহারকারী নিজে যা করবেন তাই থাকবে।
    savedPlaybackRef.current = null;
    let idx = reading.ayahs.findIndex((a) => a.g === saved.g);
    if (
      idx < 0 &&
      saved.index >= 0 &&
      saved.index < reading.ayahs.length &&
      reading.ayahs[saved.index]?.g === saved.g
    ) {
      idx = saved.index;
    }
    if (idx < 0) {
      // সংরক্ষিত আয়াত এই তালিকায় নেই — অবস্থান আর কাজের নয়।
      clearPlayback();
      return;
    }
    const ayah = reading.ayahs[idx];
    if (!ayah) return;
    pendingSeekRef.current = { g: saved.g, t: saved.t };
    setNowPlaying({ index: idx, ayah });
    setFocusIdx(idx);
    setPaused(true);
    const audio = audioRef.current;
    if (audio) {
      audio.src = audioUrl(ayah.g);
      audio.load();
      if (audio.readyState >= 1) applyPendingSeek();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, view]);

  /** মেটাডেটা লোড হলে সংরক্ষিত সেকেন্ডে সিক করে (একবার)। */
  function applyPendingSeek() {
    const pending = pendingSeekRef.current;
    const audio = audioRef.current;
    if (!pending || !audio) return;
    // অন্য কোনো আয়াত চলতে শুরু করে থাকলে সিক করা যাবে না; nowPlaying
    // এখনো রেন্ডারে না এলেও (পুনরুদ্ধার সদ্য সেট হয়েছে) সিক চলবে।
    const np = nowPlayingRef.current;
    if (np && np.ayah.g !== pending.g) return;
    pendingSeekRef.current = null;
    const dur = audio.duration;
    const target =
      Number.isFinite(dur) && dur > 0
        ? Math.min(pending.t, Math.max(0, dur - 0.25))
        : pending.t;
    try {
      audio.currentTime = target;
    } catch {
      // সিক ব্যর্থ হলে আয়াতের শুরু থেকেই থাকবে — অ্যাপ চলবে
    }
    audio.pause();
    setPaused(true);
  }

  // ----- audio control -----

  function stopAudio() {
    playTokenRef.current++;
    pendingSeekRef.current = null;
    // ব্যবহারকারী নিজে বন্ধ করলেন — সংরক্ষিত অবস্থানও মুছে যায়, যাতে
    // পরে অ্যাপ খুললে বন্ধ করা তিলাওয়াত নিজে থেকে ফিরে না আসে।
    clearPlayback();
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    setNowPlaying(null);
    setPaused(false);
  }

  /**
   * একটি আয়াত অনলাইন স্ট্রিম থেকে চালায় (CDN, 64 kbps)। তিলাওয়াত
   * এখন শুধু অনলাইন — অ্যাপে কোনো অডিও বান্ডল থাকে না। নেট না থাকলে
   * বা স্ট্রিম ব্যর্থ হলে পরিষ্কার বার্তা দেখায়; কোনো ফলব্যাক নেই।
   */
  async function startStream(ayah: ParaAyah, token: number) {
    const audio = audioRef.current;
    if (!audio) return;
    audio.src = audioUrl(ayah.g);
    try {
      await audio.play();
    } catch {
      if (token !== playTokenRef.current) return;
      setAudioError(
        typeof navigator !== "undefined" && navigator.onLine === false
          ? NO_NET_TEXT
          : AUDIO_ERROR_TEXT,
      );
    }
  }

  async function playAt(index: number) {
    const ayah = queueRef.current[index];
    if (!ayah) return;
    // নেট না থাকলে স্ট্রিম চেষ্টাই নয় — সরাসরি বার্তা দেখায়।
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setAudioError(NO_NET_TEXT);
      return;
    }
    const token = ++playTokenRef.current;
    pendingSeekRef.current = null;
    setAudioError(null);
    setNowPlaying({ index, ayah });
    setFocusIdx(index);
    setPaused(false);
    markRead(ayah);
    // নতুন আয়াত শুরু মানেই সংরক্ষিত অবস্থান এখন এই আয়াতের শুরু —
    // আগের অবস্থান তখনই বদলে যায় (পরে timeupdate/pause হালনাগাদ করে)।
    const v = viewRef.current;
    if (v.kind === "surah" || v.kind === "para") {
      savePlayback({
        kind: v.kind,
        n: v.kind === "surah" ? v.n : v.para,
        g: ayah.g,
        index,
        t: 0,
      });
      lastSaveRef.current = Date.now();
    }
    await startStream(ayah, token);
  }

  function toggleAyah(index: number, ayah: ParaAyah) {
    if (nowPlaying && nowPlaying.ayah.g === ayah.g) {
      const audio = audioRef.current;
      if (!audio) return;
      if (audio.paused) {
        setAudioError(null);
        void audio.play().catch(() => setAudioError(AUDIO_ERROR_TEXT));
      } else {
        audio.pause();
      }
      return;
    }
    void playAt(index);
  }

  function toggleMini() {
    const audio = audioRef.current;
    if (!audio || !nowPlaying) return;
    if (audio.paused) {
      setAudioError(null);
      void audio.play().catch(() => setAudioError(AUDIO_ERROR_TEXT));
    } else {
      audio.pause();
    }
  }

  // ----- focus mode stepping -----
  function stepFocus(delta: number) {
    const ayahs = queueRef.current;
    if (ayahs.length === 0) return;
    const next = Math.min(ayahs.length - 1, Math.max(0, focusIdx + delta));
    if (next === focusIdx) return;
    // If a recitation session is active, stepping also moves the audio;
    // otherwise it just moves the ayah on screen.
    if (nowPlayingRef.current) void playAt(next);
    else setFocusIdx(next);
  }

  function toggleFocusPlay() {
    if (nowPlaying && nowPlaying.index === focusIdx) toggleMini();
    else void playAt(focusIdx);
  }

  function handleEnded() {
    const current = nowPlayingRef.current;
    if (!current) return;
    const next = current.index + 1;
    if (next < queueRef.current.length) {
      void playAt(next);
    } else {
      playTokenRef.current++;
      // সূরা/পারা স্বাভাবিকভাবে শেষ — সংরক্ষিত অবস্থান মুছে যায়, যাতে
      // শেষ হয়ে যাওয়া তিলাওয়াত আবার ফিরে না আসে।
      clearPlayback();
      setNowPlaying(null);
      setPaused(false);
    }
  }

  function handleAudioError() {
    if (!nowPlayingRef.current) return;
    // তিলাওয়াত শুধু অনলাইন — স্ট্রিম ব্যর্থ হলে পরিষ্কার বার্তা।
    setAudioError(
      typeof navigator !== "undefined" && navigator.onLine === false
        ? NO_NET_TEXT
        : AUDIO_ERROR_TEXT,
    );
  }

  // সব <audio> এলিমেন্টের জন্য একই হ্যান্ডলার সেট (তালিকা / পড়া /
  // প্রিয় — এক সময়ে একটিই মাউন্ট থাকে, একই ref ভাগ করে): pause হলে
  // তখনকার অবস্থান সংরক্ষণ, timeupdate-এ থ্রটলসহ সংরক্ষণ, আর
  // পুনরুদ্ধারের সিক মেটাডেটা লোড হলেই প্রয়োগ।
  const audioHandlers = {
    onEnded: handleEnded,
    onError: handleAudioError,
    onPlay: () => setPaused(false),
    onPause: () => {
      setPaused(true);
      persistPlayback();
    },
    onTimeUpdate: handleTimeUpdate,
    onLoadedMetadata: applyPendingSeek,
  };

  // চলমান আয়াতের কার্ড স্ক্রিনের মাঝখানে আনা
  useEffect(() => {
    if (!nowPlaying) return;
    ayahRefs.current
      .get(nowPlaying.ayah.g)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [nowPlaying]);

  function goBack() {
    stopAudio();
    setAudioError(null);
    setView({ kind: "list" });
  }

  // প্রিয় তালিকা খুললে প্রতিটি প্রিয় আয়াতের পাঠ লোড করে রাখে
  const favsOpen = view.kind === "favs";
  useEffect(() => {
    if (!favsOpen) return;
    let cancelled = false;
    (async () => {
      const map = new Map<number, ParaAyah>();
      const surahs = [...new Set(favs.map((f) => f.surah))];
      for (const s of surahs) {
        try {
          const data = await loadSurah(s);
          for (const a of data.ayahs) {
            if (favs.some((f) => f.g === a.g)) map.set(a.g, { ...a, surah: s });
          }
        } catch {
          // ওই সূরা লোড না হলে শুধু নম্বর দেখা যাবে
        }
      }
      if (!cancelled) setFavTexts(map);
    })();
    return () => {
      cancelled = true;
    };
  }, [favsOpen, favs]);

  // ----- list filtering -----

  const filteredSurahs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SURAHS;
    return SURAHS.filter(
      (s) =>
        s.bn.includes(query.trim()) ||
        s.en.toLowerCase().includes(q) ||
        String(s.n) === q ||
        bn(s.n) === query.trim(),
    );
  }, [query]);

  // ================= render =================

  const surahRow = (meta: SurahMeta) => (
    <div
      key={meta.n}
      className="flex items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-sm transition hover:shadow"
    >
      <button
        type="button"
        onClick={() => setView({ kind: "surah", n: meta.n })}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-base font-bold text-[#0b3d2e] shadow-sm">
          {bn(meta.n)}
        </span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2 text-base font-bold text-[var(--text)]">
            সূরা {meta.bn}
          </span>
          <span className="mt-0.5 block truncate text-sm text-[var(--dim)]">
            {meta.en} • {bn(meta.ayahs)} আয়াত • {meta.type}
          </span>
        </span>
        <span aria-hidden="true" className="ml-auto shrink-0 text-lg text-[var(--gold)]">
          →
        </span>
      </button>
    </div>
  );

  // ----- প্রিয় আয়াতের পৃষ্ঠা -----

  if (view.kind === "favs") {
    return (
      <div aria-hidden={!visible} style={visible ? undefined : { display: "none" }}>
        <audio
          ref={audioRef}
          preload="none"
          {...audioHandlers}
          className="hidden"
        />
        <div className="mb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView({ kind: "list" })}
            className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm font-semibold text-[var(--accent)] shadow-sm transition hover:bg-[var(--sage)]"
          >
            ← তালিকা
          </button>
        </div>

        <div className="hero-band mb-5 rounded-2xl p-5 text-white shadow-md">
          <h2 className="font-display-bn text-2xl font-bold leading-snug">
            ⭐ প্রিয় আয়াত
          </h2>
          <p className="mt-1 text-sm text-white/80">
            {favs.length > 0
              ? `মোট ${bn(favs.length)}টি আয়াত প্রিয় করা আছে — যেকোনোটিতে ছুঁলেই সেখানে নিয়ে যাবে।`
              : "পড়ার সময় আয়াতের পাশের ☆ চাপলেই আয়াত এখানে জমা হবে।"}
          </p>
        </div>

        {favs.length === 0 ? (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center shadow-sm">
            <p className="text-base font-semibold text-[var(--text)]">
              এখনো কোনো প্রিয় আয়াত নেই
            </p>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              সূরা বা পারা পড়তে গিয়ে যে আয়াতটি মনে ধরবে, তার পাশের ☆
              চাপুন — আয়াতটি এখানে থেকে যাবে।
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {favs.map((f) => {
              const meta = surahMeta(f.surah);
              const text = favTexts.get(f.g);
              return (
                <article
                  key={f.g}
                  className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-sm"
                >
                  <div className="mb-3 flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-sm font-bold text-[#0b3d2e] shadow-sm">
                      {bn(f.i)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-bold text-[var(--text)]">
                      সূরা {meta?.bn ?? bn(f.surah)} • আয়াত {bn(f.i)}
                    </span>
                    <button
                      type="button"
                      aria-label="প্রিয় থেকে তুলুন"
                      onClick={() => onToggleFav(f)}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-base text-[#0b3d2e] shadow-sm transition"
                    >
                      ⭐
                    </button>
                  </div>
                  {text && (
                    <>
                      <p
                        dir="rtl"
                        lang="ar"
                        className="font-quran text-right text-[1.5rem] leading-loose text-[var(--text)]"
                      >
                        {text.ar}
                      </p>
                      <p className="mt-2 leading-relaxed text-[var(--text)]">
                        {text.bn}
                      </p>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => jumpTo("surah", f.surah, f.g)}
                    className="mt-4 w-full rounded-full bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:brightness-110"
                  >
                    এই আয়াতে যান →
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // ----- reading page -----

  if (view.kind !== "list") {
    const isSurah = view.kind === "surah";
    const meta = isSurah ? surahMeta(view.n) : undefined;
    const plan = !isSurah
      ? KHATAM_PLAN.find((p) => p.para === view.para)
      : undefined;
    const title = isSurah
      ? `সূরা ${meta?.bn ?? ""}`
      : `পারা ${bn(view.para)}${plan ? `: ${plan.name}` : ""}`;
    const subtitle = isSurah
      ? `${meta?.en ?? ""} • ${bn(meta?.ayahs ?? 0)} আয়াত • ${meta?.type ?? ""}`
      : (plan?.range ?? "");
    const showParaNote = !isSurah && !loading && !loadError;
    const showSurahNote = isSurah && !loading && !loadError;

    let lastSurah = 0;
    return (
      <>
      <div
        aria-hidden={!visible}
        style={visible ? undefined : { display: "none" }}
        className={nowPlaying ? "pb-24" : ""}
      >
        <audio
          ref={audioRef}
          preload="none"
          {...audioHandlers}
          className="hidden"
        />

        {/* header */}
        <div className="mb-4 flex items-center gap-2">
          <button
            type="button"
            onClick={goBack}
            className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm font-semibold text-[var(--accent)] shadow-sm transition hover:bg-[var(--sage)]"
          >
            ← তালিকা
          </button>
          <button
            type="button"
            disabled={loading || !reading || reading.ayahs.length === 0}
            onClick={() => void playAt(0)}
            className="ml-auto flex items-center gap-1.5 rounded-full bg-[var(--gold)] px-4 py-2 text-sm font-bold text-[#0b3d2e] shadow-sm transition hover:brightness-105 disabled:opacity-50"
          >
            ▶ সব শুনুন
          </button>
          <button
            type="button"
            aria-pressed={focus}
            disabled={loading || !reading || reading.ayahs.length === 0}
            onClick={() => setFocus((f) => !f)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold shadow-sm transition disabled:opacity-50 ${
              focus
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] hover:bg-[var(--sage)]"
            }`}
          >
            {focus ? "☰ তালিকা" : "🔍 এক-আয়াত ফোকাস"}
          </button>
        </div>

        <div className="hero-band mb-5 rounded-2xl p-5 text-white shadow-md">
          <h2 className="font-display-bn text-2xl font-bold leading-snug">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-white/80">{subtitle}</p>}
        </div>

        {audioError && (
          <p
            role="alert"
            className="mb-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-medium text-red-800"
          >
            {audioError}
          </p>
        )}

        {loading && (
          <div aria-live="polite">
            <p className="mb-3 text-center text-sm text-[var(--dim)]">লোড হচ্ছে…</p>
            <div className="animate-pulse space-y-3">
              {[0, 1, 2, 3].map((k) => (
                <div key={k} className="h-32 rounded-2xl bg-[var(--sage)]" />
              ))}
            </div>
          </div>
        )}

        {loadError && !loading && (
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center shadow-sm">
            <p className="mb-3 text-[var(--text)]">তথ্য লোড করা যায়নি।</p>
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-bold text-white"
            >
              আবার চেষ্টা করুন
            </button>
          </div>
        )}

        {reading && !loading && !focus && (
          <div className="space-y-3">
            {reading.bismillah && (
              <p
                dir="rtl"
                lang="ar"
                className="font-quran py-2 text-center text-[2rem] leading-loose text-[var(--accent)]"
              >
                {reading.bismillah}
              </p>
            )}
            {reading.ayahs.map((ayah, idx) => {
              const active = nowPlaying?.ayah.g === ayah.g;
              const divider =
                !isSurah && ayah.surah !== lastSurah
                  ? ((lastSurah = ayah.surah), surahMeta(ayah.surah))
                  : null;
              return (
                <div key={ayah.g} className="space-y-3">
                  {divider && (
                    <div className="pattern-band rounded-xl px-4 py-3 text-center shadow-sm">
                      <span className="font-display-bn text-base font-bold text-white">
                        সূরা {divider.bn}
                      </span>
                      <span className="mt-0.5 block text-xs text-white/75">
                        {divider.en} • {bn(divider.ayahs)} আয়াত • {divider.type}
                      </span>
                    </div>
                  )}
                  <article
                    ref={(el) => {
                      if (el) ayahRefs.current.set(ayah.g, el);
                      else ayahRefs.current.delete(ayah.g);
                    }}
                    className={`rounded-2xl border bg-[var(--surface)] p-5 shadow-sm transition ${
                      active || highlightG === ayah.g
                        ? "border-transparent ring-2 ring-[var(--gold)]"
                        : "border-[var(--border)]"
                    }`}
                  >
                    <div className="mb-3 flex items-center gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-sm font-bold text-[#0b3d2e] shadow-sm">
                        {bn(ayah.i)}
                      </span>
                      {!isSurah && (
                        <span className="text-xs font-medium text-[var(--dim)]">
                          সূরা {surahMeta(ayah.surah)?.bn ?? bn(ayah.surah)}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={
                          isFav(favs, ayah.g)
                            ? `আয়াত ${bn(ayah.i)} প্রিয় থেকে তুলুন`
                            : `আয়াত ${bn(ayah.i)} প্রিয় করুন`
                        }
                        aria-pressed={isFav(favs, ayah.g)}
                        onClick={() => onToggleFav(ayah)}
                        className={`ml-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base shadow-sm transition ${
                          isFav(favs, ayah.g)
                            ? "bg-[var(--gold)] text-[#0b3d2e]"
                            : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:bg-[var(--sage)]"
                        }`}
                      >
                        {isFav(favs, ayah.g) ? "⭐" : "☆"}
                      </button>
                      <button
                        type="button"
                        aria-label={
                          active && !paused
                            ? `আয়াত ${bn(ayah.i)} থামান`
                            : `আয়াত ${bn(ayah.i)} শুনুন`
                        }
                        onClick={() => toggleAyah(idx, ayah)}
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base shadow-sm transition ${
                          active
                            ? "bg-[var(--accent)] text-white"
                            : "border border-[var(--border)] bg-[var(--surface)] text-[var(--accent)] hover:bg-[var(--sage)]"
                        }`}
                      >
                        {active && !paused ? "⏸" : "▶"}
                      </button>
                    </div>
                    <p
                      dir="rtl"
                      lang="ar"
                      className="font-quran text-right text-[1.7rem] leading-loose text-[var(--text)]"
                    >
                      {ayah.ar}
                    </p>
                    {ayah.pr && (
                      <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
                        <span className="font-semibold text-[var(--accent)]">উচ্চারণ: </span>
                        {ayah.pr}
                      </p>
                    )}
                    <p className="mt-2 leading-relaxed text-[var(--text)]">{ayah.bn}</p>
                  </article>
                </div>
              );
            })}

            {showParaNote && (
              <p className="px-2 pt-2 text-center text-xs leading-relaxed text-[var(--dim)]">
                তিলাওয়াত অনলাইনে বাজে — শুনতে ইন্টারনেট সংযোগ লাগবে। পড়া সবসময় অফলাইনেই পড়া যাবে।
              </p>
            )}
            {showSurahNote && (
              <p className="px-2 pt-2 text-center text-xs leading-relaxed text-[var(--dim)]">
                তিলাওয়াত অনলাইনে বাজে — শুনতে ইন্টারনেট সংযোগ লাগবে। পড়া সবসময় অফলাইনেই পড়া যাবে।
              </p>
            )}
          </div>
        )}

        {/* ----- one-ayah focus card ----- */}
        {reading && !loading && focus && reading.ayahs.length > 0 && (() => {
          const idx = Math.min(focusIdx, reading.ayahs.length - 1);
          const ayah = reading.ayahs[idx];
          if (!ayah) return null;
          const isCurrent = nowPlaying?.ayah.g === ayah.g;
          const dir = idx < prevFocusIdxRef.current ? "prev" : "next";
          return (
            <div>
              <article
                key={ayah.g}
                className={`ayah-card-${dir} rounded-2xl border-2 border-[var(--gold)] bg-[var(--surface)] p-6 shadow-md`}
              >
                <div className="mb-4 flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-sm font-bold text-[#0b3d2e] shadow-sm">
                    {bn(ayah.i)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-[var(--text)]">
                      সূরা {surahMeta(ayah.surah)?.bn ?? bn(ayah.surah)} • আয়াত {bn(ayah.i)}
                    </span>
                    <span className="block text-xs text-[var(--dim)]">
                      {bn(idx + 1)} / {bn(reading.ayahs.length)}
                    </span>
                  </span>
                  {isCurrent && (
                    <span className="shrink-0 rounded-full bg-[var(--sage)] px-2.5 py-1 text-xs font-bold text-[var(--accent)]">
                      {paused ? "⏸ থেমে আছে" : "▶ চলছে"}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={
                      isFav(favs, ayah.g)
                        ? "প্রিয় থেকে তুলুন"
                        : "এই আয়াত প্রিয় করুন"
                    }
                    aria-pressed={isFav(favs, ayah.g)}
                    onClick={() => onToggleFav(ayah)}
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base shadow-sm transition ${
                      isFav(favs, ayah.g)
                        ? "bg-[var(--gold)] text-[#0b3d2e]"
                        : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:bg-[var(--sage)]"
                    }`}
                  >
                    {isFav(favs, ayah.g) ? "⭐" : "☆"}
                  </button>
                </div>
                <p
                  dir="rtl"
                  lang="ar"
                  className="font-quran text-right text-[2.1rem] leading-loose text-[var(--text)]"
                >
                  {ayah.ar}
                </p>
                {ayah.pr && (
                  <p className="mt-4 leading-relaxed text-[var(--dim)]">
                    <span className="font-semibold text-[var(--accent)]">উচ্চারণ: </span>
                    {ayah.pr}
                  </p>
                )}
                <p className="mt-2 text-lg leading-relaxed text-[var(--text)]">{ayah.bn}</p>

                <div className="mt-6 flex items-center justify-center gap-3">
                  <button
                    type="button"
                    aria-label="আগের আয়াত"
                    disabled={idx <= 0}
                    onClick={() => stepFocus(-1)}
                    className="flex h-12 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-bold text-[var(--accent)] shadow-sm transition hover:bg-[var(--sage)] disabled:opacity-40"
                  >
                    ⏮ আগের
                  </button>
                  <button
                    type="button"
                    aria-label={isCurrent && !paused ? "থামান" : "এই আয়াত শুনুন"}
                    onClick={toggleFocusPlay}
                    className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-xl text-[#0b3d2e] shadow-md transition hover:brightness-105"
                  >
                    {isCurrent && !paused ? "⏸" : "▶"}
                  </button>
                  <button
                    type="button"
                    aria-label="পরের আয়াত"
                    disabled={idx >= reading.ayahs.length - 1}
                    onClick={() => stepFocus(1)}
                    className="flex h-12 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-bold text-[var(--accent)] shadow-sm transition hover:bg-[var(--sage)] disabled:opacity-40"
                  >
                    পরের ⏭
                  </button>
                </div>
                <p className="mt-4 text-center text-xs leading-relaxed text-[var(--dim)]">
                  শুনতে থাকলে এক আয়াত শেষ হলে পরের আয়াতটি নিজে থেকে এখানেই এসে চলতে থাকবে।
                </p>
              </article>
              {showParaNote && (
                <p className="px-2 pt-3 text-center text-xs leading-relaxed text-[var(--dim)]">
                  তিলাওয়াত অনলাইনে বাজে — শুনতে ইন্টারনেট সংযোগ লাগবে। পড়া সবসময় অফলাইনেই পড়া যাবে।
                </p>
              )}
              {showSurahNote && (
                <p className="px-2 pt-3 text-center text-xs leading-relaxed text-[var(--dim)]">
                  তিলাওয়াত অনলাইনে বাজে — শুনতে ইন্টারনেট সংযোগ লাগবে। পড়া সবসময় অফলাইনেই পড়া যাবে।
                </p>
              )}
            </div>
          );
        })()}
      </div>

      {/* mini player — global: rendered outside the tab content above, so
          it stays visible and controllable on every app tab while a
          recitation is playing (hidden in focus mode, whose card carries
          its own controls) */}
      {nowPlaying && !(focus && visible) && (
          <div
            className="fixed inset-x-0 z-40"
            style={{ bottom: "calc(4.9rem + env(safe-area-inset-bottom, 0px))" }}
          >
            <div className="mx-auto w-full max-w-2xl px-3">
              <div className="flex items-center gap-3 rounded-2xl bg-[#0b3d2e] px-4 py-3 text-white shadow-xl ring-1 ring-[var(--gold)]/40">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-sm font-bold text-[#0b3d2e]">
                  {bn(nowPlaying.ayah.i)}
                </span>
                <span
                  className="min-w-0 flex-1 truncate text-sm font-semibold"
                  onClick={() => {
                    if (!visible) onShowSelf?.();
                  }}
                >
                  সূরা {surahMeta(nowPlaying.ayah.surah)?.bn ?? bn(nowPlaying.ayah.surah)}
                  {" • "}আয়াত {bn(nowPlaying.ayah.i)}
                  <span className="block truncate text-xs font-normal text-white/70">
                    🌐 অনলাইন তিলাওয়াত
                  </span>
                  {audioError && (
                    <span className="block truncate text-xs font-normal text-red-200">
                      {audioError}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  aria-label={paused ? "আবার চালান" : "থামান"}
                  onClick={toggleMini}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-base transition hover:bg-white/20"
                >
                  {paused ? "▶" : "⏸"}
                </button>
                <button
                  type="button"
                  aria-label="অডিও বন্ধ করুন"
                  onClick={stopAudio}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-base transition hover:bg-white/20"
                >
                  ✕
                </button>
              </div>
            </div>
          </div>
      )}
      </>
    );
  }

  // ----- list page -----

  return (
    <div aria-hidden={!visible} style={visible ? undefined : { display: "none" }}>
      <audio
        ref={audioRef}
        preload="none"
        {...audioHandlers}
        className="hidden"
      />

      {/* header card */}
      <div className="hero-band mb-5 rounded-2xl p-5 text-white shadow-md">
        <h2 className="font-display-bn text-3xl font-bold leading-snug">আল-কুরআন</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-white/85">
          আরবি পাঠ, বাংলা অর্থ ও উচ্চারণসহ পুরো কুরআন — পারা বা সূরা ধরে পড়ুন ও শুনুন।
        </p>
        <p className="mt-2 rounded-xl bg-black/20 px-3 py-2 text-xs leading-relaxed text-white/80">
          উচ্চারণ সহায়ক মাত্র — মূল আরবি পাঠই প্রামাণ্য।
        </p>
      </div>

      {/* শেষ-পড়া বুকমার্ক ও প্রিয় আয়াত */}
      <div className="mb-5 space-y-3">
        {lastRead && (
          <div className="flex items-center gap-3 rounded-2xl border-2 border-[var(--gold)] bg-[var(--surface)] p-4 shadow-sm">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-lg shadow-sm">
              📖
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-[var(--text)]">
                শেষ পড়া:{" "}
                {lastRead.kind === "surah"
                  ? `সূরা ${surahMeta(lastRead.n)?.bn ?? bn(lastRead.n)}`
                  : `পারা ${bn(lastRead.n)} (সূরা ${surahMeta(lastRead.surah)?.bn ?? bn(lastRead.surah)})`}
                , আয়াত {bn(lastRead.i)}
              </span>
              <span className="mt-0.5 block text-xs text-[var(--dim)]">
                যেখানে থেমেছিলেন, ঠিক সেখান থেকে আবার শুরু করুন।
              </span>
            </span>
            <button
              type="button"
              onClick={() =>
                jumpTo(lastRead.kind, lastRead.n, lastRead.g)
              }
              className="shrink-0 rounded-full bg-[var(--gold)] px-4 py-2.5 text-sm font-bold text-[#0b3d2e] shadow-sm transition hover:brightness-105"
            >
              চালিয়ে যান →
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => setView({ kind: "favs" })}
          className="flex w-full items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left shadow-sm transition hover:shadow"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-lg shadow-sm">
            ⭐
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-base font-bold text-[var(--text)]">
              প্রিয় আয়াত
            </span>
            <span className="mt-0.5 block text-sm text-[var(--dim)]">
              {favs.length > 0
                ? `${bn(favs.length)}টি আয়াত প্রিয় করা আছে`
                : "পড়ার সময় ☆ দিয়ে প্রিয় করে রাখুন"}
            </span>
          </span>
          <span aria-hidden="true" className="shrink-0 text-lg text-[var(--gold)]">
            →
          </span>
        </button>
      </div>

      {/* mode toggle */}
      <div
        role="tablist"
        aria-label="পড়ার ধরন"
        className="mb-5 grid grid-cols-2 gap-1 rounded-full bg-[var(--sage)] p-1"
      >
        {(
          [
            { id: "para", label: "পারা অনুযায়ী" },
            { id: "surah", label: "সূরা অনুযায়ী" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={mode === t.id}
            onClick={() => setMode(t.id)}
            className={`rounded-full px-4 py-2.5 text-sm font-bold transition ${
              mode === t.id
                ? "bg-[var(--gold)] text-[#0b3d2e] shadow"
                : "text-[var(--dim)] hover:text-[var(--text)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {mode === "para" && (
        <div className="space-y-3">
          {KHATAM_PLAN.map((p) => (
            <button
              key={p.para}
              type="button"
              onClick={() => setView({ kind: "para", para: p.para })}
              className="flex w-full items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left shadow-sm transition hover:shadow"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--gold)] text-base font-bold text-[#0b3d2e] shadow-sm">
                {bn(p.para)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-base font-bold text-[var(--text)]">
                  পারা {bn(p.para)}: {p.name}
                </span>
                <span className="mt-0.5 block text-sm leading-relaxed text-[var(--dim)]">
                  {p.range}
                </span>
              </span>
              <span className="shrink-0 text-sm font-semibold text-[var(--accent)]">
                পড়ুন/শুনুন →
              </span>
            </button>
          ))}
        </div>
      )}

      {mode === "surah" && (
        <div>
          <label className="sr-only" htmlFor="quran-surah-search">
            সূরা খুঁজুন
          </label>
          <input
            id="quran-surah-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="সূরার নাম লিখুন (বাংলা বা English)…"
            className="mb-4 w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)] shadow-sm outline-none transition placeholder:text-[var(--dim)] focus:border-[var(--gold)] focus:ring-2 focus:ring-[var(--gold)]/40"
          />

          {filteredSurahs.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center shadow-sm">
              <p className="text-base font-semibold text-[var(--text)]">
                কোনো সূরা পাওয়া যায়নি
              </p>
              <p className="mt-1 text-sm text-[var(--dim)]">
                অন্য নামে খুঁজে দেখুন — যেমন “ফাতিহা” বা “Fatiha”।
              </p>
            </div>
          ) : (
            <div className="space-y-3">{filteredSurahs.map(surahRow)}</div>
          )}

          <p className="px-2 pt-4 text-center text-xs leading-relaxed text-[var(--dim)]">
            তিলাওয়াত অনলাইনে বাজে — শুনতে ইন্টারনেট সংযোগ লাগবে। পড়া সবসময় অফলাইনেই পড়া যাবে।
          </p>
        </div>
      )}
    </div>
  );
}
