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
		if (url.pathname.startsWith("/media/")) return serveMedia(request, env, url);
		return env.ASSETS.fetch(request);
	},
};

// Medien mit Byte-Ranges: der Asset-Server liefert auf "Range" immer die
// ganze Datei (200); Safari braucht aber 206 mit Content-Range, sonst
// spielt es Videos nicht. Wir holen die Datei vom Asset-Server und geben
// gestreamt nur den gewünschten Ausschnitt weiter
async function serveMedia(request, env, url) {
	if (request.method !== "GET" && request.method !== "HEAD") {
		return new Response("so nicht", { status: 405, headers: { allow: "GET, HEAD" } });
	}
	const res = await env.ASSETS.fetch(new Request(url.toString(), { method: "GET" }));
	const headers = new Headers(res.headers);
	headers.set("accept-ranges", "bytes");
	const ganz = () => new Response(request.method === "HEAD" ? null : res.body, { status: res.status, headers });
	if (!res.ok || !res.body) return ganz();

	// nur ein einzelner Bereich; mehrere oder kaputte -> ganze Datei
	const m = /^bytes=(\d*)-(\d*)$/.exec((request.headers.get("range") || "").trim());
	if (!m || (m[1] === "" && m[2] === "")) return ganz();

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
