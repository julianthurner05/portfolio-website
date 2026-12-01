// Zwischenspeicher für die Videos der Website (media/*.mp4). Safari legt
// Videos nie in seinen Browser-Cache (sein Netzwerk-Cache schließt Medien
// ausdrücklich aus), sie kämen bei jedem Seitenwechsel neu aus dem Netz.
// Hier liegen sie in Stücken zu 1 MiB im Speicher des Browsers (Cache
// Storage) und bleiben dort: Ein Stück wird beim ersten Abruf aus dem Netz
// geholt und aufgehoben, danach kommt es von hier. Videos fragen in
// Teilen an (Range); jede Antwort reicht höchstens bis zum Ende ihres
// Stücks, den Rest fordert der Browser von selbst nach (wie bei den
// Filmen, worker.js). Ändert sich ein Video (anderer ETag), fliegen seine
// alten Stücke raus. Alles andere geht wie gewohnt ins Netz
const SPEICHER = "medien-1";
const STUECK = 1 << 20;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) =>
	e.waitUntil(
		(async () => {
			for (const k of await caches.keys()) if (k !== SPEICHER) await caches.delete(k);
			await self.clients.claim();
		})()
	)
);

// eine Seite, die ohne uns geladen wurde (erster Besuch, Neuladen mit
// Umschalttaste), bittet darum, übernommen zu werden (script.js, Ladebild)
self.addEventListener("message", (e) => {
	if (e.data === "uebernehmen") e.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (e) => {
	const r = e.request;
	if (r.method !== "GET") return;
	const url = new URL(r.url);
	if (url.origin !== location.origin || !/^\/media\/[^/]+\.mp4$/.test(url.pathname)) return;
	// nur einfache Teil-Anfragen ("bytes=a-" oder "bytes=a-b"), sonst Netz
	const m = /^bytes=(\d+)-(\d*)$/.exec((r.headers.get("range") || "").trim());
	if (!m) return;
	const start = Number(m[1]);
	const ende = m[2] === "" ? Infinity : Number(m[2]);
	if (ende < start) return;
	e.respondWith(antwort(e, url.pathname, start, ende));
});

async function antwort(e, pfad, start, ende) {
	try {
		const k = Math.floor(start / STUECK);
		const s = await stueck(pfad, k);
		if (!s) return fetch(e.request);
		if (start >= s.gesamt) {
			return new Response(null, { status: 416, headers: { "content-range": `bytes */${s.gesamt}` } });
		}
		const von = start - k * STUECK;
		const bis = Math.min(s.blob.size - 1, ende - k * STUECK);
		if (von > bis) return fetch(e.request);
		const teil = s.blob.slice(von, bis + 1);
		const kopf = {
			"content-type": s.typ,
			"content-length": String(teil.size),
			"content-range": `bytes ${start}-${k * STUECK + bis}/${s.gesamt}`,
			"accept-ranges": "bytes",
		};
		if (s.etag) kopf.etag = s.etag;
		// kam es aus dem Speicher: einmal nachsehen, ob es das Video noch so gibt
		if (s.alt) e.waitUntil(pruefen(pfad, s.etag));
		return new Response(teil, { status: 206, headers: kopf });
	} catch {
		return fetch(e.request);
	}
}

// ein Stück: aus dem Speicher oder aus dem Netz (dann aufheben); gleiche
// Stücke, die gerade schon unterwegs sind, nur einmal holen
const laufend = new Map();
function stueck(pfad, k) {
	const name = `${pfad}?stueck=${k}`;
	if (!laufend.has(name)) {
		const p = holen(pfad, k, name).finally(() => laufend.delete(name));
		laufend.set(name, p);
	}
	return laufend.get(name);
}

async function holen(pfad, k, name) {
	const c = await caches.open(SPEICHER);
	const da = await c.match(name);
	if (da) {
		return {
			blob: await da.blob(),
			gesamt: Number(da.headers.get("x-gesamt")),
			typ: da.headers.get("content-type") || "video/mp4",
			etag: da.headers.get("x-etag") || "",
			alt: true,
		};
	}
	const res = await fetch(pfad, { headers: { range: `bytes=${k * STUECK}-${(k + 1) * STUECK - 1}` } });
	if (res.status !== 206) return null;
	const gesamt = Number(/\/(\d+)$/.exec(res.headers.get("content-range") || "")?.[1]);
	if (!gesamt) return null;
	const etag = res.headers.get("etag") || "";
	const typ = res.headers.get("content-type") || "video/mp4";
	const blob = await res.blob();
	// dasselbe Video in neuer Fassung: die alten Stücke passen nicht mehr
	if (etag) {
		const alt = await c.match(`${pfad}?stueck=0`);
		const altEtag = alt?.headers.get("x-etag");
		if (altEtag && altEtag !== etag) await loeschen(c, pfad);
	}
	await c.put(
		name,
		new Response(blob, { headers: { "content-type": typ, "x-gesamt": String(gesamt), "x-etag": etag } })
	);
	return { blob, gesamt, typ, etag, alt: false };
}

async function loeschen(c, pfad) {
	for (const r of await c.keys()) {
		if (new URL(r.url).pathname === pfad) await c.delete(r);
	}
}

// je Video und Sitzung des Workers einmal: gibt es das Video noch so?
// (sonst die aufgehobenen Stücke weg, das nächste Mal kommt es neu)
const geprueft = new Set();
async function pruefen(pfad, etag) {
	if (!etag || geprueft.has(pfad)) return;
	geprueft.add(pfad);
	try {
		const res = await fetch(pfad, { headers: { range: "bytes=0-0", "if-none-match": etag } });
		const neu = res.headers.get("etag");
		if (res.status === 304 || !neu || neu === etag) return;
		await loeschen(await caches.open(SPEICHER), pfad);
	} catch {}
}
