// কিবলা কম্পাস — ফোনের সেন্সর ও অবস্থান দিয়ে কাবার দিক।
//
// হিসাব সম্পূর্ণ ফোনেই হয় (কোনো সার্ভার লাগে না, অফলাইনেই চলে):
// ব্যবহারকারীর অবস্থান (ফোনের লোকেশন পেলে সেটা, না পেলে তাঁর জেলার
// স্থানাঙ্ক) থেকে কাবা শরীফের (২১.৪২২৫° উত্তর, ৩৯.৮২৬২° পূর্ব)
// গ্রেট-সার্কেল bearing বের করা হয়। ফোন ঘোরালে কম্পাস ডায়াল
// deviceorientation সেন্সর অনুযায়ী ঘোরে; সেন্সর না থাকলে/না চললে
// স্থির ডায়ালে ডিগ্রি সংখ্যা ও লিখিত নির্দেশনা দেখানো হয় — ভুল
// দিক দেখানোর ঝুঁকি নেই, যা আছে তাই সৎভাবে বলা হয়।

import { useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import type { District } from "./districts";

const KAABA = { lat: 21.4225, lon: 39.8262 };

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
function bn(n: number | string): string {
  return String(n).replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)] ?? d);
}

const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

/** Initial great-circle bearing (0–360°, clockwise from north) from
 *  (lat, lon) to the Kaaba. */
function qiblaBearing(lat: number, lon: number): number {
  const phi1 = toRad(lat);
  const phi2 = toRad(KAABA.lat);
  const dLambda = toRad(KAABA.lon - lon);
  const y = Math.sin(dLambda);
  const x = Math.cos(phi1) * Math.tan(phi2) - Math.sin(phi1) * Math.cos(dLambda);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Great-circle distance in kilometres from (lat, lon) to the Kaaba. */
function qiblaDistanceKm(lat: number, lon: number): number {
  const phi1 = toRad(lat);
  const phi2 = toRad(KAABA.lat);
  const dPhi = toRad(KAABA.lat - lat);
  const dLambda = toRad(KAABA.lon - lon);
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Shortest signed arc from `from` to `to`, in (−180, 180]. */
function shortestDelta(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

const WINDS_16 = [
  "উত্তর", "উত্তর-উত্তরপূর্ব", "উত্তরপূর্ব", "পূর্ব-উত্তরপূর্ব",
  "পূর্ব", "পূর্ব-দক্ষিণপূর্ব", "দক্ষিণপূর্ব", "দক্ষিণ-দক্ষিণপূর্ব",
  "দক্ষিণ", "দক্ষিণ-দক্ষিণপশ্চিম", "দক্ষিণপশ্চিম", "পশ্চিম-দক্ষিণপশ্চিম",
  "পশ্চিম", "পশ্চিম-উত্তরপশ্চিম", "উত্তরপশ্চিম", "উত্তর-উত্তরপশ্চিম",
];
function windName(bearing: number): string {
  return WINDS_16[Math.round(bearing / 22.5) % 16] ?? "উত্তর";
}

type LocState = "loading" | "device" | "district";
type SensorState = "waiting" | "live" | "unsupported" | "needs-permission";

export default function QiblaCompass({
  district,
  onClose,
}: {
  district: District;
  onClose: () => void;
}) {
  const [coords, setCoords] = useState<{ lat: number; lon: number }>({
    lat: district.lat,
    lon: district.lon,
  });
  const [locState, setLocState] = useState<LocState>("loading");
  const [locFailed, setLocFailed] = useState(false);
  const [sensor, setSensor] = useState<SensorState>("waiting");
  const [displayHeading, setDisplayHeading] = useState(0);
  const headingRef = useRef<number | null>(null);
  const gotAbsoluteRef = useRef(false);
  const mountedAtRef = useRef(Date.now());
  const vibratedRef = useRef(false);
  const extraHandlerRef = useRef<((e: DeviceOrientationEvent) => void) | null>(null);

  const bearing = useMemo(() => qiblaBearing(coords.lat, coords.lon), [coords]);
  const distanceKm = useMemo(() => qiblaDistanceKm(coords.lat, coords.lon), [coords]);

  const heading = sensor === "live" ? displayHeading : null;
  const delta = heading != null ? shortestDelta(heading, bearing) : null;
  const aligned = delta != null && Math.abs(delta) <= 3;

  // --- device location: phone GPS if allowed, district coords otherwise ---
  const locate = async () => {
    setLocState("loading");
    try {
      if (Capacitor.isNativePlatform()) {
        let perm = await Geolocation.checkPermissions();
        if (perm.location !== "granted" && perm.coarseLocation !== "granted") {
          perm = await Geolocation.requestPermissions({ permissions: ["location"] });
        }
        if (perm.location !== "granted" && perm.coarseLocation !== "granted") {
          throw new Error("denied");
        }
        const pos = await Geolocation.getCurrentPosition({
          enableHighAccuracy: true,
          timeout: 12000,
        });
        setCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        setLocState("device");
        setLocFailed(false);
        return;
      }
      if ("geolocation" in navigator) {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 12000,
            maximumAge: 60000,
          }),
        );
        setCoords({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        setLocState("device");
        setLocFailed(false);
        return;
      }
      throw new Error("unsupported");
    } catch {
      setLocState("district");
      setLocFailed(true);
    }
  };

  useEffect(() => {
    void locate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- compass sensor (deviceorientation) ---
  useEffect(() => {
    // Smooth the dial: ease the displayed heading toward the sensor's
    // along the shortest arc, ~60fps, so the needle never jumps or
    // spins the long way around. Runs regardless of the sensor path,
    // so a permission-gated start (below) animates as soon as events flow.
    let raf = 0;
    const tick = () => {
      const target = headingRef.current;
      if (target != null) {
        setDisplayHeading((cur) => {
          const d = shortestDelta(cur, target);
          if (Math.abs(d) < 0.05) return target;
          return (cur + d * 0.22 + 360) % 360;
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const DOE = window.DeviceOrientationEvent as
      | (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> })
      | undefined;
    if (!DOE) {
      setSensor("unsupported");
      return () => cancelAnimationFrame(raf);
    }
    if (typeof DOE.requestPermission === "function") {
      // iOS-style gate: a user tap is required before events flow;
      // enableSensor() registers the listener after the grant.
      setSensor("needs-permission");
      return () => cancelAnimationFrame(raf);
    }
    const onEvent = (absolute: boolean) => (e: DeviceOrientationEvent) => {
      if (absolute) gotAbsoluteRef.current = true;
      if (!absolute && gotAbsoluteRef.current) return;
      const ev = e as DeviceOrientationEvent & { webkitCompassHeading?: number };
      let h: number | null = null;
      if (typeof ev.webkitCompassHeading === "number" && !Number.isNaN(ev.webkitCompassHeading)) {
        h = ev.webkitCompassHeading;
      } else if (e.alpha != null && !Number.isNaN(e.alpha)) {
        h = (360 - e.alpha) % 360;
      }
      if (h == null) return;
      headingRef.current = h;
      setSensor((s) => (s === "live" ? s : "live"));
    };
    const onAbs = onEvent(true);
    const onPlain = onEvent(false);
    window.addEventListener("deviceorientationabsolute", onAbs, true);
    window.addEventListener("deviceorientation", onPlain, true);
    // Watchdog: if no orientation event arrives shortly after opening,
    // this WebView/phone is not feeding the sensor — fall back honestly.
    const watchdog = window.setTimeout(() => {
      if (headingRef.current == null && Date.now() - mountedAtRef.current >= 2900) {
        setSensor((s) => (s === "live" ? s : "unsupported"));
      }
    }, 3000);
    return () => {
      window.removeEventListener("deviceorientationabsolute", onAbs, true);
      window.removeEventListener("deviceorientation", onPlain, true);
      cancelAnimationFrame(raf);
      window.clearTimeout(watchdog);
    };
  }, []);

  // Remove the permission-path listener on unmount.
  useEffect(() => {
    return () => {
      if (extraHandlerRef.current) {
        window.removeEventListener("deviceorientation", extraHandlerRef.current, true);
        extraHandlerRef.current = null;
      }
    };
  }, []);

  const enableSensor = async () => {
    const DOE = window.DeviceOrientationEvent as
      | (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> })
      | undefined;
    try {
      const res = await DOE?.requestPermission?.();
      if (res === "granted") {
        mountedAtRef.current = Date.now();
        setSensor("waiting");
        window.setTimeout(() => {
          if (headingRef.current == null) setSensor((s) => (s === "live" ? s : "unsupported"));
        }, 3000);
        const onEvent = (e: DeviceOrientationEvent) => {
          const ev = e as DeviceOrientationEvent & { webkitCompassHeading?: number };
          let h: number | null = null;
          if (typeof ev.webkitCompassHeading === "number" && !Number.isNaN(ev.webkitCompassHeading)) {
            h = ev.webkitCompassHeading;
          } else if (e.alpha != null && !Number.isNaN(e.alpha)) {
            h = (360 - e.alpha) % 360;
          }
          if (h == null) return;
          headingRef.current = h;
          setSensor("live");
        };
        extraHandlerRef.current = onEvent;
        window.addEventListener("deviceorientation", onEvent, true);
      } else {
        setSensor("unsupported");
      }
    } catch {
      setSensor("unsupported");
    }
  };

  // Gentle buzz the moment the phone lines up with the qibla.
  useEffect(() => {
    if (aligned && !vibratedRef.current) {
      vibratedRef.current = true;
      try {
        navigator.vibrate?.(80);
      } catch {
        // vibration is best-effort
      }
    } else if (!aligned) {
      vibratedRef.current = false;
    }
  }, [aligned]);

  // Lock the page behind while the compass is open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // ----- dial geometry -----
  const C = 170;
  const dialRotation = heading != null ? -heading : 0;
  const ticks = useMemo(() => {
    const out: { deg: number; major: boolean }[] = [];
    for (let d = 0; d < 360; d += 15) out.push({ deg: d, major: d % 90 === 0 });
    return out;
  }, []);
  const numbers = useMemo(() => {
    const out: number[] = [];
    for (let d = 0; d < 360; d += 30) out.push(d);
    return out;
  }, []);
  const pointAt = (deg: number, r: number) => {
    const rad = toRad(deg);
    return { x: C + r * Math.sin(rad), y: C - r * Math.cos(rad) };
  };

  return (
    <div className="qibla-screen fixed inset-0 z-50 overflow-y-auto" role="dialog" aria-modal="true" aria-label="কিবলা কম্পাস">
      <div className="mx-auto max-w-2xl px-4 pb-12">
        <header className="pt-safe">
          <div className="flex items-center justify-between gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[rgba(201,162,39,0.55)] bg-[rgba(6,35,26,0.55)] px-3 py-2 text-sm font-semibold text-[#f3e9c8]"
              aria-label="ফিরে যান"
            >
              ← ফিরুন
            </button>
            <span className="rounded-full bg-[rgba(201,162,39,0.16)] px-3 py-1 text-sm font-semibold text-[var(--gold)] ring-1 ring-[rgba(201,162,39,0.5)]">
              {district.bn}
            </span>
          </div>
          <h1 className="font-display-bn mt-4 text-center text-3xl font-bold text-[#fdf6dd]">
            কিবলা কম্পাস
          </h1>
          <p className="mt-1 text-center text-sm text-[#cfe3d4]">
            পবিত্র কাবা শরীফের দিক — আপনার অবস্থান থেকে হিসাব করা
          </p>
          <div className="gold-divider mx-auto mt-4 w-2/3" aria-hidden="true" />
        </header>

        {/* ----- compass dial ----- */}
        <div className="relative mx-auto mt-6 w-full max-w-[340px]">
          <svg viewBox="0 0 340 340" className={`w-full ${aligned ? "qibla-aligned" : ""}`} role="img" aria-label={`কিবলার দিক ${bn(Math.round(bearing))} ডিগ্রি`}>
            <defs>
              <radialGradient id="qiblaFace" cx="50%" cy="38%" r="75%">
                <stop offset="0%" stopColor="#14532d" />
                <stop offset="55%" stopColor="#0b3d2e" />
                <stop offset="100%" stopColor="#06231a" />
              </radialGradient>
            </defs>
            <circle cx={C} cy={C} r={164} fill="url(#qiblaFace)" stroke="var(--gold)" strokeWidth={2.5} />
            <circle cx={C} cy={C} r={152} fill="none" stroke="rgba(201,162,39,0.35)" strokeWidth={1} />
            <g transform={`rotate(${dialRotation} ${C} ${C})`}>
              {/* qibla highlight wedge */}
              <path
                d={`M ${C} ${C} L ${pointAt(bearing - 8, 150).x} ${pointAt(bearing - 8, 150).y} A 150 150 0 0 1 ${pointAt(bearing + 8, 150).x} ${pointAt(bearing + 8, 150).y} Z`}
                fill="rgba(201,162,39,0.14)"
              />
              {/* ticks */}
              {ticks.map((t) => {
                const p1 = pointAt(t.deg, t.major ? 132 : 140);
                const p2 = pointAt(t.deg, 150);
                return (
                  <line
                    key={t.deg}
                    x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
                    stroke={t.major ? "var(--gold)" : "rgba(238,245,240,0.55)"}
                    strokeWidth={t.major ? 2.5 : 1.2}
                  />
                );
              })}
              {/* degree numbers every 30° */}
              {numbers.map((d) => {
                const p = pointAt(d, 116);
                return (
                  <text
                    key={d}
                    x={p.x} y={p.y}
                    transform={`rotate(${d} ${p.x} ${p.y})`}
                    textAnchor="middle" dominantBaseline="middle"
                    fontSize={13} fill={d === 0 ? "var(--gold)" : "#cfe3d4"}
                    fontWeight={d % 90 === 0 ? 700 : 400}
                  >
                    {bn(d)}
                  </text>
                );
              })}
              {/* cardinal letters */}
              {[
                { deg: 0, label: "উ", gold: true },
                { deg: 90, label: "পূ", gold: false },
                { deg: 180, label: "দ", gold: false },
                { deg: 270, label: "প", gold: false },
              ].map((c) => {
                const p = pointAt(c.deg, 92);
                return (
                  <text
                    key={c.deg}
                    x={p.x} y={p.y}
                    textAnchor="middle" dominantBaseline="middle"
                    fontSize={27} fontWeight={800}
                    fill={c.gold ? "var(--gold)" : "#eef5f0"}
                  >
                    {c.label}
                  </text>
                );
              })}
              {/* qibla hand + Kaaba marker */}
              <g transform={`rotate(${bearing} ${C} ${C})`}>
                <line x1={C} y1={C} x2={C} y2={C - 148} stroke="var(--gold)" strokeWidth={3} strokeLinecap="round" />
                <g transform={`translate(${C} ${C - 66})`}>
                  <rect x={-15} y={-15} width={30} height={30} rx={4} fill="#101010" stroke="var(--gold)" strokeWidth={1.6} />
                  <rect x={-15} y={-10} width={30} height={5.5} fill="var(--gold)" />
                  <rect x={3} y={2} width={5} height={9} rx={1} fill="var(--gold)" opacity={0.9} />
                </g>
                <text x={C} y={C - 30} textAnchor="middle" fontSize={14} fontWeight={700} fill="var(--gold)">
                  কাবা
                </text>
              </g>
            </g>
            {/* fixed centre hub */}
            <circle cx={C} cy={C} r={11} fill="#06231a" stroke="var(--gold)" strokeWidth={2} />
            <circle cx={C} cy={C} r={3.5} fill="var(--gold)" />
          </svg>
          {/* fixed pointer at the top — the direction the phone faces */}
          <div className="qibla-pointer" aria-hidden="true" />
        </div>

        {/* ----- status line ----- */}
        <div className="mt-5 text-center" role="status">
          {sensor === "live" && heading != null ? (
            aligned ? (
              <p className="text-lg font-bold text-[var(--gold)]">
                আলহামদুলিল্লাহ! আপনি এখন কিবলার দিকে মুখ করে আছেন
              </p>
            ) : (
              <p className="text-base text-[#eef5f0]">
                কাবার চিহ্নটি উপরের সোনালি তীরের কাছে আনুন
                {delta != null && Math.abs(delta) > 3 && (
                  <> — আরও <b className="text-[var(--gold)]">{bn(Math.round(Math.abs(delta)))}°</b> {delta > 0 ? "ডানদিকে" : "বাঁদিকে"} ঘোরান</>
                )}
              </p>
            )
          ) : sensor === "needs-permission" ? (
            <p className="text-base text-[#eef5f0]">কম্পাস ঘোরাতে সেন্সরের অনুমতি লাগবে</p>
          ) : sensor === "waiting" ? (
            <p className="text-base text-[#eef5f0]">কম্পাস সেন্সর খোঁজা হচ্ছে…</p>
          ) : (
            <p className="text-base text-[#eef5f0]">
              এই ডিভাইসে লাইভ কম্পাস সেন্সর পাওয়া যাচ্ছে না — নিচের ডিগ্রি ও নির্দেশনা দেখে দিক মিলিয়ে নিন
            </p>
          )}
        </div>

        {sensor === "needs-permission" && (
          <button type="button" onClick={enableSensor} className="btn-gold mx-auto mt-4 block rounded-lg px-5 py-2.5">
            কম্পাস সেন্সর চালু করুন
          </button>
        )}
        {sensor === "live" && (
          <p className="mt-3 text-center text-sm text-[#9db4a8]">
            সঠিক দিক পেতে ফোনটি সমতল করে ধরে ∞ আকৃতিতে ধীরে ধীরে একবার ঘোরান
          </p>
        )}

        {/* ----- numbers card ----- */}
        <section className="card-pro mt-6 p-4">
          <dl className="divide-y divide-[var(--border)]">
            <div className="flex items-center justify-between py-2.5">
              <dt className="font-semibold">কিবলার দিক</dt>
              <dd className="text-xl font-bold text-[var(--accent)]">
                {bn(bearing.toFixed(1))}°
                <span className="ml-2 text-sm font-medium text-[var(--dim)]">({windName(bearing)})</span>
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="font-semibold">ফোন যেদিকে মুখ করে আছে</dt>
              <dd className="font-bold tabular-nums">
                {heading != null ? `${bn(Math.round(heading))}°` : "—"}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="font-semibold">কাবা শরীফের দূরত্ব</dt>
              <dd className="font-bold tabular-nums">প্রায় {bn(Math.round(distanceKm))} কিমি</dd>
            </div>
            <div className="flex items-start justify-between gap-3 py-2.5">
              <dt className="font-semibold">হিসাবের ভিত্তি</dt>
              <dd className="text-right text-sm text-[var(--dim)]">
                {locState === "device"
                  ? "আপনার ফোনের বর্তমান অবস্থান"
                  : locState === "loading"
                    ? "ফোনের অবস্থান খোঁজা হচ্ছে…"
                    : `আপনার জেলা — ${district.bn}`}
              </dd>
            </div>
          </dl>
          {locState !== "device" && (
            <button
              type="button"
              onClick={() => void locate()}
              disabled={locState === "loading"}
              className="mt-3 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-semibold text-[var(--text)] shadow-sm disabled:opacity-50"
            >
              {locState === "loading" ? "অবস্থান খোঁজা হচ্ছে…" : "আমার সঠিক অবস্থান ব্যবহার করুন"}
            </button>
          )}
          {locFailed && locState === "district" && (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              ফোনের লোকেশন পাওয়া যায়নি (অনুমতি বন্ধ থাকলে সেটিংস থেকে লোকেশন অনুমতি দিন) — তাই আপনার জেলার স্থানাঙ্ক দিয়েই হিসাব দেখানো হচ্ছে, যা সাধারণত যথেষ্ট কাছাকাছি।
            </p>
          )}
        </section>

        {/* ----- static fallback guide ----- */}
        {sensor === "unsupported" && (
          <section className="card-pro card-goldwash mt-4 p-4">
            <h2 className="font-display-bn text-lg font-bold">ডিগ্রি দেখে দিক মেলানোর নিয়ম</h2>
            <p className="mt-2 leading-relaxed">
              উপরের ডায়ালে <b>উ</b> মানে উত্তর দিক। উত্তরকে সামনে রেখে ঘড়ির কাঁটার দিকে
              মোট <b>{bn(Math.round(bearing))}°</b> ঘুরলেই কিবলার দিক — অর্থাৎ প্রায়
              <b> {windName(bearing)}</b> দিকে মুখ করুন। সহজ হিসাব: ০° = উত্তর, ৯০° = পূর্ব,
              ১৮০° = দক্ষিণ, ২৭০° = পশ্চিম।
            </p>
          </section>
        )}

        <p className="mt-5 text-center text-sm text-[#9db4a8]">
          হিসাবটি সম্পূর্ণ ফোনেই হয় — ইন্টারনেট ছাড়াই চলে। চুম্বকীয় জিনিস (কভারের চুম্বক, স্পিকার) পাশে থাকলে সেন্সরের দিক কিছুটা সরতে পারে।
        </p>
      </div>
    </div>
  );
}
