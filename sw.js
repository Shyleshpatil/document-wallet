/* My Document Wallet - offline service worker */
const CACHE = "wallet-v11";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./vendor/pdf.min.js",
  "./vendor/pdf.worker.min.js"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    const old = keys.filter((k) => k !== CACHE && k.indexOf("wallet-") === 0);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    // This was an update (an older cache existed), not a first install. If the app
    // isn't on screen, drop a note in the notification bar so the user knows. When it
    // IS on screen the page reloads into the new version and shows the "What's new" box.
    if (old.length) {
      try {
        const clientsArr = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        const visible = clientsArr.some((c) => c.visibilityState === "visible");
        if (!visible && self.registration.showNotification) {
          await self.registration.showNotification("Document Wallet updated", {
            body: "Open the app to see what's new.",
            tag: "app-update",
            renotify: false,
            icon: "icon-192.png",
            badge: "icon-192.png",
            data: { update: true }
          });
        }
      } catch (e) {}
    }
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;

  const isHTML =
    req.mode === "navigate" ||
    (req.headers.get("accept") || "").includes("text/html");

  if (isHTML) {
    // Network-first for the page itself, so updates arrive when online;
    // fall back to the cached copy with no signal.
    e.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put("./index.html", copy));
        return res;
      }).catch(() => caches.match(req).then((h) => h || caches.match("./index.html")))
    );
    return;
  }

  // Cache-first for everything else, so it opens instantly and works offline.
  e.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match("./index.html"));
    })
  );
});

/* ============ Expiry reminders (best-effort background check) ============ */
const EXPIRY_NOTIFY_DAYS = 90; // ~3 months

function swOpenDB() {
  return new Promise((res, rej) => {
    let r;
    // No version here: open whatever version the app created, so bumping the app's
    // schema never makes this background open throw a VersionError.
    try { r = indexedDB.open("docWalletDB"); } catch (e) { rej(e); return; }
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onupgradeneeded = () => {}; // never create the store here; the app owns the schema
  });
}
function swAllDocs(db) {
  return new Promise((res) => {
    try {
      if (!db.objectStoreNames.contains("documents")) { res([]); return; }
      const r = db.transaction("documents", "readonly").objectStore("documents").getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => res([]);
    } catch (e) { res([]); }
  });
}
function swPhrase(days) {
  if (days < 0) return "has expired";
  if (days === 0) return "expires today";
  if (days === 1) return "expires tomorrow";
  if (days <= 31) return "expires in " + days + " days";
  const m = Math.round(days / 30);
  return "expires in about " + m + " month" + (m === 1 ? "" : "s");
}
async function checkExpiryAndNotify() {
  let db;
  try { db = await swOpenDB(); } catch (e) { return; }
  const docs = await swAllDocs(db);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  for (const d of docs) {
    if (!d || !d.expiry) continue;
    const dt = new Date(d.expiry + "T00:00:00");
    if (isNaN(dt)) continue;
    const days = Math.round((dt - now) / 86400000);
    if (days > EXPIRY_NOTIFY_DAYS) continue;
    const title = d.title || "Document";
    const phrase = swPhrase(days);
    const body = phrase.charAt(0).toUpperCase() + phrase.slice(1) + " — start planning your renewal.";
    try {
      await self.registration.showNotification(title, {
        body: body,
        tag: "exp-" + d.id,
        renotify: false,
        icon: "icon-192.png",
        badge: "icon-192.png",
        data: { id: d.id }
      });
    } catch (e) {}
  }
}

self.addEventListener("periodicsync", (e) => {
  if (e.tag === "expiry-check") { e.waitUntil(checkExpiryAndNotify()); }
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) { if ("focus" in c) return c.focus(); }
    if (self.clients.openWindow) return self.clients.openWindow("./");
  })());
});
