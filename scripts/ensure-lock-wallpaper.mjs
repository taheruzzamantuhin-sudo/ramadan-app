// লক-স্ক্রিন লাইভ ওয়ালপেপার বসানো — Capacitor sync-এর পরের হুক
// (package.json: "capacitor:sync:after", ensure-android-permissions-এর পর)।
//
// android/ ফোল্ডারটি CI-তে `cap add android` দিয়ে তৈরি হয়, তাই
// ওয়ালপেপার সার্ভিসের Java কোড, রিসোর্স, ম্যানিফেস্ট এন্ট্রি আর
// MainActivity-তে প্লাগইন রেজিস্ট্রেশন workflow ফাইল না বদলেই এখানে
// sync-এর পর বসিয়ে দেওয়া হয়। সোর্স থাকে repo-র android-src/lockwall/
// ফোল্ডারে। সব ধাপ idempotent — আগে থেকে বসানো থাকলে কিছু বদলায় না।

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.env.INIT_CWD || process.cwd();
const mainDir = path.join(root, "android", "app", "src", "main");
const manifestPath = path.join(mainDir, "AndroidManifest.xml");
const srcRoot = path.join(root, "android-src", "lockwall");

if (!existsSync(manifestPath) || !existsSync(srcRoot)) {
  console.log("[lockwall] android project or android-src/lockwall missing — skipping");
  process.exit(0);
}

const PKG = path.join("com", "tuhin", "ramadanapp");

// ---- 1. Java sources + resources কপি ----
const COPIES = [
  [path.join("java", PKG, "LockWallpaperService.java"), path.join("java", PKG, "LockWallpaperService.java")],
  [path.join("java", PKG, "LockWallpaperPlugin.java"), path.join("java", PKG, "LockWallpaperPlugin.java")],
  [path.join("java", PKG, "LockNames.java"), path.join("java", PKG, "LockNames.java")],
  [path.join("res", "xml", "lock_wallpaper.xml"), path.join("res", "xml", "lock_wallpaper.xml")],
  [path.join("res", "values", "lock_wallpaper_strings.xml"), path.join("res", "values", "lock_wallpaper_strings.xml")],
];
for (const [from, to] of COPIES) {
  const src = path.join(srcRoot, from);
  const dst = path.join(mainDir, to);
  if (!existsSync(src)) {
    console.log(`[lockwall] source missing, skipped: ${from}`);
    continue;
  }
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(src, dst);
  console.log(`[lockwall] copied ${to}`);
}

// থাম্বনেইল PNG repo-তে base64 টেক্সট হিসেবে থাকে (GitHub push টেক্সট-
// ভিত্তিক) — এখানে decode করে আসল PNG বসানো হয়।
const thumbB64Path = path.join(srcRoot, "res", "drawable", "lock_wallpaper_thumb.png.b64");
if (existsSync(thumbB64Path)) {
  const dst = path.join(mainDir, "res", "drawable", "lock_wallpaper_thumb.png");
  mkdirSync(path.dirname(dst), { recursive: true });
  writeFileSync(dst, Buffer.from(readFileSync(thumbB64Path, "utf8").trim(), "base64"));
  console.log("[lockwall] wrote res/drawable/lock_wallpaper_thumb.png (from base64)");
}

// ---- 2. AndroidManifest: uses-feature + service ----
let xml = readFileSync(manifestPath, "utf8");
let changed = false;
if (!xml.includes("android.software.live_wallpaper")) {
  xml = xml.replace(
    "<application",
    '<uses-feature android:name="android.software.live_wallpaper" android:required="false" />\n    <application',
  );
  changed = true;
  console.log("[lockwall] added uses-feature live_wallpaper");
}
if (!xml.includes("LockWallpaperService")) {
  const service = [
    "",
    '        <service',
    '            android:name=".LockWallpaperService"',
    '            android:exported="true"',
    '            android:label="@string/lock_wallpaper_description"',
    '            android:permission="android.permission.BIND_WALLPAPER">',
    "            <intent-filter>",
    '                <action android:name="android.service.wallpaper.WallpaperService" />',
    "            </intent-filter>",
    "            <meta-data",
    '                android:name="android.service.wallpaper"',
    '                android:resource="@xml/lock_wallpaper" />',
    "        </service>",
    "    ",
  ].join("\n");
  xml = xml.replace("</application>", `${service}</application>`);
  changed = true;
  console.log("[lockwall] added LockWallpaperService to manifest");
}
if (changed) {
  writeFileSync(manifestPath, xml);
  console.log("[lockwall] AndroidManifest.xml updated");
} else {
  console.log("[lockwall] manifest already had the wallpaper entries");
}

// ---- 3. MainActivity: registerPlugin(LockWallpaperPlugin) ----
const activityPath = path.join(mainDir, "java", PKG, "MainActivity.java");
if (existsSync(activityPath)) {
  let java = readFileSync(activityPath, "utf8");
  if (java.includes("LockWallpaperPlugin")) {
    console.log("[lockwall] MainActivity already registers the plugin");
  } else if (java.includes("public class MainActivity extends BridgeActivity {}")) {
    writeFileSync(
      activityPath,
      [
        "package com.tuhin.ramadanapp;",
        "",
        "import android.os.Bundle;",
        "",
        "import com.getcapacitor.BridgeActivity;",
        "",
        "public class MainActivity extends BridgeActivity {",
        "    @Override",
        "    public void onCreate(Bundle savedInstanceState) {",
        "        registerPlugin(LockWallpaperPlugin.class);",
        "        super.onCreate(savedInstanceState);",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    console.log("[lockwall] MainActivity rewritten with plugin registration");
  } else {
    // অচেনা গঠন — class ঘোষণার পরে onCreate ঢোকানোর চেষ্টা
    const patched = java
      .replace("import com.getcapacitor.BridgeActivity;",
        "import android.os.Bundle;\n\nimport com.getcapacitor.BridgeActivity;")
      .replace(/public class MainActivity extends BridgeActivity \{/,
        "public class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(LockWallpaperPlugin.class);\n        super.onCreate(savedInstanceState);\n    }");
    if (patched !== java) {
      writeFileSync(activityPath, patched);
      console.log("[lockwall] MainActivity patched (fallback path)");
    } else {
      console.log("[lockwall] WARNING: could not patch MainActivity — plugin not registered");
    }
  }
} else {
  console.log("[lockwall] MainActivity.java not found — skipping registration");
}
