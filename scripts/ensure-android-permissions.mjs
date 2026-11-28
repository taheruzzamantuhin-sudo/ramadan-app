// Android manifest অনুমতি নিশ্চিত করা — Capacitor sync-এর পরের হুক
// (package.json: "capacitor:sync:after")।
//
// কিবলা কম্পাসের জন্য ফোনের লোকেশন দরকার, কিন্তু @capacitor/geolocation
// প্লাগইনের নিজের AndroidManifest খালি — অনুমতি দুটি (ACCESS_COARSE_LOCATION,
// ACCESS_FINE_LOCATION) অ্যাপের manifest-এ থাকতে হয়। android/ ফোল্ডারটি
// CI-তে `cap add android` দিয়ে তৈরি হয়, তাই অনুমতি এখানে sync-এর পর
// বসিয়ে দেওয়া হয় — workflow ফাইল বদলানোর দরকার পড়ে না। SCHEDULE_EXACT_ALARM
// workflow-র নিজের ধাপে বসে; এখানে শুধু লোকেশনের দুটি অনুমতি দেখা হয়।
// অনুমতি আগে থেকেই থাকলে কিছু বদলায় না (idempotent)।

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.env.INIT_CWD || process.cwd();
const manifestPath = path.join(root, "android", "app", "src", "main", "AndroidManifest.xml");

if (!existsSync(manifestPath)) {
  console.log("[perms] AndroidManifest.xml not found — skipping (not an Android sync)");
  process.exit(0);
}

const PERMISSIONS = [
  "android.permission.ACCESS_COARSE_LOCATION",
  "android.permission.ACCESS_FINE_LOCATION",
];

let xml = readFileSync(manifestPath, "utf8");
let changed = false;
for (const perm of PERMISSIONS) {
  if (!xml.includes(perm)) {
    xml = xml.replace(
      "<application",
      `<uses-permission android:name="${perm}" />\n    <application`,
    );
    changed = true;
    console.log(`[perms] added ${perm}`);
  }
}
if (changed) {
  writeFileSync(manifestPath, xml);
  console.log("[perms] AndroidManifest.xml updated");
} else {
  console.log("[perms] location permissions already present — nothing to do");
}
