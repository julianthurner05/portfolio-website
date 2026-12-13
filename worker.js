// Kleine API fürs Schreibprogramm: ein gemeinsamer Stand in KV,
// geschützt durch einen Schlüssel; alles andere bleiben statische Dateien
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.pathname === "/api/schreiben") {
			const key = request.headers.get("x-schreib-key") || "";
			// Secret am Worker oder Eintrag "schluessel" im Speicher —
			// Preview-Versionen erben Secrets nicht zuverlässig
			let soll = null;
			let kvFehler = "";
			try {
				soll = await env.SCHREIBEN.get("schluessel");
			} catch (e) {
				kvFehler = encodeURIComponent(String((e && e.message) || e)).slice(0, 120);
			}
			const ok = key && (key === env.SCHREIB_KEY || (soll && key === soll));
			if (!ok) {
				return new Response("kein Zutritt", {
					status: 401,
					headers: {
						"x-diag": "secret:" + (env.SCHREIB_KEY ? "da" : "fehlt") + " kv:" + (kvFehler ? "fehler=" + kvFehler : soll === null ? "leer" : "da"),
					},
				});
			}
			if (request.method === "GET") {
				const stand = await env.SCHREIBEN.get("stand");
				return new Response(stand || "null", {
					headers: { "content-type": "application/json", "cache-control": "no-store" },
				});
			}
			if (request.method === "PUT") {
				const body = await request.text();
				if (body.length > 1000000) return new Response("zu groß", { status: 413 });
				await env.SCHREIBEN.put("stand", body);
				return new Response("ok");
			}
			return new Response("so nicht", { status: 405 });
		}
		if (env.NUR_DESIGN === "1") {
			const antwort = await nurDesign(request, env, url);
			if (antwort) return antwort;
		} else {
			// Home ist die Design-Seite: "/" zeigt sie, /design führt dorthin
			const p = url.pathname;
			if (p === "/" || p === "/index.html") return env.ASSETS.fetch(new Request(new URL("/design", url), request));
			if (NACH_HAUSE.test(p)) return Response.redirect(new URL("/", url), 302);
		}
		// Videos und Musik mit Byte-Ranges (siehe serveMedia)
		if (/^\/(media|audio)\//.test(url.pathname)) return serveMedia(request, env, url);
		if (url.pathname.startsWith("/film/")) return serveFilm(request, env, url);
		return env.ASSETS.fetch(request);
	},
};

// /design führt auf Home (die Design-Seite unter "/")
const NACH_HAUSE = /^\/design(\.html)?\/?$/;

// Live gibt es vorerst nur den Design-Bereich (NUR_DESIGN, wrangler.jsonc;
// in der Vorschau und lokal bleiben Menüleiste und Über mich): "/" ist die
// Design-Seite, von der Menüleiste bleibt nur der Name links oben; jede
// andere Seite führt dorthin. Durch kommen nur die Dateien, die diese
// Seite braucht, und das Schreibprogramm
const DURCH = [
	/^\/(media|film|fonts)\//,
	/^\/(styles\.css|script\.js|sw\.js|favicon\.(svg|png)|apple-touch-icon\.png)$/,
	/^\/(schreiben|favicon-schreiben\.(svg|png)|apple-touch-schreiben\.png)$/,
	/^\/woerterbuch\/(de\.aff\.txt|de\.dic\.txt|hauptwort\.js|LIZENZ\.txt)$/,
];
async function nurDesign(request, env, url) {
	const p = url.pathname;
	if (p === "/" || p === "/index.html") return designSeite(request, env, url);
	if (DURCH.some((r) => r.test(p))) return null;
	// Seiten (ohne Dateiendung oder .html) führen auf die Startseite,
	// alles andere (z. B. die Musik unter /audio) gibt es hier nicht
	if (!/\.[a-z0-9]+$/i.test(p) || p.endsWith(".html")) return Response.redirect(new URL("/", url), 302);
	return new Response("nicht da", { status: 404 });
}
async function designSeite(request, env, url) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("so nicht", { status: 405, headers: { allow: "GET, HEAD" } });
	}
	const res = await env.ASSETS.fetch(new Request(new URL("/design", url)));
	if (!res.ok || !res.body) return res;
	const headers = new Headers(res.headers);
	// umgeschrieben passen Länge und ETag der Datei nicht mehr
	headers.delete("content-length");
	headers.delete("etag");
	if (request.method === "HEAD") {
		res.body.cancel();
		return new Response(null, { status: res.status, headers });
	}
	return new HTMLRewriter()
		.on("html", { element: (el) => el.setAttribute("class", "solo") })
		.on("header.topbar nav", { element: (el) => el.remove() })
		.on("header.topbar > a", { element: (el) => el.remove() })
		// Menü (Punkte und am Handy der Knopf dazu)
		.on("header.topbar .menu", { element: (el) => el.remove() })
		.on("header.topbar .menu-btn", { element: (el) => el.remove() })
		.on("title", { element: (el) => el.setInnerContent("Julian Thurner") })
		.transform(new Response(res.body, { status: res.status, headers }));
}

// Medien mit Byte-Ranges: der Asset-Server liefert auf "Range" immer die
// ganze Datei (200); Safari braucht aber 206 mit Content-Range, sonst
// spielt es Videos (und Musik) nicht. Und sw.js holt Videos in Stücken zu
// 1 MiB, also fast nur Ausschnitte.
// Rechenzeit: der kostenlose Plan erlaubt 10 ms je Anfrage. Einen
// Ausschnitt selbst aus dem Datenstrom zu schneiden kostet 15–45 ms (jedes
// Datenpaket muss dabei durch JavaScript), die Datei unverändert
// durchzureichen 1 ms. Darum, der Reihe nach:
// - will der Browser alles ("bytes=0-"), geht die Datei unverändert durch
// - sonst schneidet Cloudflares Cache den Ausschnitt (ausDemCache)
// - nur wenn das nicht geht, schneiden wir selbst (selbstSchneiden)
// Hat der Browser die Datei schon (If-None-Match), kommt nur "304
// unverändert" zurück — sonst lüde jeder Besuch alle Medien neu
async function serveMedia(request, env, url) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("so nicht", { status: 405, headers: { allow: "GET, HEAD" } });
	}
	const cond = new Headers();
	for (const h of ["if-none-match", "if-modified-since"]) {
		const v = request.headers.get(h);
		if (v) cond.set(h, v);
	}
	const holen = () => env.ASSETS.fetch(new Request(url.toString(), { method: "GET", headers: cond }));
	let res = await holen();
	const headers = new Headers(res.headers);
	headers.set("accept-ranges", "bytes");
	if (res.status === 304) return new Response(null, { status: 304, headers });
	const ganz = () => new Response(request.method === "HEAD" ? null : res.body, { status: res.status, headers });
	if (!res.ok || !res.body) return ganz();

	// nur ein einzelner Bereich; mehrere oder kaputte -> ganze Datei
	const m = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get("range") || "").trim());
	if (!m || (m[1] === "" && m[2] === "")) return ganz();
	// If-Range: hat sich die Datei inzwischen geändert, die ganze neue
	// statt eines Ausschnitts, der nicht mehr zum Rest passt
	const ifRange = request.headers.get("if-range");
	if (ifRange && ifRange !== res.headers.get("etag")) return ganz();

	if (request.method === "GET") {
		// alles ab dem Anfang (so fragen Chrome und Firefox): unverändert durch
		const size = Number(res.headers.get("content-length")) || 0;
		if (size && m[1] !== "" && Number(m[1]) === 0 && (m[2] === "" || Number(m[2]) >= size - 1)) {
			headers.set("content-range", `bytes 0-${size - 1}/${size}`);
			headers.set("content-length", String(size));
			headers.set("x-medien", "ganz");
			return new Response(res.body, { status: 206, headers });
		}
		const c = await ausDemCache(request, res, url, headers);
		if (c.antwort) return c.antwort;
		// der Cache hat den Strom schon gelesen: für uns noch einmal holen
		if (c.verbraucht) {
			res = await holen();
			if (!res.ok || !res.body) return new Response(res.body, { status: res.status, headers: res.headers });
		}
		headers.set("x-medien", "selbst");
	}
	return selbstSchneiden(request, res, headers, m);
}

// Cloudflares Cache (je Rechenzentrum) schneidet Ausschnitte selbst, ohne
// dass ein Byte durch JavaScript muss. Dafür bekommt er beim ersten Abruf
// dort einmal die ganze Datei, unter einem Schlüssel mit ihrem ETag: ändert
// sich die Datei, gilt gleich die neue. antwort: der Ausschnitt oder null;
// verbraucht: der Strom von res ist weg (gelesen oder abgebrochen)
async function ausDemCache(request, res, url, headers) {
	const cache = globalThis.caches?.default;
	const etag = res.headers.get("etag");
	if (!cache || !etag) return { antwort: null, verbraucht: false };
	const key = new URL(`/__medien${url.pathname}?v=${encodeURIComponent(etag)}`, url).toString();
	const teil = new Request(key, { headers: { range: request.headers.get("range") } });
	let verbraucht = false;
	try {
		let hit = await cache.match(teil);
		let art = "cache";
		if (hit) {
			verbraucht = true;
			res.body.cancel().catch(() => {});
		} else {
			const kopf = new Headers({
				"content-type": res.headers.get("content-type") || "application/octet-stream",
				"cache-control": "public, max-age=2592000",
				etag,
			});
			const len = res.headers.get("content-length");
			if (len) kopf.set("content-length", len);
			verbraucht = true;
			await cache.put(key, new Response(res.body, { headers: kopf }));
			hit = await cache.match(teil);
			art = "cache-neu";
		}
		const z = hit?.status === 206 && /^bytes (\d+)-(\d+)\/(\d+)$/.exec(hit.headers.get("content-range") || "");
		if (z) {
			headers.set("content-range", `bytes ${z[1]}-${z[2]}/${z[3]}`);
			headers.set("content-length", String(Number(z[2]) - Number(z[1]) + 1));
			headers.set("x-medien", art);
			return { antwort: new Response(hit.body, { status: 206, headers }), verbraucht };
		}
		hit?.body?.cancel().catch(() => {});
	} catch {}
	return { antwort: null, verbraucht };
}

// Den Ausschnitt selbst aus dem Strom schneiden: geht immer, kostet aber
// Rechenzeit (siehe oben). HEAD kommt immer hierher, ohne Daten ist es billig
async function selbstSchneiden(request, res, headers, m) {
	// Größe aus dem Header; fehlt sie (die Bindung schickt sie nicht
	// immer mit), einmal ganz lesen — Medien sind ohnehin < 25 MiB
	let size = Number(res.headers.get("content-length")) || 0;
	let buf = null;
	if (!size) {
		buf = await res.arrayBuffer();
		size = buf.byteLength;
	}
	const verwerfen = () => {
		if (!buf) res.body.cancel();
	};
	let start;
	let end;
	if (m[1] === "") {
		start = Math.max(0, size - Number(m[2]));
		end = size - 1;
	} else {
		start = Number(m[1]);
		end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
	}
	if (start >= size || start > end) {
		verwerfen();
		headers.set("content-range", `bytes */${size}`);
		headers.delete("content-length");
		return new Response(null, { status: 416, headers });
	}
	headers.set("content-range", `bytes ${start}-${end}/${size}`);
	headers.set("content-length", String(end - start + 1));
	if (request.method === "HEAD") {
		verwerfen();
		return new Response(null, { status: 206, headers });
	}
	if (buf) return new Response(buf.slice(start, end + 1), { status: 206, headers });
	// Ausschnitt aus dem Strom schneiden, danach abbrechen
	let pos = 0;
	const { readable, writable } = new TransformStream({
		transform(chunk, ctrl) {
			const from = pos;
			const to = pos + chunk.byteLength;
			pos = to;
			if (to <= start) return;
			ctrl.enqueue(chunk.subarray(Math.max(0, start - from), Math.min(chunk.byteLength, end + 1 - from)));
			if (to > end) ctrl.terminate();
		},
	});
	res.body.pipeTo(writable).catch(() => {});
	return new Response(readable, { status: 206, headers });
}

// Ganze Filme (zu groß für die Website-Dateien, die höchstens 25 MiB
// haben dürfen) liegen in Stücken im KV-Speicher FILME: "<name>/0",
// "<name>/1", … und "<name>/meta" mit {size, chunk, count, type}. Hier
// werden sie wieder zu einer einzigen Datei mit Byte-Ranges zusammen-
// gesetzt. Eine Teil-Anfrage bekommt höchstens bis zum Ende des Stücks,
// in dem sie beginnt; den Rest fordert der Browser von selbst nach
async function serveFilm(request, env, url) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("so nicht", { status: 405, headers: { allow: "GET, HEAD" } });
	}
	const name = decodeURIComponent(url.pathname.slice("/film/".length));
	const meta = env.FILME && name && (await env.FILME.get(`${name}/meta`, { type: "json", cacheTtl: 3600 }));
	if (!meta) return new Response("nicht da", { status: 404 });
	const { size, chunk, count } = meta;
	const headers = new Headers({
		"content-type": meta.type || "video/mp4",
		"accept-ranges": "bytes",
		"cache-control": "public, max-age=86400",
	});
	const stueck = (k) => env.FILME.get(`${name}/${k}`, { type: "stream", cacheTtl: 86400 });

	const m = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get("range") || "").trim());
	if (!m || (m[1] === "" && m[2] === "")) {
		// ohne Range: alle Stücke nacheinander
		headers.set("content-length", String(size));
		if (request.method === "HEAD") return new Response(null, { status: 200, headers });
		const { readable, writable } = new TransformStream();
		(async () => {
			for (let k = 0; k < count; k++) {
				const s = await stueck(k);
				if (!s) throw new Error(`Stück ${k} fehlt`);
				await s.pipeTo(writable, { preventClose: true });
			}
			await writable.close();
		})().catch((e) => writable.abort(e));
		return new Response(readable, { status: 200, headers });
	}

	let start;
	let end;
	if (m[1] === "") {
		start = Math.max(0, size - Number(m[2]));
		end = size - 1;
	} else {
		start = Number(m[1]);
		end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
	}
	if (start >= size || start > end) {
		headers.set("content-range", `bytes */${size}`);
		return new Response(null, { status: 416, headers });
	}
	const k = Math.floor(start / chunk);
	end = Math.min(end, Math.min(size, (k + 1) * chunk) - 1);
	headers.set("content-range", `bytes ${start}-${end}/${size}`);
	headers.set("content-length", String(end - start + 1));
	if (request.method === "HEAD") return new Response(null, { status: 206, headers });

	// Das ganze Stück holen und den Ausschnitt daraus schicken, mit fester
	// Länge. Früher lief jedes Datenpaket durch JavaScript (TransformStream);
	// dabei brach die Antwort mitunter mittendrin ab (vermutlich die
	// Rechenzeit-Grenze), ohne dass der Browser es merkte
	const buf = await env.FILME.get(`${name}/${k}`, { type: "arrayBuffer", cacheTtl: 86400 });
	if (!buf) return new Response("Stück fehlt", { status: 502 });
	const from = start - k * chunk;
	if (from + (end - start + 1) > buf.byteLength) return new Response("Stück zu kurz", { status: 502 });
	return new Response(new Uint8Array(buf, from, end - start + 1), { status: 206, headers });
}
