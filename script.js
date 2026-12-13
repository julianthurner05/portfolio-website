const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

// Zwischenspeicher für die Videos (sw.js): einmal geladen, bleiben sie
// über Seitenwechsel und Besuche hinweg da (Safari lädt sie sonst jedes
// Mal neu)
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

// Cursor-Duo: der Punkt folgt zügig, der Ring zieht wie durch
// Watte hinterher; über Links wächst der Ring, beim Klick zuckt er
const dot = document.getElementById("cursor");
const ring = document.getElementById("cursor-ring");
if (dot && ring && matchMedia("(pointer: fine)").matches) {
	let px = 0, py = 0, dx = 0, dy = 0, rx = 0, ry = 0, seen = false;
	const place = (el, x, y) =>
		(el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`);
	addEventListener("pointermove", (e) => {
		px = e.clientX;
		py = e.clientY;
		if (!seen) {
			seen = true;
			dx = rx = px;
			dy = ry = py;
			dot.style.opacity = "1";
			ring.style.opacity = "1";
		}
		document.body.classList.toggle("cursor-hover", !!e.target.closest?.("a, button"));
		if (reduceMotion) {
			place(dot, px, py);
			place(ring, px, py);
		}
	});
	document.documentElement.addEventListener("pointerleave", () => {
		seen = false;
		dot.style.opacity = "0";
		ring.style.opacity = "0";
	});
	addEventListener("pointerdown", () => document.body.classList.add("cursor-down"));
	addEventListener("pointerup", () => document.body.classList.remove("cursor-down"));
	// Safari am Mac zeigt beim Scrollen den Systemzeiger wieder, bis sich
	// die Maus bewegt. Ändert sich irgendwo ein Zeiger-Stil, prüft Safari
	// den Zeiger unter der Maus neu ("none") und blendet ihn wieder aus:
	// dafür am Punkt, der selbst keine Maus fängt, kurz einen anderen Zeiger
	// setzen und gleich zurück (beide Male sofort rechnen lassen, sonst sieht
	// Safari keine Änderung). Zu sehen ist davon nichts
	const zeigerAus = () => {
		dot.style.setProperty("cursor", "default", "important");
		void getComputedStyle(dot).cursor;
		dot.style.removeProperty("cursor");
		void getComputedStyle(dot).cursor;
	};
	// bei jedem Rad-Ereignis und noch ein paar Mal danach (Schwung, Ende
	// der Geste, Projektwechsel)
	let nachRad = [];
	addEventListener(
		"wheel",
		() => {
			zeigerAus();
			for (const t of nachRad) clearTimeout(t);
			nachRad = [150, 500, 1000].map((ms) => setTimeout(zeigerAus, ms));
		},
		{ capture: true, passive: true }
	);
	// ebenso nach dem Wechsel ins Vollbild und zurück (360-Grad-Film)
	for (const t of ["fullscreenchange", "webkitfullscreenchange"]) {
		document.addEventListener(t, () => {
			for (const ms of [0, 150, 500, 1000]) setTimeout(zeigerAus, ms);
		});
	}
	if (!reduceMotion) {
		(function follow() {
			dx += (px - dx) * 0.4;
			dy += (py - dy) * 0.4;
			rx += (px - rx) * 0.12;
			ry += (py - ry) * 0.12;
			place(dot, dx, dy);
			place(ring, rx, ry);
			requestAnimationFrame(follow);
		})();
	}
}

// Musik: ein Player für die ganze Website, eine Spur zur Zeit. Gestartet
// wird er auf der Musikseite (Liste und Hörmodus: siehe seiteAn), und er
// läuft weiter, wenn man auf eine andere Seite geht: unten im Mini-Feld,
// von Stück zu Stück (Seitenwechsel ohne Neuladen, siehe wechsel).
// Wie eine Jukebox: Play blendet die Liste aus, der Titel fährt in die
// Mitte, das Visual blendet ein — erst dann setzt der Ton ein. Pause
// lässt den Ton weich ausklingen, während die Liste wiederkommt. Ist
// ein Stück zu Ende, geht es zurück zur Liste und dann von selbst mit
// dem nächsten weiter, nach dem letzten wieder von oben
const musik = (() => {
	const audio = new Audio();
	// die Stücke nach ihrer Datei (data-src der Zeilen): Name für
	// Bildschirmleser, Titel und Klammer fürs Mini-Feld, ob es schon eine
	// Aufnahme gibt, Stand (t: Sekunden, p: Prozent)
	const stuecke = new Map();
	const stueck = (src) => {
		if (!stuecke.has(src)) stuecke.set(src, { t: 0, p: 0 });
		return stuecke.get(src);
	};
	let reihe = []; // Reihenfolge der Jukebox: die Stücke mit Aufnahme
	let current = null; // Stück, das läuft (oder gleich einsetzt)
	let geladen = null; // Stück, dessen Datei im Player liegt
	let aktiv = false; // läuft oder setzt gleich ein
	// läuft ohne Hörmodus weiter, unten das Mini-Feld (siehe Kreuz)
	let hinten = false;
	let wartet = null; // das nächste Stück, kurz zwischen zweien
	let pausiert = false; // im Mini-Feld angehalten, das Feld bleibt
	// die Musikseite, solange sie offen ist (Zeilen, Hörmodus)
	let ansicht = null;
	let barCur = 0;

	// Ton über Web Audio: ein Regler fürs weiche Ein- und Ausblenden
	// (audio.volume lässt sich am iPhone nicht setzen) und die Analyse
	// fürs Visual: fein (Stufen von gut 20 Hz, so schlagen die Lagen des
	// Klaviers getrennt an) und wenig geglättet (die Anschläge bleiben
	// scharf). Entsteht beim ersten Klick, vorher erlauben Browser
	// keinen Ton
	let actx = null;
	let pegel = null;
	let analyse = null;
	const klang = () => {
		const AC = window.AudioContext || window.webkitAudioContext;
		if (!actx && AC) {
			try {
				const c = new AC();
				const g = c.createGain();
				const a = c.createAnalyser();
				a.fftSize = 2048;
				a.smoothingTimeConstant = 0.5;
				c.createMediaElementSource(audio).connect(g);
				g.connect(a);
				a.connect(c.destination);
				[actx, pegel, analyse] = [c, g, a];
			} catch {}
		}
		if (actx && actx.state !== "running") Promise.resolve(actx.resume?.()).catch(() => {});
	};

	// Mini-Feld unten in der Mitte (styles.css, .hoer-mini): läuft die
	// Musik ohne Hörmodus weiter, steht hier, was spielt, mit einer feinen
	// roten Linie für den Stand, auf jeder Seite. Ein Klick auf den Titel
	// öffnet den Hörmodus wieder (von einer anderen Seite aus geht es dafür
	// zur Musik), die zwei Striche halten an: das Feld bleibt dabei stehen,
	// mit einem Dreieck, das weiterspielt. Das kleine Kreuz ganz rechts
	// beendet die Musik, das Feld geht weg
	const mini = document.createElement("div");
	mini.className = "hoer-mini";
	mini.dataset.bleibt = "";
	mini.setAttribute("role", "group");
	mini.innerHTML =
		'<button class="hoer-mini-titel" type="button"><span class="hoer-mini-name"></span></button>' +
		'<button class="hoer-mini-stopp" type="button"></button>' +
		'<button class="hoer-mini-weg" type="button" aria-label="Musik beenden"></button>' +
		'<span class="hoer-mini-spur" aria-hidden="true"></span>';
	const miniTitel = mini.querySelector(".hoer-mini-titel");
	const miniName = mini.querySelector(".hoer-mini-name");
	const miniKnopf = mini.querySelector(".hoer-mini-stopp");
	const miniWeg = mini.querySelector(".hoer-mini-weg");
	document.body.append(mini);
	const miniPause = (an) => {
		pausiert = an;
		mini.classList.toggle("pausiert", an);
		mini.setAttribute("aria-label", an ? "Angehalten" : "Läuft gerade");
		miniKnopf.setAttribute("aria-label", an ? "Abspielen" : "Anhalten");
	};
	miniPause(false);
	const miniZeigen = (src) => {
		const s = stueck(src);
		// Titel und Klammer wie in der Zeile (Klammern im Light-Schnitt)
		miniName.replaceChildren(...(s.titel ? [s.titel.cloneNode(true), " ", s.klammer.cloneNode(true)] : []));
		miniTitel.setAttribute("aria-label", `${s.name || "Musik"} öffnen`);
		mini.style.setProperty("--p", `${s.p || 0}%`);
		miniPause(false);
		hinten = true;
		mini.classList.add("an");
	};
	const miniZu = () => {
		hinten = false;
		miniPause(false);
		mini.classList.remove("an");
	};

	// Playbar extrem weich: die Linie läuft dem echten Stand träge nach
	// (in der Zeile und im Mini-Feld)
	(function bar() {
		if (current && geladen === current && audio.duration) {
			const t = (audio.currentTime / audio.duration) * 100;
			barCur += (t - barCur) * 0.06;
			stueck(current).p = barCur;
			ansicht?.fortschritt(current, barCur);
			if (hinten) mini.style.setProperty("--p", barCur.toFixed(3) + "%");
		}
		requestAnimationFrame(bar);
	})();

	// Pause: der Ton klingt so lange aus, wie die Liste zum Wiederkommen
	// braucht (styles.css: 2,2 s). Zwischen zwei Stücken: zurück zur
	// Liste (2,4 s), kurz stehen, dann das nächste. Steht das nicht ganz im
	// Bild, gleitet die Liste erst zu ihm (1,6 s; nach dem letzten nach
	// oben zum ersten)
	const AUSKLANG = 2.2;
	const ZWISCHEN = 3500;
	const NACH_OBEN = 2000;
	let lauf = 0; // zählt jedes Play und Pause mit: Verspätetes verfällt
	let startT = 0;
	let pauseT = 0;
	let weiterT = 0;
	// Lautstärke führen: rauf gleichmäßig, runter gleichmäßig in Dezibel
	// (so klingt ein Ausklang natürlich). Ohne Web Audio ohne Blende.
	// von: Startwert, wenn er gerade erst gesetzt wurde (gain.value
	// meldet ihn erst einen Rechenschritt später)
	const blende = (ziel, sek, von = pegel?.gain.value) => {
		if (!pegel) return;
		const g = pegel.gain;
		const t = actx.currentTime;
		g.cancelScheduledValues(t);
		g.setValueAtTime(von, t);
		if (!sek) return;
		if (ziel) g.linearRampToValueAtTime(ziel, t + sek);
		else g.setTargetAtTime(0, t, sek / 5);
	};
	const ausklingen = () => {
		if (audio.paused) return;
		if (!pegel) return audio.pause();
		blende(0, AUSKLANG);
		clearTimeout(pauseT);
		pauseT = setTimeout(() => audio.pause(), AUSKLANG * 1000);
	};
	const laden = (src) => {
		geladen = src;
		audio.src = new URL(src, location.origin + "/").href;
		// dort weitermachen, wo die Spur zuletzt stand
		const s = stueck(src);
		if (s.t) {
			audio.addEventListener(
				"loadedmetadata",
				() => {
					if (geladen === src && s.t < audio.duration - 1) audio.currentTime = s.t;
				},
				{ once: true }
			);
		}
	};
	// der Ton setzt ein, sobald Titel und Visual stehen: von vorn gleich
	// voll, mitten im Stück (oder noch im Ausklang) weich hinein
	const einsetzen = (src, id) => {
		if (id !== lauf) return;
		clearTimeout(pauseT);
		if (geladen !== src) laden(src);
		// steht der Player, fängt er ganz leise an
		const still = audio.paused;
		if (pegel && still) blende(0, 0, 0);
		audio.play().then(
			() => id === lauf && blende(1, audio.currentTime > 1 ? 0.8 : 0.05, still ? 0 : undefined),
			(e) => {
				if (id !== lauf) return;
				// Datei fehlt noch: zurück zur Liste, kurz "bald" zeigen
				lauf++;
				aktiv = false;
				current = null;
				if (hinten) miniZu();
				else ansicht?.raus();
				ansicht?.knopf(src, false);
				if (e?.name !== "NotAllowedError") ansicht?.bald(src);
			}
		);
	};
	// imMini: ohne Hörmodus, das Mini-Feld bleibt (nächstes Stück dort).
	// Ohne die Musikseite gibt es keinen Hörmodus: dann immer so
	const spiele = (src, klick, imMini = false) => {
		if (!ansicht) imMini = true;
		const id = ++lauf;
		clearTimeout(startT);
		clearTimeout(weiterT);
		wartet = null;
		klang();
		if (!imMini && hinten) miniZu();
		if (current && current !== src) {
			ansicht?.knopf(current, false);
			ansicht?.abwaehlen(current);
		}
		if (geladen !== src) {
			// das vorige Stück merkt sich seinen Stand
			if (geladen && !audio.ended) stueck(geladen).t = audio.currentTime;
			// klingt es noch aus, kommt die neue Datei erst beim Einsetzen;
			// lief es noch (im Mini-Feld), klingt es jetzt aus
			if (audio.paused) laden(src);
			else ausklingen();
			barCur = stueck(src).p || 0;
		}
		current = src;
		aktiv = true;
		ansicht?.knopf(src, imMini ? "zeigen" : true);
		// Safari lässt Ton nur aus einem Klick heraus zu: hier einmal kurz
		// anstoßen, dann darf derselbe Player später von selbst einsetzen
		if (klick && audio.paused) {
			audio.play().catch(() => {});
			audio.pause();
		}
		if (imMini) {
			miniZeigen(src);
			einsetzen(src, id);
			return;
		}
		startT = setTimeout(() => einsetzen(src, id), ansicht.rein(src));
	};
	const aus = () => {
		lauf++;
		aktiv = false;
		clearTimeout(startT);
		clearTimeout(weiterT);
		wartet = null;
		if (current) ansicht?.knopf(current, false);
		if (hinten) miniZu();
		else ansicht?.raus();
		ausklingen();
	};
	audio.addEventListener("ended", () => {
		const src = geladen;
		if (!src) return;
		const s = stueck(src);
		s.t = 0;
		s.p = 100;
		ansicht?.fortschritt(src, 100);
		if (src !== current || !aktiv) return;
		lauf++;
		aktiv = false;
		ansicht?.knopf(src, false);
		current = null;
		const k = reihe.indexOf(src) + 1;
		const id = lauf;
		// das nächste, nach dem letzten wieder das erste
		wartet = reihe[k % reihe.length] || null;
		if (!wartet) return;
		// läuft sie ohne Hörmodus (Mini-Feld): nach kurzer Stille gleich das
		// nächste, ohne zu scrollen
		if (hinten || !ansicht) {
			weiterT = setTimeout(() => id === lauf && hinten && spiele(wartet, false, true), 1500);
			return;
		}
		ansicht.raus();
		// Jukebox: erst zurück zur Liste, dann von selbst das nächste (ist
		// die Musikseite inzwischen zu, im Mini-Feld). Steht es nicht ganz im
		// Bild, gleitet die Liste vorher zu ihm hin (nach dem letzten wieder
		// nach oben): so geht es dort auf, wo man es sieht, und das Kreuz
		// führt auch dorthin zurück
		const weiter = () => id === lauf && spiele(wartet, false, !ansicht);
		weiterT = setTimeout(() => {
			if (id !== lauf) return;
			const gleitet = ansicht ? ansicht.hin(k < reihe.length ? wartet : null) : false;
			weiterT = setTimeout(weiter, gleitet ? NACH_OBEN : ZWISCHEN - 2000);
		}, 2000);
	});

	// weiterhören (die Frage am Kreuz): zurück zur Liste, die Musik läuft
	// weiter, unten das Mini-Feld
	const weiterhoeren = () => {
		if (!aktiv || !current) return false;
		ansicht?.raus();
		ansicht?.knopf(current, "zeigen");
		miniZeigen(current);
		return true;
	};
	// aus dem Mini-Feld (oder mit einem Klick auf die laufende Zeile)
	// zurück in den Hörmodus; die Musik läuft dabei einfach weiter.
	// Zwischen zwei Stücken: gleich das nächste, im Hörmodus; angehalten:
	// dieses Stück, im Hörmodus weiter, wo es stand. Von einer anderen
	// Seite aus geht es erst zur Musik
	const wiederRein = () => {
		if (!hinten) return;
		if (!ansicht) return wechsel.gehe("/musik", { danach: wiederRein });
		const src = aktiv ? current : wartet || current || geladen;
		if (!src) return;
		// steht die Zeile nicht ganz im Bild, erst zu ihr hin
		ansicht.mitte(src);
		if (!aktiv) return spiele(src, true);
		miniZu();
		ansicht.knopf(src, true);
		ansicht.rein(src);
	};
	// die zwei Striche: der Ton klingt aus, das Feld bleibt stehen. Zwischen
	// zwei Stücken bleibt das nächste vorgemerkt
	const miniAnhalten = () => {
		if (!hinten || pausiert) return;
		lauf++;
		aktiv = false;
		clearTimeout(startT);
		clearTimeout(weiterT);
		if (current) ansicht?.knopf(current, false);
		ausklingen();
		miniPause(true);
	};
	// das Dreieck: weiter, wo es stand (oder das vorgemerkte nächste)
	const miniWeiter = () => {
		const src = wartet || current || geladen;
		if (hinten && src) spiele(src, true, true);
	};
	miniTitel.addEventListener("click", wiederRein);
	miniKnopf.addEventListener("click", () => (pausiert ? miniWeiter() : miniAnhalten()));
	// das Kreuz: aus wie mit Pause in der Liste, nur dass auch das Feld
	// geht (der Ton klingt aus, das nächste Stück kommt nicht mehr)
	miniWeg.addEventListener("click", () => hinten && aus());

	// Jede Spur merkt sich ihren Stand für die Sitzung (sessionStorage):
	// wer neu lädt oder wiederkommt, findet die roten Linien wieder, und
	// Play macht dort weiter, wo die Spur stand
	const STAND = "musik-stand";
	let gemerkt = 0;
	const merken = () => {
		gemerkt = performance.now();
		const stand = {};
		for (const [src, s] of stuecke) {
			let t = s.t || 0;
			let p = s.p || 0;
			// die Spur im Player: ihr echter Stand (die Linie läuft ihm nach);
			// solange ihre Datei noch lädt, gilt der gemerkte
			if (src === geladen && audio.readyState >= 1 && audio.duration) {
				t = audio.ended ? 0 : audio.currentTime;
				p = audio.ended ? 100 : (audio.currentTime / audio.duration) * 100;
			}
			if (t || p) stand[src] = { t: Math.round(t * 10) / 10, p: Math.round(p * 100) / 100 };
		}
		try {
			sessionStorage.setItem(STAND, JSON.stringify(stand));
		} catch {}
	};
	try {
		const stand = JSON.parse(sessionStorage.getItem(STAND) || "{}");
		for (const src of Object.keys(stand)) Object.assign(stueck(src), { t: stand[src].t || 0, p: stand[src].p || 0 });
	} catch {}
	audio.addEventListener("timeupdate", () => performance.now() - gemerkt > 2000 && merken());
	audio.addEventListener("pause", merken);
	audio.addEventListener("ended", merken);
	document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && merken());
	addEventListener("pagehide", () => {
		merken();
		// Mit Zurück kommt die Seite womöglich aus dem Zwischenspeicher des
		// Browsers wieder, mitten im Hörmodus, aber ohne Ton: sie soll wie
		// frisch geladen dastehen, mit der Liste
		lauf++;
		clearTimeout(startT);
		clearTimeout(weiterT);
		clearTimeout(pauseT);
		if (aktiv) {
			aktiv = false;
			ansicht?.knopf(current, false);
			if (!hinten) ansicht?.raus(true);
		}
		if (hinten) miniZu();
		wartet = null;
		audio.pause();
	});

	// Kino (Design-Seite): ein Film mit Ton hält die Musik an, danach
	// spielt sie weiter
	let geduckt = false;
	const leise = (an) => {
		if (an) {
			if (hinten && !pausiert) {
				geduckt = true;
				miniAnhalten();
			}
		} else if (geduckt) {
			geduckt = false;
			if (hinten && pausiert) miniWeiter();
		}
	};

	return {
		// die Musikseite meldet sich an (ihre Zeilen in der Reihenfolge der
		// Liste) und beim Seitenwechsel wieder ab
		anmelden(a, eintraege) {
			ansicht = a;
			for (const e of eintraege) Object.assign(stueck(e.src), e);
			reihe = eintraege.filter((e) => !e.bald).map((e) => e.src);
			for (const e of eintraege) a.fortschritt(e.src, stueck(e.src).p || 0);
			// läuft schon etwas (im Mini-Feld), weiß die Zeile davon
			if (current && aktiv) a.knopf(current, hinten ? "zeigen" : true);
		},
		abmelden(a) {
			if (ansicht !== a) return;
			ansicht = null;
			// im Hörmodus weg (Zurück im Browser) oder zwischen zwei Stücken:
			// unten im Mini-Feld weiter
			if (!hinten && (aktiv ? current : wartet)) miniZeigen(aktiv ? current : wartet);
		},
		// Klick auf eine Zeile: spielen, nochmal: anhalten; läuft sie im
		// Mini-Feld, wieder in den Hörmodus
		klick(src) {
			if (current === src && aktiv && hinten) wiederRein();
			else if (current === src && aktiv) aus();
			else spiele(src, true);
		},
		aus,
		weiterhoeren,
		wiederRein,
		leise,
		miniFokus: () => miniTitel.focus({ preventScroll: true }),
		zustand: () => ({ current, geladen, aktiv, hinten }),
		analyse: () => analyse,
	};
})();

// Seitenwechsel ohne Neuladen: ein Klick auf einen Link der Website lädt
// nie die ganze Seite neu. Die neue Seite kommt im Hintergrund, und nur
// ihr Inhalt wird ausgetauscht — Player, Mini-Feld und Cursor bleiben,
// die Musik läuft weiter. Vorher räumt der Code der alten Seite alles ab,
// was er angehängt hat (siehe welt), dann startet der Code der neuen
// (seiteAn). Zurück und Vorwärts gehen ebenso: ein Besuch bleibt ein
// einziges Dokument. Richtig geladen wird nur, was nicht hierher gehört
// (/schreiben, Dateien, andere Websites) oder wenn das Holen scheitert
const wechsel = (() => {
	let seiteFn = null;
	let welt = null;
	let pfad = location.pathname;
	let nr = 0;

	// Die Welt einer Seite: dieselben Funktionen wie die des Fensters, nur
	// dass alles, was die Seite damit anhängt, beim Wechsel wieder weg ist
	// (Listener, Schleifen, Timer, Beobachter). Ihr Code nimmt sie statt
	// der des Fensters (seiteAn). weich: die Seite kam ohne Neuladen —
	// "load" ist da längst vorbei, solche Listener laufen gleich einmal
	const neueWelt = (weich) => {
		const ac = new AbortController();
		const { signal } = ac;
		const timer = new Set();
		const beob = new Set();
		const gl = new Set();
		const mit = (o) => (o == null ? { signal } : typeof o === "boolean" ? { capture: o, signal } : { ...o, signal });
		const w = {
			signal,
			weich,
			gl,
			addEventListener(typ, fn, o) {
				if (weich && (typ === "load" || typ === "DOMContentLoaded" || typ === "pageshow")) {
					w.setTimeout(() => (typeof fn === "function" ? fn.call(window, new Event(typ)) : fn.handleEvent(new Event(typ))), 0);
					if (typ !== "pageshow") return;
				}
				window.addEventListener(typ, fn, mit(o));
			},
			requestAnimationFrame: (fn) => window.requestAnimationFrame((t) => signal.aborted || fn(t)),
			setTimeout(fn, ms, ...args) {
				const id = window.setTimeout(() => {
					timer.delete(id);
					fn(...args);
				}, ms);
				timer.add(id);
				return id;
			},
			setInterval(fn, ms, ...args) {
				const id = window.setInterval(fn, ms, ...args);
				timer.add(id);
				return id;
			},
			ResizeObserver:
				window.ResizeObserver &&
				class extends window.ResizeObserver {
					constructor(cb) {
						super(cb);
						beob.add(this);
					}
				},
			MutationObserver: class extends window.MutationObserver {
				constructor(cb) {
					super(cb);
					beob.add(this);
				}
			},
			ende() {
				ac.abort();
				// (clearTimeout räumt auch Intervalle ab)
				for (const id of timer) clearTimeout(id);
				for (const b of beob) b.disconnect();
				for (const c of gl) c.getExtension("WEBGL_lose_context")?.loseContext();
			},
		};
		return w;
	};
	// WebGL-Kontexte der Seite merken: beim Wechsel freigeben (Browser
	// halten nur eine Handvoll gleichzeitig)
	const getContext = HTMLCanvasElement.prototype.getContext;
	HTMLCanvasElement.prototype.getContext = function (typ, ...rest) {
		const c = getContext.call(this, typ, ...rest);
		if (c && welt && /webgl/.test(typ)) welt.gl.add(c);
		return c;
	};

	// Scripts, die die neue Seite braucht (Lenis): vorher laden
	const skripte = (neu) =>
		Promise.all(
			[...neu.querySelectorAll("script[src]")]
				.map((s) => new URL(s.getAttribute("src"), location.href).href)
				.filter((src) => !/\/script\.js$/.test(src) && ![...document.scripts].some((d) => d.src === src))
				.map(
					(src) =>
						new Promise((ja) => {
							const s = document.createElement("script");
							s.src = src;
							s.onload = s.onerror = ja;
							document.head.append(s);
						})
				)
		);

	const tauschen = (neu) => {
		// die alte Seite räumt ab, ihre Videos hören auf zu laden
		welt.ende();
		for (const v of document.querySelectorAll("video")) {
			v.pause();
			v.removeAttribute("src");
			v.load();
		}
		// Kopf: Titel, Viewport und Farbe der Leisten wie in der neuen Seite
		document.title = neu.title;
		for (const name of ["viewport", "theme-color", "description"]) {
			const alt = document.head.querySelector(`meta[name="${name}"]`);
			const n = neu.head.querySelector(`meta[name="${name}"]`);
			if (n && alt) alt.setAttribute("content", n.getAttribute("content"));
			else if (n) document.head.append(document.importNode(n));
			else alt?.remove();
		}
		// <html> wie in der neuen Seite: Klassen und Stil der alten sind weg,
		// dann ihre kleinen Scripts im Kopf (ob das Ladebild schon war)
		const root = document.documentElement;
		root.className = neu.documentElement.className;
		root.removeAttribute("style");
		for (const s of neu.head.querySelectorAll("script:not([src])")) {
			try {
				new Function(s.textContent)();
			} catch {}
		}
		// <body>: Klassen und Stil der neuen; was der Cursor gerade zeigt, bleibt
		const body = document.body;
		const cursor = ["cursor-hover", "cursor-down"].filter((k) => body.classList.contains(k));
		body.className = neu.body.className;
		body.classList.add(...cursor);
		if (neu.body.hasAttribute("style")) body.setAttribute("style", neu.body.getAttribute("style"));
		else body.removeAttribute("style");
		// Inhalt: alles neu außer Cursor und Mini-Feld
		const bleibt = (k) => k.nodeType === 1 && (k.id === "cursor" || k.id === "cursor-ring" || k.hasAttribute("data-bleibt"));
		for (const k of [...body.childNodes]) if (!bleibt(k)) k.remove();
		const rein = [...neu.body.childNodes].filter((k) => k.nodeName !== "SCRIPT" && !bleibt(k));
		body.prepend(...rein.map((k) => document.adoptNode(k)));
	};

	// zu einer Seite (url); zurueck: Zurück oder Vorwärts im Browser (der
	// Verlauf steht schon dort); danach: läuft, sobald die neue Seite steht
	const gehe = async (url, { zurueck = false, danach = null } = {}) => {
		const ziel = new URL(url, location.href);
		if (!seiteFn) {
			if (zurueck) location.reload();
			else location.href = ziel.href;
			return;
		}
		const meins = ++nr;
		let neu;
		let endUrl;
		try {
			const r = await fetch(ziel.href, { credentials: "same-origin" });
			if (!r.ok || !/text\/html/.test(r.headers.get("content-type") || "")) throw new Error();
			endUrl = new URL(r.url || ziel.href);
			endUrl.hash = ziel.hash;
			neu = new DOMParser().parseFromString(await r.text(), "text/html");
			// nur Seiten mit demselben Script (nicht etwa /schreiben)
			if (![...neu.querySelectorAll("script[src]")].some((s) => /(^|\/)script\.js$/.test(s.getAttribute("src")))) throw new Error();
			await skripte(neu);
		} catch {
			if (meins === nr) location.href = ziel.href;
			return;
		}
		// inzwischen schon woandershin
		if (meins !== nr) return;
		history.scrollRestoration = "manual";
		const y = zurueck ? history.state?.scroll || 0 : 0;
		if (!zurueck) {
			// den Scrollstand der alten Seite für Zurück merken
			history.replaceState({ ...history.state, scroll: scrollY }, "");
			if (endUrl.href === location.href) history.replaceState({ weich: true }, "", endUrl.href);
			else history.pushState({ weich: true }, "", endUrl.href);
		}
		pfad = location.pathname;
		tauschen(neu);
		window.scrollTo(0, y);
		welt = neueWelt(true);
		seiteFn(welt);
		if (endUrl.hash && !zurueck) document.getElementById(decodeURIComponent(endUrl.hash.slice(1)))?.scrollIntoView();
		danach?.();
	};

	// Links derselben Website (keine Dateien, nicht /schreiben, keine
	// Anker auf derselben Seite, nicht in neuem Tab)
	document.addEventListener("click", (e) => {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		const a = e.target.closest?.("a[href]");
		if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
		const url = new URL(a.href, location.href);
		if (url.origin !== location.origin || /^\/schreiben/.test(url.pathname) || /\.(?!html$)[a-z0-9]+$/i.test(url.pathname)) return;
		if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
		e.preventDefault();
		gehe(url.href);
	});
	addEventListener("popstate", () => {
		// nur der Anker hat sich geändert (Design-Seite)
		if (location.pathname === pfad) return;
		gehe(location.href, { zurueck: true });
	});

	return {
		starten(fn) {
			seiteFn = fn;
			welt = neueWelt(false);
			fn(welt);
		},
		gehe,
	};
})();

// iPhone-Safari 26 beginnt die Seite unter der Statusleiste und meldet
// dort keine Safe-Area (0). Wie hoch die Statusleiste ist, verrät Safari
// nicht: das kommt aus der Bildschirmgröße des iPhones. Gebraucht von
// allem, was bis ganz nach oben reichen soll (Design-Seite: html.bars,
// Ladebild: html.lader-oben, Musik: html.hoer-voll).
// Gibt { hoch, sb, h } zurück: steht das Gerät aufrecht, Statusleiste
// über der Seite (0, wenn Safari sie selbst meldet — dann liegt die
// Seite schon darunter), ganze Bildschirmhöhe; null außerhalb von
// iPhone-Safari
const statusleiste = (() => {
	const ua = navigator.userAgent;
	if (!/iPhone/.test(ua) || !/Safari\//.test(ua) || /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua) || navigator.standalone) return null;
	const STATUS = {
		"375x667": 20,
		"375x812": 50,
		"390x844": 47,
		"393x852": 59,
		"402x874": 62,
		"414x896": 48,
		"428x926": 47,
		"430x932": 59,
		"440x956": 62,
	};
	return () => {
		const w = Math.min(screen.width, screen.height);
		const h = Math.max(screen.width, screen.height);
		const hoch = innerHeight > innerWidth;
		if (!hoch) return { hoch, sb: 0, h };
		// nur kurz zum Messen in der Seite (sie soll davon nicht länger werden)
		const probe = document.createElement("div");
		probe.style.cssText =
			"position:absolute;top:0;left:0;width:1px;height:100lvh;padding-top:env(safe-area-inset-top);visibility:hidden;pointer-events:none";
		document.body.appendChild(probe);
		const env = parseFloat(getComputedStyle(probe).paddingTop) || 0;
		const sb = env ? 0 : STATUS[`${w}x${h}`] ?? Math.min(70, Math.max(20, Math.round((h - probe.offsetHeight) / 2)));
		probe.remove();
		return { hoch, sb, h };
	};
})();

// Alles, was zu einer Seite gehört. Läuft beim Laden und nach jedem
// Seitenwechsel ohne Neuladen (wechsel) von vorn, mit der Welt dieser
// Seite: deren addEventListener, requestAnimationFrame, setTimeout,
// setInterval und Beobachter ersetzen hier die des Fensters, so ist
// beim Wechsel alles wieder weg. Was am Dokument hängt, nimmt das
// Signal der Seite mit ({ signal })
function seiteAn(welt) {
	const { signal, addEventListener, requestAnimationFrame, setTimeout, setInterval, ResizeObserver, MutationObserver } = welt;
	// Menü am Handy (styles.css, .menu): "Menü" rollt die Punkte von oben
	// herunter; "Schließen", ein Tipp daneben oder Escape rollt sie wieder hoch
	const menuBtn = document.querySelector(".menu-btn");
	if (menuBtn) {
		const menu = (auf) => {
			document.body.classList.toggle("menu-open", auf);
			menuBtn.setAttribute("aria-expanded", String(auf));
			menuBtn.textContent = auf ? "Schließen" : "Menü";
		};
		menuBtn.addEventListener("click", () => menu(!document.body.classList.contains("menu-open")));
		addEventListener("keydown", (e) => {
			if (e.key === "Escape") menu(false);
		});
		document.addEventListener("pointerdown", (e) => {
			if (document.body.classList.contains("menu-open") && !e.target.closest?.(".topbar")) menu(false);
		}, { signal });
		// breiter geworden (Laptop-Leiste) oder mit Zurück wiedergekommen: zu
		matchMedia("(max-width: 760px)").addEventListener("change", (m) => !m.matches && menu(false), { signal });
		addEventListener("pageshow", () => menu(false));
	}

	// Escape schließt offene Infobox-Panels
	addEventListener("keydown", (e) => {
		if (e.key !== "Escape") return;
		for (const hero of document.querySelectorAll(".hero.open")) {
			hero.classList.remove("open");
			hero.querySelector(".more").setAttribute("aria-expanded", "false");
		}
	});

	// Infobox-Panel pro Projekt: taucht aus der Unschärfe auf, X schließt
	for (const hero of document.querySelectorAll(".hero")) {
		const more = hero.querySelector(".more");
		const close = hero.querySelector(".close");
		if (!more || !close) continue;
		more.addEventListener("click", () => {
			hero.classList.add("open");
			more.setAttribute("aria-expanded", "true");
		});
		close.addEventListener("click", () => {
			hero.classList.remove("open");
			more.setAttribute("aria-expanded", "false");
			more.focus();
		});
	}

	// Hörseite: die Liste und der Hörmodus. Der Player dahinter bleibt über
	// Seitenwechsel bestehen (musik, oben); hier meldet sich die Seite bei
	// ihm an und zeigt, was er tut: Zeilen, rote Linien, Hörmodus mit
	// Schwarz, Visual und Kreuz
	const trackList = document.querySelectorAll(".track");
	if (trackList.length) {
		const zeilen = new Map([...trackList].map((li) => [li.dataset.src, li]));
		const btnOf = (li) => li.querySelector(".t-btn");
		// Die ganze Zeile ist der Knopf. Was er gerade tut, sagt er nur
		// Bildschirmlesern; zu sehen ist es am Hörmodus. Läuft die Spur ohne
		// Hörmodus weiter ("zeigen"), öffnet ein Klick ihn wieder
		const knopfText = (li, laeuft) => {
			const b = btnOf(li);
			b.dataset.name ??= b.getAttribute("aria-label").replace(/ abspielen$/, "");
			const tun = laeuft === "zeigen" ? "öffnen" : laeuft ? "anhalten" : "abspielen";
			b.setAttribute("aria-label", `${b.dataset.name} ${tun}`);
		};
		// fehlt die Datei noch, steht kurz "bald" statt des Datums in den Klammern
		const bald = (li) => {
			const d = li.querySelector(".t-datum");
			const tag = d && [...d.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
			if (!tag || d._bald) return;
			d._bald = tag.textContent;
			tag.textContent = "bald";
			setTimeout(() => {
				tag.textContent = d._bald;
				d._bald = null;
			}, 1600);
		};
		let viz = null;
		function ensureViz() {
			const an = musik.analyse();
			// viz: null = noch nicht versucht, false = geht nicht (kein WebGL)
			if (viz !== null || !an || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
			// Das Visual: viele kleine Punkte, zufällig über den ganzen
			// Bildschirm verstreut wie Sterne (bei jedem Stück neu), die
			// meisten winzig, ein paar größer; sie stehen still. Durch sie
			// fließt Licht wie Tinte durch Wasser: jeder Anschlag zieht mit
			// einem Pinsel eine schmale Spur, und jede Stimme (tief, mittel,
			// hoch) setzt ihre Spur beim nächsten Ton dort fort, wo sie
			// aufgehört hat; so schreibt die Musik Linien. Eine langsame,
			// unsichtbare Strömung zieht die Spuren in die Länge und biegt
			// sie zu Schlieren, während sie verglimmen. Die Punkte leuchten
			// nur, wo gerade Licht ist; sonst bleibt es dunkel, nur ein Hauch
			// der Punkte ist zu sehen, solange Musik spielt; ohne Musik ist
			// alles schwarz
			const bins = new Uint8Array(an.frequencyBinCount);
			// neun Lagen des Klaviers (Hz); in jeder zählt der lauteste Ton.
			// P10, P90: wie laut sie in den Stücken meist sind (gemessen: zehn
			// und neunzig Prozent der Zeit darunter), damit die hohen, leiseren
			// Lagen ebenso hell anschlagen wie die tiefen
			const KANTEN = [50, 130, 220, 350, 550, 850, 1300, 2000, 3200, 5500];
			const P10 = [0.46, 0.58, 0.64, 0.62, 0.49, 0.33, 0.23, 0.04, 0];
			const P90 = [0.89, 0.93, 0.96, 0.97, 0.93, 0.78, 0.67, 0.5, 0.34];
			const hz = an.context.sampleRate / an.fftSize;
			const LAGEN = KANTEN.slice(0, -1).map((f, k) => {
				const von = Math.max(1, Math.round(f / hz));
				return [von, Math.max(von + 1, Math.min(bins.length, Math.round(KANTEN[k + 1] / hz)))];
			});
			const K = LAGEN.length;
			// die Farben der Seite, halb zum Weiß hin; ganz hell (mehr als
			// voll beleuchtet) werden sie noch weißer
			const FARBEN = ["#a2a8c7", "#c6a39b", "#b4ad9a", "#aeadac"];
			// Die Punkte zeichnet WebGL (die Grafikkarte), jedes Bild neu:
			// kleine als Quadrate aus ganzen Gerätepixeln (so klein sieht man
			// keinen Unterschied zum Kreis, sie bleiben aber scharf), größere
			// als runde Scheiben mit weicher Kante. Ihre Größe bleibt (wüchse
			// ein Punkt, spränge er zwischen zwei und drei Gerätepixeln hin
			// und her). Wie hell jeder ist, liest sie aus dem Licht: einem
			// kleinen Bild, ein Byte je Zelle des Rasters (unten), dazwischen
			// weich
			const leinwand = document.createElement("canvas");
			leinwand.style.cssText = "display:block;width:100%;height:100%";
			const glOpt = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false };
			const gl = leinwand.getContext("webgl2", glOpt) || leinwand.getContext("webgl", glOpt);
			const glMax = gl && (gl instanceof window.WebGLRenderingContext ? gl.getExtension("EXT_blend_minmax")?.MAX_EXT : gl.MAX);
			const glProg = gl && gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) > 0 && (() => {
				const sh = (typ, quelle) => {
					const x = gl.createShader(typ);
					gl.shaderSource(x, quelle);
					gl.compileShader(x);
					return x;
				};
				const pr = gl.createProgram();
				gl.attachShader(pr, sh(gl.VERTEX_SHADER, `
					attribute vec4 a;      // x, y, Durchmesser (CSS-Pixel), Farbe (0 bis 3) + Stärke (0 bis knapp 1)
					uniform vec2 flaeche;  // CSS-Pixel
					uniform vec2 geraet;   // Gerätepixel
					uniform vec3 farben[4];
					uniform sampler2D licht; // wie viel Licht wo ist (halbiert: 1 heißt 2; hier anderthalbfach)
					uniform vec2 raster;   // wie groß das Bild des Lichts ist (CSS-Pixel)
					uniform float pegel;   // ob Musik zu hören ist (0 bis 1)
					uniform float grund;   // wie hell alle Punkte ohne Licht
					varying vec4 farbe;    // vormultipliziert
					varying vec3 kreis;    // Scheibe: Radius innen, außen, Größe (Gerätepixel); Größe 0: Quadrat
					void main() {
						float fi = floor(a.w);
						// wenig Licht (verwehte Reste, die Ränder der Spuren) zählt weniger:
						// so bleiben die Spuren schmal und dazwischen ist es dunkel
						float l = texture2D(licht, a.xy / raster).r;
						float hell = (grund + pegel * 3.0 * l * min(1.0, l * 5.0)) * (a.w - fi);
						float al = min(hell, 1.0);
						farbe = vec4(mix(farben[int(fi)], vec3(1.0), clamp((hell - 1.0) * 0.8, 0.0, 0.6)) * al, al);
						vec2 sk = geraet / flaeche;
						vec2 g = a.xy * sk;
						float d = a.z * sk.x;
						if (d < 3.5) {
							d = max(1.0, floor(d + 0.5));
							g = mod(d, 2.0) > 0.5 ? floor(g) + 0.5 : floor(g + 0.5);
							kreis = vec3(0.0);
							gl_PointSize = d;
						} else {
							kreis = vec3(d * 0.5 - 0.5, d * 0.5 + 0.5, d + 2.0);
							gl_PointSize = kreis.z;
						}
						gl_Position = vec4(g / geraet * vec2(2.0, -2.0) + vec2(-1.0, 1.0), 0.0, 1.0);
					}`));
				gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, `
					precision mediump float;
					varying vec4 farbe;
					varying vec3 kreis;
					void main() {
						float a = 1.0;
						if (kreis.z > 0.0) a = 1.0 - smoothstep(kreis.x, kreis.y, length(gl_PointCoord - 0.5) * kreis.z);
						gl_FragColor = farbe * a;
					}`));
				gl.linkProgram(pr);
				return gl.getProgramParameter(pr, gl.LINK_STATUS) ? pr : null;
			})();
			if (!glProg) {
				viz = false;
				return;
			}
			document.getElementById("viz").append(leinwand);
			gl.useProgram(glProg);
			const uni = (n) => gl.getUniformLocation(glProg, n);
			const uFlaeche = uni("flaeche"), uGeraet = uni("geraet"), uRaster = uni("raster"), uPegel = uni("pegel"), uGrund = uni("grund");
			gl.uniform3fv(uni("farben"), FARBEN.flatMap((hex) => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)));
			gl.uniform1i(uni("licht"), 0);
			gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
			// je Punkt vier Zahlen: x, y, Durchmesser, Farbe + Stärke
			const aLoc = gl.getAttribLocation(glProg, "a");
			gl.enableVertexAttribArray(aLoc);
			gl.vertexAttribPointer(aLoc, 4, gl.FLOAT, false, 0, 0);
			// das Bild des Lichts: dazwischen weich, am Rand nichts darüber hinaus
			gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
			gl.enable(gl.BLEND);
			// je Kanal das Hellere: Punkte, die sich berühren, addieren sich
			// nicht. Ohne MAX (sehr alte Geräte) addieren sie sich
			if (glMax) gl.blendEquation(glMax);
			else gl.blendFunc(gl.ONE, gl.ONE);
			gl.clearColor(0, 0, 0, 0);
			let glWeg = false;
			leinwand.addEventListener("webglcontextlost", () => (glWeg = true));
			// Fläche: Breite und Höhe in CSS-Pixeln, so groß wie das Visual
			// (am iPhone größer als das Fenster: bis unter die Leisten,
			// styles.css). Gibt zurück, ob sie sich geändert hat
			const L = { width: 0, height: 0, dpr: 0 };
			const passen = () => {
				const w = leinwand.clientWidth || innerWidth, h = leinwand.clientHeight || innerHeight, dpr = devicePixelRatio || 1;
				if (w === L.width && h === L.height && dpr === L.dpr) return false;
				Object.assign(L, { width: w, height: h, dpr });
				leinwand.width = Math.round(w * dpr);
				leinwand.height = Math.round(h * dpr);
				gl.viewport(0, 0, leinwand.width, leinwand.height);
				gl.uniform2f(uFlaeche, w, h);
				gl.uniform2f(uGeraet, leinwand.width, leinwand.height);
				return true;
			};
			// die Punkte: einer auf 110 Quadratpixel, zufällig verstreut; die
			// meisten etwa ein CSS-Pixel groß (zwei Gerätepixel), wenige bis
			// zweieinhalb; jeder anders stark (gut ein Drittel bis ganz)
			let anzahl = 0, neu = true;
			const verstreuen = () => {
				const w = L.width, h = L.height;
				anzahl = Math.round((w * h) / 110);
				const daten = new Float32Array(anzahl * 4);
				for (let i = 0; i < anzahl; i++) {
					const o = i * 4;
					daten[o] = Math.random() * w;
					daten[o + 1] = Math.random() * h;
					daten[o + 2] = 0.9 + 1.6 * Math.random() ** 6;
					daten[o + 3] = (i % 4) + Math.min(0.999, 0.35 + 0.65 * Math.random());
				}
				gl.bufferData(gl.ARRAY_BUFFER, daten, gl.STATIC_DRAW);
			};
			// Das Raster, auf dem das Licht fließt: Zellen von 5 bis 12
			// CSS-Pixeln, gut 18 000 (auf großen Bildschirmen gröber). Je
			// Zelle: wie viel Licht (licht, 0 bis 2), wie weit die Strömung es
			// in einem Schritt trägt (sx, sy: Zellen); dach, unten, oben: für
			// den Schritt (fliessen); stufen: das Licht als Bild für die
			// Grafikkarte. Gerechnet wird in Blöcken zu B × B Zellen, nur wo
			// Licht ist (aktiv) und daneben (rechnen); das Licht ist ja nur an
			// wenigen Stellen. Die Strömung (gu, gv) grob, alle vier Zellen ein
			// Punkt (GC × GR), dazwischen gleitend: sie ändert sich übers Bild
			// nur langsam. sk: wie groß die Striche (mit dem Bildschirm etwas
			// größer)
			const B = 8;
			let C = 0, R = 0, BC = 0, BR = 0, GC = 0, GR = 0, zelle = 8, sk = 1;
			let licht, dach, unten, oben, sx, sy, stufen, stufenBild, aktiv, rechnen, gu, gv;
			const raster = () => {
				zelle = Math.min(12, Math.max(5, Math.sqrt((L.width * L.height) / 18000)));
				sk = Math.sqrt(Math.sqrt(L.width * L.height) / 850);
				C = Math.ceil(L.width / zelle);
				R = Math.ceil(L.height / zelle);
				BC = Math.ceil(C / B);
				BR = Math.ceil(R / B);
				[licht, dach, unten, oben, sx, sy] = Array.from({ length: 6 }, () => new Float32Array(C * R));
				stufen = new Uint8ClampedArray(C * R);
				stufenBild = new Uint8Array(stufen.buffer);
				aktiv = new Uint8Array(BC * BR);
				rechnen = new Uint8Array(BC * BR);
				GC = (C >> 2) + 2;
				GR = (R >> 2) + 2;
				gu = new Float32Array(GC * GR);
				gv = new Float32Array(GC * GR);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, C, R, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, stufenBild);
				gl.uniform2f(uRaster, C * zelle, R * zelle);
			};
			// Die Strömung: sechs Wellen in zufälligen Richtungen, vom ganzen
			// Bildschirm bis zu einem Sechstel, die langsam weiterwandern.
			// Gebildet aus einer Stromfunktion: so drückt sie nichts zusammen,
			// zieht nur in die Länge (wie Wasser). Bei jedem Stück neu. Je
			// Welle: kx, ky (je CSS-Pixel), wie sie strömt (bx, by: CSS-Pixel je
			// Sekunde), Phase und wie schnell die wandert; je Spalte der
			// groben Punkte cos und sin von kx·x (bleiben)
			const W = 6;
			const welle = new Float64Array(W * 6);
			let spC, spS;
			const stroemung = () => {
				const S = Math.sqrt(L.width * L.height);
				spC = new Float32Array(W * GC);
				spS = new Float32Array(W * GC);
				for (let w = 0, o = 0; w < W; w++, o += 6) {
					const lam = S * 0.85 * 0.72 ** w * (0.85 + 0.3 * Math.random());
					const k = (2 * Math.PI) / lam, rw = Math.random() * 2 * Math.PI, u = 0.024 * S;
					welle[o] = k * Math.cos(rw);
					welle[o + 1] = k * Math.sin(rw);
					welle[o + 2] = u * Math.sin(rw);
					welle[o + 3] = -u * Math.cos(rw);
					welle[o + 4] = Math.random() * 2 * Math.PI;
					welle[o + 5] = (Math.random() < 0.5 ? -1 : 1) * (0.1 + 0.15 * Math.random());
					for (let g = 0; g < GC; g++) {
						spC[w * GC + g] = Math.cos(welle[o] * (4 * g + 0.5) * zelle);
						spS[w * GC + g] = Math.sin(welle[o] * (4 * g + 0.5) * zelle);
					}
				}
			};
			// die Strömung an einer Stelle (CSS-Pixel je Sekunde: fu, fv)
			let fu = 0, fv = 0;
			const fluss = (x, y, ts) => {
				fu = fv = 0;
				for (let o = 0; o < W * 6; o += 6) {
					const cs = Math.cos(welle[o] * x + welle[o + 1] * y + welle[o + 4] + welle[o + 5] * ts);
					fu += welle[o + 2] * cs;
					fv += welle[o + 3] * cs;
				}
			};
			// ein Wert des Rasters, außerhalb 0
			const wert = (F, c, r) => (c >= 0 && r >= 0 && c < C && r < R ? F[r * C + c] : 0);
			// Ein Schritt (dt Sekunden, ts: Zeit): das Licht fließt mit der
			// Strömung (jede Zelle holt sich, was gerade von stromaufwärts
			// kommt, dazu eine Korrektur, MacCormack, damit die Spuren dabei
			// nicht verschwimmen; nie heller oder dunkler als das, woraus sie
			// entsteht) und verglimmt. Gibt zurück, ob noch Licht da ist
			const fliessen = (dt, ts) => {
				// welche Blöcke: die mit Licht und ihre Nachbarn (in einem
				// Schritt fließt es höchstens ein, zwei Zellen weit)
				let n = 0;
				for (let br = 0; br < BR; br++) {
					for (let bc = 0; bc < BC; bc++) {
						let x = 0;
						for (let j = Math.max(0, br - 1); j <= Math.min(BR - 1, br + 1); j++) {
							for (let i = Math.max(0, bc - 1); i <= Math.min(BC - 1, bc + 1); i++) x |= aktiv[j * BC + i];
						}
						rechnen[br * BC + bc] = x;
						n += x;
					}
				}
				if (!n) return false;
				// die Strömung an den groben Punkten, in Zellen je Schritt
				const q = dt / zelle;
				gu.fill(0);
				gv.fill(0);
				for (let w = 0, o = 0; w < W; w++, o += 6) {
					const ky = welle[o + 1], ph = welle[o + 4] + welle[o + 5] * ts, bx = welle[o + 2] * q, by = welle[o + 3] * q;
					for (let gy = 0, i = 0; gy < GR; gy++) {
						const e = ky * (4 * gy + 0.5) * zelle + ph, rc = Math.cos(e), rs = Math.sin(e);
						for (let g = w * GC, ende = g + GC; g < ende; g++, i++) {
							const cs = spC[g] * rc - spS[g] * rs;
							gu[i] += bx * cs;
							gv[i] += by * cs;
						}
					}
				}
				// 1: die Strömung je Zelle, und welches Licht von dort kommt
				for (let b = 0; b < BC * BR; b++) {
					if (!rechnen[b]) continue;
					const ra = Math.floor(b / BC) * B, ca = (b % BC) * B, rz = Math.min(R, ra + B), cz = Math.min(C, ca + B);
					for (let r = ra; r < rz; r++) {
						for (let c = ca; c < cz; c++) {
							const i = r * C + c;
							const g = (r >> 2) * GC + (c >> 2), hx = (c & 3) * 0.25, hy = (r & 3) * 0.25;
							const u = (gu[g] + (gu[g + 1] - gu[g]) * hx) * (1 - hy) + (gu[g + GC] + (gu[g + GC + 1] - gu[g + GC]) * hx) * hy;
							const v = (gv[g] + (gv[g + 1] - gv[g]) * hx) * (1 - hy) + (gv[g + GC] + (gv[g + GC + 1] - gv[g + GC]) * hx) * hy;
							sx[i] = u;
							sy[i] = v;
							const x = c - u, y = r - v;
							const c0 = Math.floor(x), r0 = Math.floor(y), fx = x - c0, fy = y - r0;
							let a1, b1, d1, e1;
							if (c0 >= 0 && r0 >= 0 && c0 < C - 1 && r0 < R - 1) {
								const j = r0 * C + c0;
								a1 = licht[j];
								b1 = licht[j + 1];
								d1 = licht[j + C];
								e1 = licht[j + C + 1];
							} else {
								a1 = wert(licht, c0, r0);
								b1 = wert(licht, c0 + 1, r0);
								d1 = wert(licht, c0, r0 + 1);
								e1 = wert(licht, c0 + 1, r0 + 1);
							}
							dach[i] = (a1 + (b1 - a1) * fx) * (1 - fy) + (d1 + (e1 - d1) * fx) * fy;
							let lo = a1 < b1 ? a1 : b1, hi = a1 < b1 ? b1 : a1;
							if (d1 < lo) lo = d1;
							else if (d1 > hi) hi = d1;
							if (e1 < lo) lo = e1;
							else if (e1 > hi) hi = e1;
							unten[i] = lo;
							oben[i] = hi;
						}
					}
				}
				// 2: die Korrektur, und welche Blöcke danach noch Licht haben
				const ab = Math.exp(-dt / 1.6);
				let voll = false;
				for (let b = 0; b < BC * BR; b++) {
					if (!rechnen[b]) continue;
					const ra = Math.floor(b / BC) * B, ca = (b % BC) * B, rz = Math.min(R, ra + B), cz = Math.min(C, ca + B);
					let max = 0;
					for (let r = ra; r < rz; r++) {
						for (let c = ca; c < cz; c++) {
							const i = r * C + c;
							const x = c + sx[i], y = r + sy[i];
							const c0 = Math.floor(x), r0 = Math.floor(y), fx = x - c0, fy = y - r0;
							let a1, b1, d1, e1;
							if (c0 >= 0 && r0 >= 0 && c0 < C - 1 && r0 < R - 1) {
								const j = r0 * C + c0;
								a1 = dach[j];
								b1 = dach[j + 1];
								d1 = dach[j + C];
								e1 = dach[j + C + 1];
							} else {
								a1 = wert(dach, c0, r0);
								b1 = wert(dach, c0 + 1, r0);
								d1 = wert(dach, c0, r0 + 1);
								e1 = wert(dach, c0 + 1, r0 + 1);
							}
							let v = dach[i] + 0.5 * (licht[i] - ((a1 + (b1 - a1) * fx) * (1 - fy) + (d1 + (e1 - d1) * fx) * fy));
							if (v < unten[i]) v = unten[i];
							else if (v > oben[i]) v = oben[i];
							v *= ab;
							licht[i] = v;
							stufen[i] = v * 127.5;
							if (v > max) max = v;
						}
					}
					// was so schwach ist, dass man es nicht mehr sieht, ist weg
					aktiv[b] = max > 0.1 ? 1 : 0;
					if (aktiv[b]) voll = true;
					else if (max > 0) {
						for (let r = ra; r < rz; r++) {
							licht.fill(0, r * C + ca, r * C + cz);
							stufen.fill(0, r * C + ca, r * C + cz);
						}
					}
				}
				return voll;
			};
			// ein Stück Pinselstrich von (x0, y0) nach (x1, y1), CSS-Pixel:
			// Licht quer zum Strich weich verteilt (b: wie breit), so hell wie
			// h; wo schon mehr Licht ist, bleibt es
			const strich = (x0, y0, x1, y1, b, h) => {
				const m = 3 * b;
				const c0 = Math.max(0, Math.floor((Math.min(x0, x1) - m) / zelle)), c1 = Math.min(C - 1, Math.floor((Math.max(x0, x1) + m) / zelle));
				const r0 = Math.max(0, Math.floor((Math.min(y0, y1) - m) / zelle)), r1 = Math.min(R - 1, Math.floor((Math.max(y0, y1) + m) / zelle));
				const dx = x1 - x0, dy = y1 - y0, ll = dx * dx + dy * dy || 1e-9, k2 = 1 / (2 * b * b);
				for (let r = r0; r <= r1; r++) {
					for (let c = c0; c <= c1; c++) {
						const px = (c + 0.5) * zelle - x0, py = (r + 0.5) * zelle - y0;
						const t = Math.min(1, Math.max(0, (px * dx + py * dy) / ll));
						const qx = px - t * dx, qy = py - t * dy;
						const v = h * Math.exp(-(qx * qx + qy * qy) * k2);
						const i = r * C + c;
						if (v > licht[i]) {
							licht[i] = v;
							stufen[i] = v * 127.5;
						}
					}
				}
				for (let br = Math.floor(r0 / B); br <= Math.floor(r1 / B); br++) {
					for (let bc = Math.floor(c0 / B); bc <= Math.floor(c1 / B); bc++) aktiv[br * BC + bc] = 1;
				}
			};
			// Drei Pinsel, einer je Stimme (st: tief, mittel, hoch): wo er ist,
			// wohin er zeigt (w), wie stark er sich dabei dreht (je Sekunde: am
			// Anfang des Strichs dreh, am Ende dreh2, dazwischen gleitend; so
			// werden es keine Kreisbögen, sondern Kurven, die sich wenden oder
			// einrollen), wie viel Strich noch fehlt (rest, von lang; CSS-Pixel),
			// wie schnell er zieht (tempo), wie breit (b) und hell (h), wann er
			// zuletzt angesetzt hat. Zwischen den Tönen treibt er mit der
			// Strömung, wie das Ende seiner Spur
			const pinsel = [0, 1, 2].map((st) => ({ st, x: 0, y: 0, w: 0, dreh: 0, dreh2: 0, rest: 0, lang: 1, tempo: 0, b: 6, h: 0, zuletzt: -99 }));
			// neu ansetzen, irgendwo in der Höhe der Stimme (tief eher unten,
			// hoch eher oben)
			const ansetzen = (p) => {
				p.x = L.width * (0.12 + 0.76 * Math.random());
				p.y = L.height * Math.min(0.9, Math.max(0.1, 0.75 - 0.25 * p.st + (Math.random() - 0.5) * 0.45));
				p.w = Math.random() * 2 * Math.PI;
			};
			// Ein Anschlag (Lage k, wie laut: v, um wie viel lauter als im
			// Mittel: r): die Stimme zieht ihre Spur weiter, etwas abgewinkelt;
			// nach einer Pause oder außerhalb des Bildschirms setzt sie neu
			// an. Laute Töne ziehen längere, hellere Striche, tiefe breitere
			// und langsamere, hohe schmalere und kürzere
			const anschlagen = (p, k, v, r, ts) => {
				const n = Math.min(1, Math.max(0, (v - P10[k]) / (P90[k] - P10[k])));
				const q = k / (K - 1); // 0 tief, 1 hoch
				if (ts - p.zuletzt > 2.5 || p.x < 0 || p.y < 0 || p.x > L.width || p.y > L.height) ansetzen(p);
				else p.w += (Math.random() - 0.5) * 1.4;
				p.zuletzt = ts;
				p.lang = p.rest = (40 + 140 * n) * (1.15 - 0.45 * q) * sk;
				p.tempo = p.lang / (0.16 + 0.14 * (1 - q));
				p.dreh = (Math.random() - 0.5) * 9;
				p.dreh2 = (Math.random() - 0.5) * 12;
				p.b = Math.max(0.7 * zelle, (8 - 3 * q) * (0.85 + 0.3 * n) * sk);
				p.h = Math.min(2, Math.max(0.8, 0.9 + n + 1.5 * (r - 0.1)));
			};
			// die Pinsel ziehen weiter; gibt zurück, ob einer gezogen hat
			const pinseln = (dt, ts) => {
				let gezogen = false;
				const rand = 0.12 * Math.min(L.width, L.height);
				for (const p of pinsel) {
					fluss(p.x, p.y, ts);
					if (p.rest <= 0) {
						p.x += fu * dt;
						p.y += fv * dt;
						continue;
					}
					// nah am Rand: zur Mitte hin drehen
					const nah = 1 - Math.min(p.x, L.width - p.x, p.y, L.height - p.y) / rand;
					if (nah > 0) {
						const d = Math.atan2(L.height / 2 - p.y, L.width / 2 - p.x) - p.w;
						p.w += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, nah * 8 * dt);
					}
					p.w += (p.dreh2 + (p.dreh - p.dreh2) * (p.rest / p.lang)) * dt;
					const weg = Math.min(p.rest, p.tempo * dt);
					const x1 = p.x + Math.cos(p.w) * weg + fu * dt, y1 = p.y + Math.sin(p.w) * weg + fv * dt;
					// zum Ende des Strichs hin schwächer, wie der Ton
					strich(p.x, p.y, x1, y1, p.b, p.h * (0.5 + 0.5 * (p.rest / p.lang)));
					p.x = x1;
					p.y = y1;
					p.rest -= weg;
					gezogen = true;
				}
				return gezogen;
			};
			// Hören, je Schritt (höchstens 60-mal in der Sekunde, so wurde es
			// an den Stücken eingestellt). Je Lage ein Anschlag, wenn sie
			// deutlich lauter ist als eben noch und als im Mittel der letzten
			// Augenblicke, hörbar, und nicht gerade erst angeschlagen hat; je
			// Stimme zählt der stärkste. hoerbar (geglättet, 0 bis 1): ob
			// überhaupt Musik zu hören ist (die mittleren Lagen); ohne sie
			// verlöscht alles
			const lage = LAGEN.map(() => ({ m: 0, vor: 0, zuletzt: -9 }));
			const staerkste = [null, null, null];
			let hoerbar = 0;
			const hoeren = (dt, ts) => {
				an.getByteFrequencyData(bins);
				staerkste.fill(null);
				let mitte = 0;
				for (let k = 0; k < K; k++) {
					const [von, bis] = LAGEN[k];
					let s = 0, m = 0;
					for (let i = von; i < bis; i++) {
						s += bins[i];
						if (bins[i] > m) m = bins[i];
					}
					if (k >= 1 && k <= 4) mitte += s / ((bis - von) * 255);
					const z = lage[k], v = m / 255;
					if (v - z.m > 0.1 && v - z.vor > 0.03 && ts - z.zuletzt > 0.12 && v > 0.2) {
						z.zuletzt = ts;
						const st = k < 3 ? 0 : k < 6 ? 1 : 2;
						if (!staerkste[st] || v - z.m > staerkste[st][2]) staerkste[st] = [k, v, v - z.m];
					}
					z.m += (v - z.m) * (1 - Math.exp(-dt / 0.6));
					z.vor = v;
				}
				staerkste.forEach((x, st) => x && anschlagen(pinsel[st], x[0], x[1], x[2], ts));
				const x = Math.min(1, Math.max(0, (mitte / 4 - 0.12) / 0.2));
				hoerbar += (x * x * (3 - 2 * x) - hoerbar) * (1 - Math.exp(-dt / 0.3));
			};
			// läuft, solange das Visual zu sehen ist; höchstens 60 Schritte in
			// der Sekunde (auch auf Bildschirmen mit 120 Hz), dazwischen bleibt
			// das letzte Bild stehen. voll: ob irgendwo noch Licht ist (sonst
			// muss nichts fließen)
			let laeuft = false, gemessen = 0, voll = false;
			const bild = (t) => {
				if (!laeuft) return;
				requestAnimationFrame(bild);
				if (glWeg) return;
				if (passen() || neu) {
					verstreuen();
					raster();
					stroemung();
					for (const p of pinsel) {
						p.rest = 0;
						p.zuletzt = -99;
					}
					voll = false;
					neu = false;
				}
				if (t - gemessen < 15) return;
				const dt = gemessen ? Math.min(0.05, (t - gemessen) / 1000) : 1 / 60;
				gemessen = t;
				const ts = t / 1000;
				hoeren(dt, ts);
				if (voll) voll = fliessen(dt, ts);
				if (pinseln(dt, ts)) voll = true;
				gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, C, R, gl.LUMINANCE, gl.UNSIGNED_BYTE, stufenBild);
				gl.uniform1f(uPegel, hoerbar);
				gl.uniform1f(uGrund, 0.06 * hoerbar);
				gl.clear(gl.COLOR_BUFFER_BIT);
				if (anzahl) gl.drawArrays(gl.POINTS, 0, anzahl);
			};
			// die Seite geht: Schleife aus, Grafikkontext frei
			signal.addEventListener("abort", () => {
				laeuft = false;
				gl.getExtension("WEBGL_lose_context")?.loseContext();
			});
			let stopT = 0;
			viz = {
				start() {
					clearTimeout(stopT);
					if (laeuft) return;
					// beginnt dunkel, mit neu verstreuten Punkten und neuer Strömung
					for (const z of lage) Object.assign(z, { m: 0, vor: 0, zuletzt: -9 });
					hoerbar = 0;
					gemessen = 0;
					neu = true;
					laeuft = true;
					requestAnimationFrame(bild);
				},
				// zeichnet weiter, bis es ganz ausgeblendet ist (styles.css: 0,45 s)
				stop() {
					clearTimeout(stopT);
					stopT = setTimeout(() => (laeuft = false), 600);
				},
			};
		}
		// Hinweg (styles.css): die Liste blendet aus, das Schwarz breitet sich
		// aus der Zeile aus und im selben Zug fährt der Titel auseinander
		// (beide 1,6 s, gleiche Kurve; zurück schneller, 0,9 s): der Name nach
		// links oben, das Datum in Klammern nach rechts unten. Nach EINFAHRT,
		// wenn das Schwarz (fast) steht, blendet das Visual ein (1,2 s)
		const EINFAHRT = 1100;
		const AUFGEHEN = 1600;
		let moveTimer = 0;
		// Scrollposition beim Losspielen (solange kann man nicht scrollen)
		let scrollVorher = 0;
		const springe = (top) => {
			if (lenis) lenis.scrollTo(top, { immediate: true, force: true });
			else window.scrollTo({ top, behavior: "instant" });
		};
		// iPhone-Safari 26 (statusleiste): feste Flächen zeichnet es nicht
		// unter Status- und Adressleiste. Im Hörmodus liegen Schwarz und
		// Visual dort deshalb in der Seite, vom oberen bis zum unteren Rand
		// des Bildschirms (styles.css, html.hoer-voll; gescrollt wird
		// solange nicht): ihr oberer Rand um die Statusleiste über dem
		// Fenster. Steht die Seite dafür zu weit oben, bekommt sie oben
		// einen Rand und steht um ihn weiter gescrollt (html.hoer-rand, wie
		// beim Ladebild); beides fällt weg, wenn sich das Schwarz ganz
		// zurückgezogen hat. voll: { sb, h, rand } solange an
		let voll = null;
		const vollAus = () => {
			if (!voll) return;
			const root = document.documentElement;
			root.classList.remove("hoer-voll");
			if (voll.rand) {
				root.classList.remove("hoer-rand");
				springe(Math.max(0, scrollY - voll.rand));
			}
			voll = null;
		};
		const vollAn = () => {
			const l = statusleiste?.();
			if (!l?.hoch || !l.sb) return vollAus();
			const root = document.documentElement;
			voll ??= { sb: l.sb, h: l.h + 12, rand: 0 };
			Object.assign(voll, { sb: l.sb, h: l.h + 12 });
			root.style.setProperty("--voll-sb", `${l.sb}px`);
			root.style.setProperty("--voll-h", `${voll.h}px`);
			if (!voll.rand && scrollY < l.sb) {
				voll.rand = l.sb;
				root.classList.add("hoer-rand");
				springe(scrollY + voll.rand);
			}
			root.style.setProperty("--hoer-oben", `${Math.max(0, scrollY - l.sb)}px`);
			root.classList.add("hoer-voll");
		};
		// das Schwarz und das Visual: wie weit ihr oberer Rand über dem
		// Fenster liegt (G), und wie hoch sie sind (H)
		const flaeche = () => (voll ? { G: voll.sb, H: voll.h } : { G: 0, H: innerHeight });

		// Das Schwarz (styles.css, .hoer-grund): eine Fläche über der Liste,
		// unter dem Visual und der laufenden Zeile. Sie beginnt genau auf der
		// Fläche der Zeile (so weit sie beim Darüberfahren schwarz wird) und
		// streckt sich über den ganzen Bildschirm; zurück staucht sie sich
		// wieder auf die Zeile an ihrem Platz und verblasst mit ihr
		const grund = document.createElement("div");
		grund.className = "hoer-grund";
		grund.setAttribute("aria-hidden", "true");
		const vizBox = document.getElementById("viz");
		if (vizBox) vizBox.before(grund);
		else document.body.prepend(grund);
		let grundT = 0;
		// die Fläche der Zeile als Stauchung des ganzen Bildschirms (Faktor
		// und Drehpunkt); amPlatz: wo sie ohne Verschiebung steht
		const aufZeile = (li, amPlatz) => {
			const b = btnOf(li);
			let oben = -scrollY;
			if (amPlatz) for (let el = b; el; el = el.offsetParent) oben += el.offsetTop;
			else oben = b.getBoundingClientRect().top;
			const { G, H } = flaeche();
			oben += G;
			const s = Math.min(1, b.offsetHeight / H);
			const o = s < 1 ? oben / (1 - s) : 0;
			grund.style.transformOrigin = `0 ${o.toFixed(1)}px`;
			grund.style.transform = `scaleY(${s.toFixed(5)})`;
		};
		// das Visual reicht beim Zusammenziehen nur so weit wie das Schwarz:
		// an dessen Rändern abgeschnitten, mit gleicher Dauer und Kurve
		// (styles.css, #viz), so fällt kein Punkt auf die helle Liste
		const vizZu = (li) => {
			if (!vizBox) return;
			const b = btnOf(li);
			const { G, H } = flaeche();
			let oben = G - scrollY;
			for (let el = b; el; el = el.offsetParent) oben += el.offsetTop;
			const unten = H - oben - b.offsetHeight;
			// vom vollen Rahmen aus (von keinem Zuschnitt dorthin springt es,
			// ohne Übergang); sonst ist das Visual nie zugeschnitten
			vizBox.style.clipPath = "inset(0px 0px 0px 0px)";
			void vizBox.offsetWidth;
			vizBox.style.clipPath = `inset(${Math.max(0, oben).toFixed(1)}px 0px ${Math.max(0, unten).toFixed(1)}px 0px)`;
		};
		const vizFrei = () => {
			if (vizBox) vizBox.style.clipPath = "";
		};
		// die Zeile, die weiß auf dem Schwarz steht (nur eine)
		const weiss = (li) => {
			for (const z of trackList) if (z !== li) z.classList.remove("auf-schwarz", "verblasst");
			if (li) li.classList.add("auf-schwarz");
		};
		// Safari färbt seine Leisten nach dem Hintergrund der Seite (ab
		// Safari 26) oder nach theme-color: schwarz, sobald das Schwarz oben
		// ankommt (es ist fertig gestreckt), wieder hell, sobald es sich
		// zusammenzieht
		const leisteMeta = document.createElement("meta");
		leisteMeta.name = "theme-color";
		let leisteT = 0;
		const leiste = (an) => {
			clearTimeout(leisteT);
			const farbe = an ? getComputedStyle(document.documentElement).getPropertyValue("--black").trim() : "";
			document.documentElement.style.backgroundColor = farbe;
			document.body.style.backgroundColor = farbe;
			if (!an) return leisteMeta.remove();
			leisteMeta.content = farbe;
			document.head.append(leisteMeta);
		};
		const grundAuf = (li) => {
			clearTimeout(grundT);
			vizFrei();
			weiss(li);
			leisteT = setTimeout(() => leiste(true), reduceMotion ? 400 : AUFGEHEN);
			// ohne Bewegung blendet das Schwarz nur ein
			if (reduceMotion) {
				grund.style.transition = "";
				return grund.classList.add("an");
			}
			grund.style.transition = "none";
			aufZeile(li);
			grund.classList.add("an");
			void grund.offsetWidth; // den Anfang festhalten, dann strecken
			grund.style.transition = "";
			grund.style.transform = "";
		};
		const grundZu = (li) => {
			clearTimeout(grundT);
			leiste(false);
			if (!grund.classList.contains("an")) return weiss(null);
			const verblassen = () => {
				grund.classList.remove("an");
				if (li) {
					li.classList.remove("auf-schwarz");
					li.classList.add("verblasst");
				}
				grundT = setTimeout(() => {
					weiss(null);
					grund.style.transition = "none";
					grund.style.transform = "";
					vizFrei();
					vollAus();
				}, 500);
			};
			if (!li || reduceMotion) return verblassen();
			// das Schwarz zieht sich zusammen, im selben Zug, in dem Name und
			// Datum zurück in die Zeile fahren (beide 0,9 s, gleiche Kurve);
			// das Visual geht mit und blendet dabei aus
			aufZeile(li, true);
			vizZu(li);
			grundT = setTimeout(verblassen, 900);
		};
		// gleich weg, ohne sich zusammenzuziehen (die Seite geht)
		const grundWeg = () => {
			clearTimeout(grundT);
			vizFrei();
			leiste(false);
			grund.classList.remove("an");
			grund.style.transition = "none";
			grund.style.transform = "";
			weiss(null);
			vollAus();
		};

		// Hörmodus: der Name fährt nach links oben (die Oberkante der
		// Schrift auf Höhe des Kreuzes), das Datum in Klammern nach rechts
		// unten, mit der roten Linie darunter am unteren Rand. Gemessen ohne
		// die Verschiebung (offsetTop), so stört ein laufender Übergang nicht
		const seitenOben = (el) => {
			let y = -scrollY;
			for (let e = el; e; e = e.offsetParent) y += e.offsetTop;
			return y;
		};
		// wie weit die Schrift unter der Oberkante ihrer Zeile beginnt
		let mass = null;
		const kopfLuft = (el) => {
			const cs = getComputedStyle(el);
			mass ??= document.createElement("canvas").getContext("2d");
			mass.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
			const m = mass.measureText(el.textContent.trim());
			if (!m.fontBoundingBoxAscent) return 0;
			const zeile = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize);
			return (zeile - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent - m.actualBoundingBoxAscent;
		};
		const teile = (li) => [li.querySelector(".t-title"), li.querySelector(".t-datum"), li.querySelector(".t-bar")];
		// Name und Datum werden dabei kleiner, im selben Zug: am Desktop auf
		// die Hälfte, am Handy (dort ist die Schrift ohnehin kleiner, und man
		// tippt auf sie, um anzuhalten) auf sieben Zehntel; jedes bleibt an
		// seiner Ecke (styles.css: der Name links oben, das Datum rechts unten
		// verankert), die Linie bleibt, wie sie ist
		const desktop = matchMedia("(pointer: fine)");
		const auseinander = (li, sofort) => {
			const [titel, datum, linie] = teile(li);
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
			const rand = parseFloat(getComputedStyle(kreuz).right);
			const k = kreuz.getBoundingClientRect();
			const f = desktop.matches ? 0.5 : 0.7;
			// das Kreuz: 16 px mittig in seinem Knopf, 0,1rem tiefer
			const hoch = k.top + (k.height - 16) / 2 + 0.1 * rem - seitenOben(titel) - kopfLuft(titel) * f;
			// die Linie steht 0,5rem unter der Zeile
			const tief = innerHeight - rand - (seitenOben(li) + li.offsetHeight + 0.5 * rem);
			for (const [el, dy, s] of [[titel, hoch, f], [datum, tief, f], [linie, tief, 1]]) {
				if (!el) continue;
				if (sofort) el.style.transition = "none";
				el.style.transform = `translateY(${Math.round(dy)}px)` + (s !== 1 ? ` scale(${s})` : "");
				if (sofort) {
					void el.offsetWidth;
					el.style.transition = "";
				}
			}
		};
		const zusammen = (li) => {
			for (const el of teile(li)) if (el) el.style.transform = "";
		};
		// Fenster ändert sich im Hörmodus: gleich an die neuen Ecken
		addEventListener("resize", () => {
			const li = document.querySelector(".track.current");
			if (!li || !document.body.classList.contains("listening")) return;
			if (voll) vollAn();
			auseinander(li, true);
		});

		const enterListening = (li) => {
			ensureViz();
			if (!document.body.classList.contains("listening")) scrollVorher = scrollY;
			// der Hinweg dauert länger als der Rückweg (styles.css): vor allem
			// anderen gesetzt, damit jede Bewegung schon seine Dauer hat
			document.body.classList.add("hoer-auf");
			// iPhone: bis unter die Leisten (vor dem Messen: kann scrollen)
			if (statusleiste) vollAn();
			// das Schwarz breitet sich von der Zeile aus (gemessen, solange sie
			// noch ganz an ihrem Platz steht), und gleichzeitig fährt der Titel
			// an die Ränder: so bleibt die weiße Schrift immer auf dem Schwarz
			grundAuf(li);
			auseinander(li);
			// nur eine Zeile ist die laufende (das Kreuz führt zu ihr zurück)
			for (const z of trackList) {
				if (z === li || !z.classList.contains("current")) continue;
				z.classList.remove("current");
				zusammen(z);
			}
			li.classList.add("current");
			document.body.classList.add("listening");
			if (lenis) lenis.stop();
			// Jukebox: das Visual kommt dazu, wenn das Schwarz steht
			clearTimeout(moveTimer);
			moveTimer = setTimeout(() => {
				document.body.classList.add("viz-in");
				viz && viz.start(li);
			}, EINFAHRT);
		};
		const exitListening = () => {
			clearTimeout(moveTimer);
			if (lenis) lenis.start();
			const cur = document.querySelector(".track.current");
			document.body.classList.remove("listening", "hoer-auf");
			document.body.classList.remove("viz-in");
			// unterwegs verrutscht (beim Klick): wieder an die alte Stelle (am
			// iPhone mit dem Rand oben, solange er noch da ist)
			const ziel = scrollVorher + (voll ? voll.rand : 0);
			if (Math.abs(scrollY - ziel) > 1) springe(ziel);
			// Name und Datum fahren zurück in ihre Zeile
			for (const li of trackList) {
				li.classList.remove("current");
				zusammen(li);
			}
			viz && viz.stop();
			// das Schwarz zieht sich in die Zeile zurück, an ihren Platz
			grundZu(cur);
		};
		// Kreuz rechts oben im Hörmodus (styles.css, .hoer-zu): zurück zur
		// Liste, die Musik läuft weiter, unten zeigt das Mini-Feld, was
		// spielt (dort hält sie an). Escape tut dasselbe. Den Fokus führt es
		// nur dorthin, wenn man mit der Tastatur kam (detail 0: Enter oder
		// Leertaste)
		const kreuz = document.createElement("button");
		kreuz.type = "button";
		kreuz.className = "hoer-zu";
		kreuz.setAttribute("aria-label", "Schließen, die Musik läuft weiter");
		document.body.append(kreuz);
		const hintergrund = (tastatur) => {
			// nichts läuft mehr (zwischen zwei Stücken): einfach zurück
			if (!musik.weiterhoeren()) return musik.aus();
			if (tastatur) musik.miniFokus();
		};
		kreuz.addEventListener("click", (e) => hintergrund(e.detail === 0));
		addEventListener("keydown", (e) => {
			if (e.key === "Escape" && document.body.classList.contains("listening")) hintergrund(true);
		});
		for (const li of trackList) {
			btnOf(li).addEventListener("click", () => {
				if (li.hasAttribute("data-bald")) bald(li);
				else musik.klick(li.dataset.src);
			});
		}

		// wohin gescrollt die Zeile mittig steht; null, wenn sie schon ganz
		// im Bild ist
		const mitteVon = (li) => {
			if (!li) return null;
			const r = btnOf(li).getBoundingClientRect();
			if (r.top >= 0 && r.bottom <= innerHeight) return null;
			let y = 0;
			for (let el = li; el; el = el.offsetParent) y += el.offsetTop;
			return Math.max(0, Math.round(y + li.offsetHeight / 2 - innerHeight / 2));
		};
		// was der Player von der Seite braucht
		const ansicht = {
			knopf: (src, z) => zeilen.has(src) && knopfText(zeilen.get(src), z),
			bald: (src) => zeilen.has(src) && bald(zeilen.get(src)),
			fortschritt: (src, p) => zeilen.get(src)?.style.setProperty("--p", p.toFixed(3) + "%"),
			abwaehlen(src) {
				const li = zeilen.get(src);
				if (!li) return;
				li.classList.remove("current");
				zusammen(li);
			},
			// Hörmodus an; gibt zurück, wann der Ton einsetzen soll (ms)
			rein(src) {
				const li = zeilen.get(src);
				if (!li) return 0;
				enterListening(li);
				return EINFAHRT + (viz ? 1200 : 900);
			},
			// sofort: ohne dass sich das Schwarz zusammenzieht
			raus(sofort) {
				exitListening();
				if (sofort) grundWeg();
			},
			// steht die Zeile nicht ganz im Bild: sofort so scrollen, dass sie
			// mittig steht (aus dem Mini-Feld, auch von einer anderen Seite)
			mitte(src) {
				const top = mitteVon(zeilen.get(src));
				if (top === null) return;
				if (lenis) lenis.scrollTo(top, { immediate: true, force: true });
				else window.scrollTo({ top, behavior: "instant" });
			},
			// Jukebox: die Liste gleitet zum nächsten Stück, wenn es nicht
			// ganz im Bild steht (null: wieder nach oben); gibt zurück, ob sie
			// gleitet
			hin(src) {
				const top = src ? mitteVon(zeilen.get(src)) : scrollY < 1 ? null : 0;
				if (top === null) return false;
				if (lenis) lenis.scrollTo(top, { duration: 1.6 });
				else window.scrollTo({ top, behavior: reduceMotion ? "instant" : "smooth" });
				return true;
			},
		};
		musik.anmelden(
			ansicht,
			[...trackList].map((li) => ({
				src: li.dataset.src,
				name: btnOf(li).getAttribute("aria-label").replace(/ abspielen$/, ""),
				titel: li.querySelector(".t-title").cloneNode(true),
				klammer: li.querySelector(".t-datum").cloneNode(true),
				bald: li.hasAttribute("data-bald"),
			}))
		);
		signal.addEventListener("abort", () => musik.abmelden(ansicht));
	}

	// Leichtes Lenis-Smooth-Scrolling; die Snap-Startseite bleibt nativ
	let lenis = null;
	if (window.Lenis && !reduceMotion && !document.querySelector("main.snap") && !document.querySelector(".shelf")) {
		lenis = new Lenis({ lerp: 0.14 });
		(function raf(t) {
			lenis.raf(t);
			requestAnimationFrame(raf);
		})(performance.now());
		signal.addEventListener("abort", () => lenis.destroy());
	}

	// Regal: das Rad setzt ein Ziel, das Regal gleitet sanft hin
	const shelf = document.querySelector(".shelf");
	if (shelf) {
		let target = shelf.scrollLeft, cur = target, raf = null;
		const step = () => {
			cur += (target - cur) * 0.14;
			if (Math.abs(target - cur) < 0.5) {
				cur = target;
				raf = null;
			} else {
				raf = requestAnimationFrame(step);
			}
			shelf.scrollLeft = cur;
		};
		shelf.addEventListener(
			"wheel",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				target += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
				target = Math.max(0, Math.min(shelf.scrollWidth - shelf.clientWidth, target));
				if (reduceMotion) {
					cur = target;
					shelf.scrollLeft = target;
				} else if (!raf) {
					raf = requestAnimationFrame(step);
				}
			},
			{ passive: false }
		);
		shelf.addEventListener("scroll", () => {
			if (!raf) cur = target = shelf.scrollLeft;
		});
	}

	// Rückweg zum Textemenü: die Bücher fahren von rechts herein
	const shelfReturn = document.querySelector(".shelf-return");
	if (shelfReturn) {
		shelfReturn.addEventListener("click", () => {
			if (reduceMotion) {
				wechsel.gehe(shelfReturn.dataset.href);
				return;
			}
			shelfReturn.classList.add("in");
			shelfReturn.addEventListener(
				"transitionend",
				() => wechsel.gehe(shelfReturn.dataset.href),
				{ once: true }
			);
		});
	}

	// Hochformat fürs Handy: Videos mit Hochformat-Fassung (data-portrait,
	// data-portrait-poster) zeigen diese, solange der Bildschirm hochkant
	// steht; dreht man das Gerät, wechseln sie. Läuft vor dem Karussell,
	// damit dessen Kopien gleich die richtige Fassung übernehmen
	const portraitMQ = matchMedia("(orientation: portrait)");
	const applyOrientation = (initial) => {
		for (const v of document.querySelectorAll("video[data-portrait]")) {
			if (!v.dataset.landscape) {
				v.dataset.landscape = v.getAttribute("src");
				v.dataset.landscapePoster = v.dataset.poster || "";
			}
			const hoch = portraitMQ.matches;
			const want = hoch ? v.dataset.portrait : v.dataset.landscape;
			if (v.getAttribute("src") === want) continue;
			const wasPlaying = !v.paused;
			v.dataset.poster = hoch ? v.dataset.portraitPoster : v.dataset.landscapePoster;
			v.src = want;
			if (initial) continue;
			// schon angefangen: neues Standbild für den Effekt, neu laden
			if (v.hasAttribute("poster")) {
				v.poster = v.dataset.poster;
				v.dispatchEvent(new Event("posterset"));
			}
			if (v.preload !== "none") v.load();
			if (wasPlaying) v.play().catch(() => {});
		}
	};
	applyOrientation(true);
	portraitMQ.addEventListener("change", () => applyOrientation(false), { signal });

	// Startpunkt: ein Video kann später als beim ersten Bild anfangen
	// (data-start, für die Hochformat-Fassung data-portrait-start, in
	// Sekunden). Dorthin springt es, sobald es geladen wird, und dorthin geht
	// es zurück, wenn es wieder von vorn beginnt; sein Poster zeigt das Bild
	// an dieser Stelle. Die Schleife am Ende läuft über das ganze Video
	const startOf = (v) => Number(v.getAttribute("src") === v.dataset.portrait ? v.dataset.portraitStart : v.dataset.start) || 0;
	// (noch nicht geladen zählt als am Start: es springt beim Laden hin)
	const amStart = (v) => !v.readyState || Math.abs(v.currentTime - startOf(v)) < 0.01;
	const zumStart = (v) => {
		if (!amStart(v)) v.currentTime = startOf(v);
	};
	document.addEventListener(
		"loadedmetadata",
		(e) => {
			if (e.target.tagName === "VIDEO" && startOf(e.target)) zumStart(e.target);
		},
		{ capture: true, signal }
	);

	// Safari bei sehr großen Fenstern: Grafikebenen über 2048 Punkte (iPhone
	// und iPad: 1280) zerlegt es in Kacheln und malt bei einer Fahrt vorab nur
	// die Kacheln der ersten 100 ms — der Rest kam zu spät, vom hereinfahrenden
	// Projekt war nur ein Streifen zu sehen. Dann liegen die großen Flächen
	// verkleinert in eigenen Ebenen (styles.css, html.lagen); --lage ist der
	// Faktor, um den sie wieder auf volle Größe gezogen werden. Bilder zeigt
	// dann ganz die Effekt-Leinwand (siehe Linse), das Original bleibt
	// unsichtbar — es bestimmt nur weiter den Bildausschnitt
	(() => {
		const teile = document.querySelectorAll(".slider, .work-frame");
		if (!teile.length || navigator.vendor !== "Apple Computer, Inc.") return;
		// mit etwas Abstand zur Grenze (Bruchteile von Punkten zählen mit)
		const grenze = navigator.maxTouchPoints > 0 ? 1000 : 2000;
		const root = document.documentElement;
		const messen = () => {
			// der Bildrahmen kann größer sein als das Projekt (Videos 16:9)
			let m = 0;
			for (const el of teile) m = Math.max(m, el.clientWidth, el.clientHeight);
			const s = m / grenze;
			if (s > 1) root.style.setProperty("--lage", String(Math.ceil(s * 1000) / 1000));
			if (s > 1 === root.classList.contains("lagen")) return;
			root.classList.toggle("lagen", s > 1);
			dispatchEvent(new Event("lagenwechsel"));
		};
		messen();
		if (window.ResizeObserver) {
			const ro = new ResizeObserver(messen);
			for (const el of teile) ro.observe(el);
		} else addEventListener("resize", messen);
	})();

	// Galerie-Karussell: endlos in beide Richtungen, per Klonen an
	// beiden Enden ohne Rücklauf-Sprung; Videos spielen nur sichtbar
	for (const sl of document.querySelectorAll(".slider")) {
		const slides = sl.querySelector(".slides");
		const real = [...slides.children];
		const n = real.length;
		if (n > 1) {
			const first = real[0].cloneNode(true);
			const last = real[n - 1].cloneNode(true);
			// die Kopien kennen ihr Original (der Linseneffekt übernimmt dessen Bild)
			first.cloneOf = real[0];
			last.cloneOf = real[n - 1];
			for (const c of [first, last]) {
				c.removeAttribute("data-film");
				c.dataset.clone = "";
				for (const v of c.querySelectorAll("video")) v.removeAttribute("autoplay");
			}
			slides.appendChild(first);
			slides.insertBefore(last, slides.firstChild);
		}
		let i = n > 1 ? 1 : 0;
		// Die Bilder liegen übereinander (styles.css), zu sehen ist Bild i.
		// Beim Blättern fahren nur das alte und das neue Bild, jedes als eigene
		// Animation auf der Grafikeinheit: so bereitet auch Safari das kommende
		// Bild ganz vor, statt es beim Hereinfahren erst stückweise zu malen
		const SLIDE_DAUER = 700;
		const SLIDE_KURVE = "cubic-bezier(0.33, 1, 0.36, 1)";
		const figs = () => slides.children;
		const breite = () => slides.clientWidth || 1;
		// Lage eines Bildes (px), wie sie gerade am Element steht (beim Wischen)
		const lage = (f) => Number(/translateX\((-?[\d.]+)px\)/.exec(f?.style.transform || "")?.[1]) || 0;
		let fahrten = [];
		const stopp = () => {
			for (const a of fahrten) a.cancel();
			fahrten = [];
		};
		// ohne Animation: nur Bild i zu sehen, alle an ihrem Platz
		const set = () => {
			stopp();
			[...figs()].forEach((f, k) => {
				f.classList.toggle("ist-da", k === i);
				f.classList.remove("faehrt");
				f.style.transform = "";
			});
		};
		set();
		// Bilder von einer Lage zur anderen fahren lassen ([Bild, von, bis] in px)
		const fahre = (paare, fertig) => {
			stopp();
			let offen = paare.length;
			for (const [f, von, bis] of paare) {
				f.classList.add("faehrt");
				f.style.transform = `translateX(${bis}px)`;
				const a = f.animate([{ transform: `translateX(${von}px)` }, { transform: `translateX(${bis}px)` }], {
					duration: SLIDE_DAUER,
					easing: SLIDE_KURVE,
				});
				fahrten.push(a);
				a.onfinish = () => {
					if (--offen === 0) fertig();
				};
			}
		};
		// "Film anschauen" sitzt in der Titelzeile und zeigt sich nur,
		// solange das Bild mit dem Film steht
		const film = sl.closest(".hero")?.querySelector(".film-btn");
		const showFilm = (on) => {
			if (!film) return;
			const f = slides.children[i];
			const yes = on && f.hasAttribute("data-film");
			film.classList.toggle("on", yes);
			if (yes) film.figure = f;
		};
		showFilm(true);
		// im Projekt-Karussell läuft nur das Video des sichtbaren Projekts
		const hero = sl.closest(".hero");
		const sichtbar = () =>
			!hero ||
			!hero.parentElement.classList.contains("deck") ||
			hero.classList.contains("is-current") ||
			hero.classList.contains("is-moving");
		// beim ersten Laden wartet das Video, bis sein Standbild steht
		const wartet = () => !!hero?.parentElement.classList.contains("hold");
		// Ladeanzeige (.laedt, styles.css): am sichtbaren Video, solange es
		// noch wartet oder abspielen soll, aber noch nicht genug Daten hat.
		// Lässt der Browser es nicht spielen (z. B. iOS-Stromsparmodus), bleibt
		// es pausiert, und es dreht sich nichts
		const lade = () => {
			const an = sichtbar();
			const halt = wartet();
			[...slides.children].forEach((f, k) => {
				const v = f.querySelector("video");
				if (!v) return;
				const soll = an && k === i && !f.hasAttribute("data-clone");
				const laedt = soll && !v.error && (halt || (!v.paused && v.readyState < 3));
				f.querySelector(".work-frame")?.classList.toggle("laedt", laedt);
			});
		};
		for (const f of real) {
			const v = f.querySelector("video");
			if (!v) continue;
			for (const t of ["play", "playing", "waiting", "pause", "canplay", "loadstart", "emptied", "error"]) {
				v.addEventListener(t, lade);
			}
		}
		const syncVideos = () => {
			const live = sichtbar() && !wartet();
			[...slides.children].forEach((f, k) => {
				const v = f.querySelector("video");
				// spielt gerade unterm Ladebild an (Vorlauf, Projekt-Karussell)
				if (!v || v.vorlauf) return;
				if (live && k === i && !f.hasAttribute("data-clone")) v.play().catch(() => {});
				else v.pause();
			});
			lade();
		};
		sl.syncVideos = syncVideos;
		sl.activeFigure = () => slides.children[i];
		// Videos starten immer von vorn, wenn man wieder hinkommt: was nicht
		// zu sehen ist, springt auf den Anfang, und der Effekt zeigt wieder
		// das erste Bild (aus dem Poster) — so fährt es nahtlos herein
		const rewind = (keep) => {
			[...slides.children].forEach((f, k) => {
				if (k === keep || f.hasAttribute("data-clone")) return;
				const v = f.querySelector("video");
				const fr = f.querySelector(".work-frame");
				if (!v || v.vorlauf || (amStart(v) && !fr?.live)) return;
				v.pause();
				zumStart(v);
				if (fr) {
					fr.live = 0;
					fr.redraw?.();
				}
			});
		};
		sl.rewind = () => rewind(-1);
		let busy = false;
		let settleT = 0;
		const settle = () => {
			clearTimeout(settleT);
			if (!busy) return;
			busy = false;
			// über die Kopie am Ende hinaus: ins Original springen (sieht gleich aus)
			if (i === 0) i = n;
			else if (i === n + 1) i = 1;
			set();
			syncVideos();
			rewind(i);
			showFilm(true);
			sl.dispatchEvent(new Event("slidechange", { bubbles: true }));
		};
		const go = (d) => {
			if (n < 2) return;
			if (reduceMotion) {
				i = ((i - 1 + d + n) % n) + 1;
				set();
				syncVideos();
				rewind(i);
				showFilm(true);
				sl.dispatchEvent(new Event("slidechange", { bubbles: true }));
				return;
			}
			if (busy) return;
			busy = true;
			// "Film anschauen" nur ausblenden, wenn das kommende Bild keinen Film
			// hat (Kopien zählen wie ihr Original) — sonst blinkt die Leiste
			const alt = figs()[i];
			const next = figs()[i + d];
			const nextFilm = next && (next.hasAttribute("data-film") || next.cloneOf?.hasAttribute("data-film"));
			if (!nextFilm) showFilm(false);
			else if (film) film.figure = next.cloneOf || next;
			// schon beim Losfahren melden, welches Bild kommt (Seitenfarbe)
			if (next) sl.dispatchEvent(new CustomEvent("slidestart", { bubbles: true, detail: next.cloneOf || next }));
			i += d;
			// das alte Bild fährt hinaus, das neue herein (beim Wischen von dort,
			// wo der Finger sie gelassen hat)
			const w = breite();
			fahre(
				[
					[alt, lage(alt), -d * w],
					[next, next.classList.contains("faehrt") ? lage(next) : d * w, 0],
				],
				settle
			);
			// Rückfall, falls das Ende nicht gemeldet wird (gedrosselter Tab)
			settleT = setTimeout(settle, SLIDE_DAUER + 100);
			// das kommende Video läuft schon beim Hereinschieben
			syncVideos();
		};
		// (Projekte mit nur einem Bild haben keine Pfeile)
		sl.querySelector(".prev")?.addEventListener("click", () => go(-1));
		sl.querySelector(".next")?.addEventListener("click", () => go(1));
		// Wischen (Finger und Trackpad, siehe Projekt-Karussell): das Bild
		// folgt dem Finger, das Nachbarbild kommt von der Seite mit, und beim
		// Loslassen fahren sie weiter oder zurück
		sl.step = go;
		sl.drag = (dx) => {
			if (n < 2 || busy || reduceMotion) return false;
			stopp();
			const w = breite();
			const x = Math.max(-w, Math.min(w, dx));
			figs()[i].style.transform = `translateX(${x}px)`;
			for (const [f, seite] of [
				[figs()[i - 1], -1],
				[figs()[i + 1], 1],
			]) {
				if (!f) continue;
				const zeigen = seite > 0 ? x < 0 : x > 0;
				f.classList.toggle("faehrt", zeigen);
				f.style.transform = zeigen ? `translateX(${seite * w + x}px)` : "";
			}
			return true;
		};
		sl.release = (dx, v) => {
			if (n < 2 || busy || reduceMotion) return;
			const w = breite();
			let d = 0;
			// ein schneller Wisch reicht, sonst ein gutes Stück der Breite
			if (Math.abs(v) > 0.3 && Math.abs(dx) > 20) d = v < 0 ? 1 : -1;
			else if (Math.abs(dx) > w * 0.25) d = dx < 0 ? 1 : -1;
			if (d) return go(d);
			// zurück an den Platz, das Nachbarbild wieder hinaus
			const paare = [[figs()[i], lage(figs()[i]), 0]];
			for (const [f, seite] of [
				[figs()[i - 1], -1],
				[figs()[i + 1], 1],
			]) {
				if (f?.classList.contains("faehrt")) paare.push([f, lage(f), seite * w]);
			}
			fahre(paare, set);
		};
	}

	// Rand-Unschärfe per WebGL, angelehnt an Daniel Kramers Cover-Foto zu
	// "Bringing It All Back Home": in Vignettenform (etwas eckiger als ein
	// Oval) wird das Bild zum Rand hin weich, kaum merklich verdreht, mit
	// einer leisen Wischspur und einem Hauch Farbsaum; innen bleibt das
	// scharfe Original. Ein gemeinsamer WebGL-Kontext rechnet, jede Figur
	// bekommt eine Leinwand darüber. Läuft nach dem Karussell, damit auch
	// die Klone eine haben; ohne WebGL bleibt der CSS-Weichzeichner
	(() => {
		const frames = [...document.querySelectorAll(".work-frame")];
		if (!frames.length) return;
		// Medien bleiben unsichtbar, bis ihr Effekt gerechnet ist; geht WebGL
		// nicht, zeigen wir sie sofort (ohne Effekt)
		const bail = () => frames.forEach((f) => f.classList.add("lens-ready"));
		const glc = document.createElement("canvas");
		const gl = glc.getContext("webgl", { antialias: false, premultipliedAlpha: true });
		if (!gl) return bail();
		const vs = `
			attribute vec2 a;
			varying vec2 v;
			void main() {
				v = vec2(a.x * 0.5 + 0.5, 0.5 - a.y * 0.5);
				gl_Position = vec4(a, 0.0, 1.0);
			}`;
		const fs = `
			precision mediump float;
			varying vec2 v;
			uniform sampler2D t;  // scharf
			uniform sampler2D tb; // auf die Hälfte verkleinert: für die Unschärfe
			uniform vec2 crop;    // object-fit: cover nachbauen
			uniform float aspect; // Breite / Höhe der Figur
			uniform float twist;  // Verdrehung ganz außen (Bogenmaß)
			uniform float spin;   // Länge der Wischspur entlang der Drehung (Bogenmaß)
			uniform float smear;  // Zug der Wischspur nach außen (Anteil zur Mitte)
			uniform float blur;   // Unschärfe-Radius ganz außen (CSS-Pixel)
			uniform vec2 px;      // ein CSS-Pixel in Figur-Koordinaten
			uniform float ca;     // Farbsaum: Rot/Blau leicht anders vergrößert
			uniform float solid;  // 1 = deckt ganz (Videos), 0 = innen durchsichtig
			vec2 tc(vec2 f) { return 0.5 + (f - 0.5) * crop; }
			vec2 rot(vec2 P, float th) {
				float cs = cos(th);
				float sn = sin(th);
				return vec2(P.x * cs - P.y * sn, P.x * sn + P.y * cs);
			}
			vec2 back(vec2 R) { return 0.5 + vec2(R.x / aspect, R.y); }
			vec3 rgb(sampler2D s, vec2 g, float c) {
				vec2 d = g - 0.5;
				return vec3(
					texture2D(s, tc(0.5 + d * (1.0 + c))).r,
					texture2D(s, tc(g)).g,
					texture2D(s, tc(0.5 + d * (1.0 - c))).b
				);
			}
			void main() {
				vec2 p = v - 0.5;
				// Vignettenform, etwas eckiger als ein Oval (Superellipse n = 3):
				// ~0.91 an den Kantenmitten, ~1.15 in den Ecken
				vec2 e2 = abs(p) * 2.0;
				float e = pow(pow(e2.x, 3.0) + pow(e2.y, 3.0), 1.0 / 3.0) / 1.1;
				float a = max(smoothstep(0.76, 0.8, e), solid);
				if (a <= 0.0) {
					gl_FragColor = vec4(0.0);
					return;
				}
				float k = smoothstep(0.8, 1.08, e);
				float c = ca * k;
				// in Höhen-Einheiten drehen, damit die Bögen rund bleiben
				vec2 P = rot(vec2(p.x * aspect, p.y), twist * k);
				vec3 col = rgb(t, back(P), c);
				if (k > 0.0) {
					vec3 acc = vec3(0.0);
					float ws = 0.0;
					float rad = blur * k;
					for (int i = 0; i < 24; i++) {
						float fi = float(i);
						float s = fi / 23.0;
						float ang = fi * 2.39996;
						float rr = sqrt((fi + 0.5) / 24.0) * rad;
						vec2 R = rot(P, spin * k * (s - 0.5)) * (1.0 - smear * k * s);
						vec2 g = back(R) + vec2(cos(ang), sin(ang)) * rr * px;
						vec3 x = rgb(tb, g, c);
						float l = dot(x, vec3(0.299, 0.587, 0.114));
						float w = 1.0 + 2.0 * l * l * l * l;
						acc += x * w;
						ws += w;
					}
					col = mix(col, acc / ws, smoothstep(0.0, 0.35, k));
				}
				gl_FragColor = vec4(col * a, a);
			}`;
		const shader = (type, src) => {
			const sh = gl.createShader(type);
			gl.shaderSource(sh, src);
			gl.compileShader(sh);
			return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
		};
		const vsh = shader(gl.VERTEX_SHADER, vs);
		const fsh = shader(gl.FRAGMENT_SHADER, fs);
		if (!vsh || !fsh) return bail();
		const prog = gl.createProgram();
		gl.attachShader(prog, vsh);
		gl.attachShader(prog, fsh);
		gl.linkProgram(prog);
		if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return bail();
		gl.useProgram(prog);
		gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		const aLoc = gl.getAttribLocation(prog, "a");
		gl.enableVertexAttribArray(aLoc);
		gl.vertexAttribPointer(aLoc, 2, gl.FLOAT, false, 0, 0);
		// Einheit 0: scharfes Bild, Einheit 1: verkleinerte Kopie
		for (const unit of [gl.TEXTURE0, gl.TEXTURE1]) {
			gl.activeTexture(unit);
			gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		}
		const small = document.createElement("canvas");
		const sctx = small.getContext("2d");
		const u = (n) => gl.getUniformLocation(prog, n);
		gl.uniform1i(u("t"), 0);
		const uTb = u("tb");
		gl.uniform1f(u("twist"), 0.02);
		gl.uniform1f(u("spin"), 0.006);
		gl.uniform1f(u("smear"), 0.015);
		gl.uniform1f(u("blur"), 12);
		gl.uniform1f(u("ca"), 0.006);
		const uCrop = u("crop");
		const uAspect = u("aspect");
		const uPx = u("px");
		const uSolid = u("solid");

		// Bilder: Leinwand in CSS-Pixeln, innen durchsichtig über dem scharfen
		// Original. Videos: Leinwand deckt ganz, in der Auflösung des Videos —
		// sonst lägen gerechnetes und laufendes Bild einen Frame versetzt
		// übereinander und doppelten sich
		// Kopie fürs nahtlose Weiterblättern: fertiges Effektbild des Originals
		// übernehmen; Bild-Kopien zeigen sich erst, wenn auch ihr Bild da ist
		const copy = (src, dst) => {
			const a = src.lensCanvas;
			const b = dst.lensCanvas;
			if (!a.width) return;
			if (b.width !== a.width || b.height !== a.height) {
				b.width = a.width;
				b.height = a.height;
			}
			const c = b.getContext("2d");
			c.clearRect(0, 0, b.width, b.height);
			c.drawImage(a, 0, 0);
			const img = dst.querySelector("img");
			if (!img || (img.complete && img.naturalWidth)) dst.classList.add("lens-ready");
			else img.addEventListener("load", () => dst.classList.add("lens-ready"), { once: true });
		};
		// bmp: bei Bildern ein vorab dekodiertes ImageBitmap (schneller
		// hochgeladen, ohne den Hauptthread mit dem Dekodieren zu blockieren)
		const render = (frame, bmp) => {
			if (frame.cloneSrc) return copy(frame.cloneSrc, frame);
			const m = frame.querySelector("img, video");
			const mw = bmp ? bmp.width : m.naturalWidth || m.videoWidth;
			const mh = bmp ? bmp.height : m.naturalHeight || m.videoHeight;
			if (!mw || !mh || (!bmp && m.tagName === "VIDEO" && m.readyState < 2)) return;
			const W = frame.clientWidth;
			const H = frame.clientHeight;
			if (!W || !H) return;
			const fa = W / H;
			const ma = mw / mh;
			const isVid = m.tagName === "VIDEO";
			const k = isVid ? Math.min(devicePixelRatio || 1, Math.max(1, ma > fa ? mh / H : mw / W)) : 1;
			const RW = Math.round(W * k);
			const RH = Math.round(H * k);
			const cv = frame.lensCanvas;
			if (cv.width !== RW || cv.height !== RH) {
				cv.width = RW;
				cv.height = RH;
			}
			if (glc.width !== RW || glc.height !== RH) {
				glc.width = RW;
				glc.height = RH;
			}
			gl.viewport(0, 0, RW, RH);
			// in Safari bei sehr großen Fenstern deckt die Leinwand auch bei
			// Bildern ganz (html.lagen, siehe oben)
			gl.uniform1f(uSolid, isVid || document.documentElement.classList.contains("lagen") ? 1 : 0);
			gl.uniform2f(uCrop, ma > fa ? fa / ma : 1, ma > fa ? 1 : ma / fa);
			gl.uniform2f(uPx, 1 / W, 1 / H);
			gl.uniform1f(uAspect, fa);
			// Videos tasten die Unschärfe direkt im Bild ab (spart pro Frame
			// das Verkleinern), Bilder einmalig in einer halb so großen Kopie
			try {
				gl.activeTexture(gl.TEXTURE0);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp || m);
				if (isVid) {
					gl.uniform1i(uTb, 0);
				} else {
					const sw = Math.max(1, Math.round(mw / 2));
					const sh = Math.max(1, Math.round(mh / 2));
					if (small.width !== sw || small.height !== sh) {
						small.width = sw;
						small.height = sh;
					}
					sctx.imageSmoothingQuality = "high";
					sctx.drawImage(bmp || m, 0, 0, sw, sh);
					gl.activeTexture(gl.TEXTURE1);
					gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, small);
					gl.uniform1i(uTb, 1);
				}
			} catch {
				// lässt sich nicht rechnen: wenigstens das Bild zeigen
				frame.classList.add("lens-ready", "lens-raw");
				return;
			}
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			const c2 = cv.getContext("2d");
			c2.clearRect(0, 0, RW, RH);
			c2.drawImage(glc, 0, 0);
			frame.classList.add("lens-ready");
			frame.classList.remove("lens-raw");
			for (const c of frame.lensClones || []) copy(frame, c);
			if (!frame.lensShown) {
				frame.lensShown = true;
				frame.dispatchEvent(new Event("lensrender", { bubbles: true }));
			}
		};

		// sofort vorrechnen, sobald etwas da ist: Bilder nach dem Laden und
		// Dekodieren, Videos ab dem ersten Bild; danach rechnen nur laufende
		// Videos weiter (es läuft ohnehin nur, was sichtbar ist)
		for (const f of frames) {
			const orig = f.closest("figure")?.cloneOf?.querySelector(".work-frame");
			if (orig) {
				f.cloneSrc = orig;
				(orig.lensClones ||= []).push(f);
			}
		}
		for (const f of frames) {
			const cv = document.createElement("canvas");
			cv.className = "lens-canvas";
			cv.setAttribute("aria-hidden", "true");
			f.appendChild(cv);
			f.lensCanvas = cv;
			const m = f.querySelector("img, video");
			if (!m || f.cloneSrc) continue;
			if (m.tagName === "IMG") {
				// Quelle kommt evtl. erst später (Laden nach Vorrang): bei jedem
				// load dekodieren und rechnen. Nicht img.decode(): das kehrt in
				// Chrome für unsichtbare Bilder nicht zurück
				const go = () => {
					if (!m.naturalWidth) return;
					if (!window.createImageBitmap) return render(f);
					createImageBitmap(m)
						.then((bmp) => {
							render(f, bmp);
							bmp.close();
						})
						.catch(() => render(f));
				};
				m.addEventListener("load", go);
				if (m.complete) go();
				continue;
			}
			// Bis das Video wirklich läuft, kommt der Effekt aus dem Poster (dem
			// ersten Bild des Videos). Ein Video, das noch nie lief, liefert in
			// Safari kein Bild an WebGL (schwarz oder ein fremdes), und unter iOS
			// startet ein hereinfahrendes Video erst, wenn es steht — so ist der
			// Effekt beim Hereinfahren schon da, nicht erst danach
			f.live = 0;
			const fromPoster = () => {
				if (f.live) return;
				if (!m.poster || !window.createImageBitmap) {
					if (m.readyState >= 2) render(f);
					return;
				}
				const p = new Image();
				p.decoding = "async";
				p.src = m.poster;
				p.onload = () =>
					createImageBitmap(p)
						.then((bmp) => {
							if (!f.live) render(f, bmp);
							bmp.close();
						})
						.catch(() => {});
			};
			f.redraw = () => (f.live ? render(f) : fromPoster());
			m.addEventListener("posterset", fromPoster);
			// neue Quelle (Hoch-/Querformat): wieder vom Poster, bis sie läuft
			m.addEventListener("loadstart", () => {
				f.live = 0;
				fromPoster();
			});
			m.addEventListener("loadeddata", () => {
				if (!m.poster) render(f);
			});
			m.addEventListener("seeked", () => {
				if (f.live) render(f);
			});
			fromPoster();
			const frameCb = m.requestVideoFrameCallback
				? (cb) => m.requestVideoFrameCallback(cb)
				: (cb) => requestAnimationFrame(cb);
			// erst ab dem zweiten gezeigten Bild aus dem Video rechnen: das
			// erste kommt in Safari oft noch nicht in WebGL an
			// (im Vorlauf unterm Ladebild nichts rechnen: zu sehen ist es nicht)
			const tick = () => {
				if (!m.paused && !m.vorlauf && ++f.live > 1) render(f);
				frameCb(tick);
			};
			frameCb(tick);
		}
		let resizeT = 0;
		const neu = () => {
			clearTimeout(resizeT);
			resizeT = setTimeout(() => frames.forEach((f) => (f.redraw ? f.redraw() : render(f))), 150);
		};
		addEventListener("resize", neu);
		addEventListener("lagenwechsel", neu);
		document.documentElement.classList.add("lensgl");
	})();

	// Kinomodus: Film mit Ton auf Schwarz, alles andere blendet aus,
	// der Film skaliert dabei aufs Vollformat
	let cinemaVideo = null;
	let cinemaFrame = null;
	let cinemaFadeRaf = 0;
	const fadeAudioIn = (v, dur = 1400) => {
		cancelAnimationFrame(cinemaFadeRaf);
		v.volume = 0;
		v.muted = false;
		const t0 = performance.now();
		const step = (t) => {
			const k = Math.min(1, (t - t0) / dur);
			v.volume = k * k; // leise beginnen, weich anschwellen
			if (k < 1) cinemaFadeRaf = requestAnimationFrame(step);
		};
		cinemaFadeRaf = requestAnimationFrame(step);
	};
	// Ganzer Film statt Schleife: Figuren mit data-film-src (z. B. der
	// 10-Minuten-Film von Liebes Tagebuch) spielen im Kino einen eigenen
	// Player; die Schleife pausiert solange. Ohne data-film-src läuft die
	// Schleife selbst mit Ton. Lädt der Film nicht, springt die Schleife ein
	let player = null;
	let cinemaLoop = null;

	// 360-Grad-Film im Kino (Figur mit data-film-360, z. B. Mementum): das
	// 2:1-Bild (equirektangulär, wie bei YouTube und Vimeo) liegt innen auf
	// einer Kugel, man steht in der Mitte. Ziehen mit Maus oder Finger dreht
	// den Blick und läuft beim Loslassen weich aus; zwei Finger oder das
	// Trackpad zoomen, Wischen auf dem Trackpad und die Pfeiltasten drehen.
	// Es spielt weiter der Player (Leiste, Zeit, Springen, Ton wie gehabt),
	// sein Bild kommt in eine Leinwand direkt über ihm
	const rundblick = (() => {
		const cv = document.createElement("canvas");
		cv.className = "cinema-360";
		const opt = { antialias: false, alpha: false, depth: false, stencil: false };
		const gl = cv.getContext("webgl2", opt) || cv.getContext("webgl", opt);
		if (!gl) return null;
		const vs = `
			attribute vec2 a;
			varying vec2 v;
			void main() {
				v = a;
				gl_Position = vec4(a, 0.0, 1.0);
			}`;
		// je Bildpunkt die Blickrichtung (die Kamera schaut nach -z), gedreht
		// um Richtung und Neigung; daraus Länge und Breite auf der Kugel, die
		// Mitte des Bildes ist vorn
		const fs = `
			precision highp float;
			varying vec2 v;
			uniform sampler2D bild;
			uniform mat3 dreh;
			uniform vec2 halb;
			const float PI = 3.14159265358979;
			void main() {
				vec3 d = normalize(dreh * vec3(v.x * halb.x, v.y * halb.y, -1.0));
				float laenge = atan(d.x, -d.z);
				float breite = asin(clamp(d.y, -1.0, 1.0));
				vec2 uv = vec2(fract(laenge / (2.0 * PI) + 0.5), 0.5 - breite / PI);
				gl_FragColor = vec4(texture2D(bild, uv).rgb, 1.0);
			}`;
		const sh = (typ, quelle) => {
			const s = gl.createShader(typ);
			gl.shaderSource(s, quelle);
			gl.compileShader(s);
			return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
		};
		// Programm, Fläche und Bild anlegen; noch einmal, wenn der Browser die
		// Grafik zwischendurch weggenommen hat (iPhone im Hintergrund)
		let uDreh = null;
		let uHalb = null;
		const aufbauen = () => {
			const a = sh(gl.VERTEX_SHADER, vs);
			const b = sh(gl.FRAGMENT_SHADER, fs);
			if (!a || !b) return false;
			const prog = gl.createProgram();
			gl.attachShader(prog, a);
			gl.attachShader(prog, b);
			gl.bindAttribLocation(prog, 0, "a");
			gl.linkProgram(prog);
			if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
			gl.useProgram(prog);
			gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
			gl.enableVertexAttribArray(0);
			gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
			gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
			gl.clearColor(0, 0, 0, 1);
			gl.viewport(0, 0, cv.width, cv.height);
			uDreh = gl.getUniformLocation(prog, "dreh");
			uHalb = gl.getUniformLocation(prog, "halb");
			return true;
		};
		if (!aufbauen()) return null;
		let weg = false;
		cv.addEventListener("webglcontextlost", (e) => {
			e.preventDefault();
			weg = true;
		});
		cv.addEventListener("webglcontextrestored", () => {
			weg = !aufbauen();
			hatBild = false;
			bildNeu = true;
		});

		// kurzer Hinweis beim Start, weg beim ersten Ziehen
		const tipp = document.createElement("div");
		tipp.className = "rundblick-tipp";
		tipp.textContent = "Ziehen zum Umsehen";
		document.body.appendChild(tipp);
		let tippT = 0;
		const tippWeg = () => {
			clearTimeout(tippT);
			tipp.classList.remove("zeigen");
		};

		const GRAD = Math.PI / 180;
		let video = null;
		let raf = 0;
		let zuletzt = 0;
		let bildNeu = false;
		let hatBild = false;
		let neu = false;
		let letzteZeit = -1;
		// Blick: Richtung (+ = nach links), Neigung (+ = nach oben), Zoom
		let richtung = 0;
		let neigung = 0;
		let zoom = 1;
		// Nachlauf nach dem Loslassen (rad je ms)
		let vx = 0;
		let vy = 0;
		// Bildwinkel senkrecht: hochkant weiter, damit es nicht zu eng wird
		const basis = () => (cv.clientWidth < cv.clientHeight ? 100 : 75) * GRAD;
		const sicht = () => basis() * zoom;
		const klemmZoom = (z) => Math.min(115 * GRAD, Math.max(30 * GRAD, basis() * z)) / basis();
		const klemm = (n) => Math.max(-89 * GRAD, Math.min(89 * GRAD, n));
		// Leinwand höchstens 2048 Pixel je Seite: mehr Auflösung als das hat
		// der sichtbare Ausschnitt des Films ohnehin nicht
		const groesse = () => {
			const w = cv.clientWidth;
			const h = cv.clientHeight;
			if (!w || !h) return false;
			const f = Math.min(devicePixelRatio || 1, 2048 / w, 2048 / h);
			const W = Math.round(w * f);
			const H = Math.round(h * f);
			if (cv.width !== W || cv.height !== H) {
				cv.width = W;
				cv.height = H;
				gl.viewport(0, 0, W, H);
				neu = true;
			}
			return true;
		};
		const zeichnen = () => {
			const hy = Math.tan(sicht() / 2);
			gl.uniform2f(uHalb, (hy * cv.clientWidth) / cv.clientHeight, hy);
			const cr = Math.cos(richtung);
			const sr = Math.sin(richtung);
			const cn = Math.cos(neigung);
			const sn = Math.sin(neigung);
			// erst neigen, dann drehen (spaltenweise)
			gl.uniformMatrix3fv(uDreh, false, new Float32Array([cr, 0, -sr, sr * sn, cn, cr * sn, sr * cn, -sn, cr * cn]));
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		};
		// neue Bilder des Films melden (sonst je Bild nachsehen, ob sich die
		// Zeit geändert hat)
		let runde = 0;
		const meldeBilder = (v) => {
			if (!v.requestVideoFrameCallback) return;
			// je Öffnen eine eigene Kette; die vom letzten Mal endet hier
			const r = ++runde;
			const cb = () => {
				if (video !== v || r !== runde) return;
				bildNeu = true;
				v.requestVideoFrameCallback(cb);
			};
			v.requestVideoFrameCallback(cb);
		};
		const schleife = (t) => {
			raf = requestAnimationFrame(schleife);
			const dt = zuletzt ? Math.min(50, t - zuletzt) : 16;
			zuletzt = t;
			if (!ziehen && (vx || vy)) {
				richtung += vx * dt;
				neigung = klemm(neigung + vy * dt);
				const f = Math.exp(-dt / 325);
				vx *= f;
				vy *= f;
				if (Math.hypot(vx, vy) < 2e-5) vx = vy = 0;
				neu = true;
			}
			if (!video || weg || !groesse()) return;
			if (!video.requestVideoFrameCallback && video.currentTime !== letzteZeit) {
				letzteZeit = video.currentTime;
				bildNeu = true;
			}
			if (bildNeu && video.readyState >= 2) {
				bildNeu = false;
				try {
					gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
					hatBild = true;
					neu = true;
				} catch {}
			}
			if (neu && hatBild) {
				neu = false;
				zeichnen();
			}
		};

		// Ziehen (ein Finger oder die Maus), zwei Finger zoomen
		const finger = new Map();
		let ziehen = false;
		let px = 0;
		let py = 0;
		let pt = 0;
		let zwei = null;
		// Vollbild (vollAn/vollAus unten); darin führt am Handy ein kurzer Tipp
		// ohne Ziehen wieder heraus
		let voll = false;
		let antippen = null;
		const abstand = () => {
			const [p, q] = [...finger.values()];
			return Math.max(1, Math.hypot(p[0] - q[0], p[1] - q[1]));
		};
		cv.addEventListener("pointerdown", (e) => {
			if (!video) return;
			try {
				cv.setPointerCapture(e.pointerId);
			} catch {}
			finger.set(e.pointerId, [e.clientX, e.clientY]);
			tippWeg();
			// ein Finger (keine Maus) im Vollbild: vielleicht ein Tipp zum
			// Herausgehen. Lief der Blick noch nach, hält ihn der Tipp nur an
			antippen =
				voll && e.pointerType !== "mouse" && finger.size === 1 && !vx && !vy
					? { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp }
					: null;
			vx = vy = 0;
			if (finger.size >= 2) {
				ziehen = false;
				zwei = { d: abstand(), z: zoom };
			} else {
				ziehen = true;
				px = e.clientX;
				py = e.clientY;
				pt = e.timeStamp;
			}
		});
		cv.addEventListener("pointermove", (e) => {
			if (!finger.has(e.pointerId)) return;
			if (antippen && Math.hypot(e.clientX - antippen.x, e.clientY - antippen.y) > 10) antippen = null;
			finger.set(e.pointerId, [e.clientX, e.clientY]);
			if (zwei && finger.size >= 2) {
				zoom = klemmZoom((zwei.z * zwei.d) / abstand());
				neu = true;
				return;
			}
			if (!ziehen) return;
			// so viel, dass die Stelle unterm Finger (in der Mitte) mitgeht
			const k = (2 * Math.tan(sicht() / 2)) / cv.clientHeight;
			const dx = (e.clientX - px) * k;
			const dy = (e.clientY - py) * k;
			const dt = Math.max(1, e.timeStamp - pt);
			richtung += dx;
			neigung = klemm(neigung + dy);
			vx = 0.8 * (dx / dt) + 0.2 * vx;
			vy = 0.8 * (dy / dt) + 0.2 * vy;
			px = e.clientX;
			py = e.clientY;
			pt = e.timeStamp;
			neu = true;
		});
		const los = (e) => {
			if (!finger.delete(e.pointerId)) return;
			const getippt = antippen;
			antippen = null;
			if (finger.size < 2) zwei = null;
			if (finger.size === 1) {
				// mit dem verbliebenen Finger weiterziehen
				[[px, py]] = [...finger.values()];
				pt = e.timeStamp;
				ziehen = true;
				vx = vy = 0;
			} else if (!finger.size) {
				ziehen = false;
				// stand der Finger zuletzt still, kein Nachlauf
				if (e.timeStamp - pt > 80) vx = vy = 0;
				// kurz getippt, nicht gezogen: aus dem Vollbild
				if (getippt && e.type === "pointerup" && getippt.id === e.pointerId && e.timeStamp - getippt.t < 400) {
					klickWeg = performance.now();
					vollAus();
				}
			}
		};
		cv.addEventListener("pointerup", los);
		cv.addEventListener("pointercancel", los);
		// Trackpad: Zusammenziehen zoomt (kommt als Mausrad mit Strg), Wischen
		// dreht; ein Mausrad neigt
		cv.addEventListener(
			"wheel",
			(e) => {
				if (!video) return;
				e.preventDefault();
				tippWeg();
				if (e.ctrlKey) zoom = klemmZoom(zoom * Math.exp(e.deltaY * 0.01));
				else {
					const k = (2 * Math.tan(sicht() / 2)) / cv.clientHeight;
					richtung -= e.deltaX * k;
					neigung = klemm(neigung - e.deltaY * k);
				}
				neu = true;
			},
			{ passive: false }
		);
		addEventListener("keydown", (e) => {
			if (!video) return;
			const stoss = 0.0008;
			if (e.key === "ArrowLeft") vx += stoss;
			else if (e.key === "ArrowRight") vx -= stoss;
			else if (e.key === "ArrowUp") vy += stoss;
			else if (e.key === "ArrowDown") vy -= stoss;
			else return;
			e.preventDefault();
			tippWeg();
		});

		// Vollbild (Knopf links neben dem Kreuz): nur noch der Film; Leiste,
		// Kreuz und Zeiger bleiben weg, auch beim Ziehen. Wo der Browser es
		// kann, als echtes Vollbild (am iPhone nicht, da bleibt es bei der
		// Seite ohne Leiste und Kreuz). Zurück mit Escape, am Handy mit einem Tipp
		const vollKnopf = document.createElement("button");
		vollKnopf.type = "button";
		vollKnopf.className = "cinema-voll";
		vollKnopf.setAttribute("aria-label", "Vollbild");
		const kreuz = document.querySelector(".cinema-close");
		if (kreuz) kreuz.before(vollKnopf);
		else document.body.appendChild(vollKnopf);
		const seite = document.documentElement;
		const echtesVoll = () => document.fullscreenElement || document.webkitFullscreenElement || null;
		let echt = false; // das echte Vollbild kam von hier
		let vollEnde = 0;
		let klickWeg = 0;
		const vollAn = () => {
			if (voll || !video) return;
			voll = true;
			document.body.classList.add("kino-voll");
			vollKnopf.blur();
			const holen = seite.requestFullscreen || seite.webkitRequestFullscreen;
			if (holen && !echtesVoll()) {
				try {
					echt = true;
					holen.call(seite)?.catch?.(() => (echt = false));
				} catch {
					echt = false;
				}
			}
			// am Handy sagt ein kurzer Hinweis, wie man wieder herauskommt
			clearTimeout(tippT);
			if (matchMedia("(pointer: coarse)").matches) {
				tipp.textContent = "Tippen zum Verlassen";
				tipp.classList.add("zeigen");
				tippT = setTimeout(tippWeg, 2500);
			} else tippWeg();
		};
		const vollAus = (wecken = true) => {
			if (!voll) return;
			voll = false;
			antippen = null;
			vollEnde = performance.now();
			document.body.classList.remove("kino-voll");
			if (echt && echtesVoll()) {
				const gehen = document.exitFullscreen || document.webkitExitFullscreen;
				try {
					gehen?.call(document)?.catch?.(() => {});
				} catch {}
			}
			echt = false;
			tippWeg();
			// Leiste und Kreuz gleich wieder zeigen
			if (wecken) kinoWach();
		};
		vollKnopf.addEventListener("click", vollAn);
		// das echte Vollbild anders beendet (Escape, Taste des Browsers)
		const vollWechsel = () => {
			if (voll && echt && !echtesVoll()) vollAus();
		};
		document.addEventListener("fullscreenchange", vollWechsel, { signal });
		document.addEventListener("webkitfullscreenchange", vollWechsel, { signal });
		// Escape führt nur aus dem Vollbild, der Film bleibt offen (auch wenn
		// der Browser die Taste nach dem Ende seines Vollbilds noch schickt)
		addEventListener(
			"keydown",
			(e) => {
				if (e.key !== "Escape" || (!voll && performance.now() - vollEnde > 500)) return;
				e.preventDefault();
				e.stopImmediatePropagation();
				vollAus();
			},
			true
		);
		// den Klick, den das Handy nach dem Tipp noch schickt, nicht auf das
		// wieder sichtbare Kreuz durchlassen
		addEventListener(
			"click",
			(e) => {
				if (performance.now() - klickWeg > 500) return;
				e.preventDefault();
				e.stopImmediatePropagation();
			},
			true
		);

		return {
			an(v) {
				video = v;
				richtung = neigung = vx = vy = 0;
				zoom = 1;
				hatBild = false;
				bildNeu = true;
				letzteZeit = -1;
				// gleiche Ebene wie der Player, direkt nach ihm: liegt darüber
				if (v.nextElementSibling !== cv) v.after(cv);
				groesse();
				gl.clear(gl.COLOR_BUFFER_BIT);
				meldeBilder(v);
				cv.classList.add("on");
				cancelAnimationFrame(raf);
				zuletzt = 0;
				raf = requestAnimationFrame(schleife);
				vollKnopf.classList.add("on");
				tipp.textContent = "Ziehen zum Umsehen";
				clearTimeout(tippT);
				tippT = setTimeout(() => {
					tipp.classList.add("zeigen");
					tippT = setTimeout(tippWeg, 3500);
				}, 600);
			},
			aus() {
				if (!video) return;
				vollAus(false);
				vollKnopf.classList.remove("on");
				video = null;
				finger.clear();
				ziehen = false;
				zwei = null;
				cv.classList.remove("on");
				tippWeg();
				cancelAnimationFrame(raf);
			},
		};
	})();

	const getPlayer = () => {
		if (!player) {
			player = document.createElement("video");
			player.className = "cinema-player";
			player.playsInline = true;
			player.preload = "none";
			document.body.appendChild(player);
			player.addEventListener("error", () => {
				if (cinemaVideo !== player || !cinemaLoop) return;
				rundblick?.aus();
				player.classList.remove("on");
				cinemaVideo = cinemaLoop;
				fadeAudioIn(cinemaVideo);
				cinemaVideo.play().catch(() => {});
			});
			// Ladeanzeige in der Bildmitte, bis der Film läuft (und wieder,
			// wenn er nachladen muss); angehalten dreht sich nichts
			const lade = () =>
				document.body.classList.toggle(
					"film-laedt",
					cinemaVideo === player && !player.paused && !player.error && player.readyState < 3
				);
			for (const t of ["play", "playing", "waiting", "pause", "canplay", "loadstart", "emptied", "error"]) {
				player.addEventListener(t, lade);
			}
		}
		return player;
	};
	// Wie in Videoplayern üblich: läuft der Film und tut sich 3 s nichts,
	// gehen Leiste, Schließen-Kreuz und Zeiger weg (.kino-ruhig); jede
	// Bewegung, jeder Tipp und jede Taste holt sie zurück. Angehalten bleiben
	// sie da, ebenso solange die Maus auf der Leiste oder dem Kreuz steht
	let kinoRuheT = 0;
	const kinoWach = () => {
		clearTimeout(kinoRuheT);
		document.body.classList.remove("kino-ruhig");
		if (!cinemaVideo) return;
		kinoRuheT = setTimeout(() => {
			if (!cinemaVideo) return;
			if (cinemaVideo.paused || document.querySelector(".cinema-bar:hover, .cinema-close:hover, .cinema-voll:hover")) return kinoWach();
			document.body.classList.add("kino-ruhig");
		}, 3000);
	};
	for (const t of ["pointermove", "pointerdown", "keydown", "wheel"]) {
		addEventListener(t, () => cinemaVideo && kinoWach(), { passive: true });
	}
	const closeCinema = () => {
		if (!cinemaVideo) return;
		clearTimeout(kinoRuheT);
		document.body.classList.remove("kino-ruhig");
		cancelAnimationFrame(cinemaFadeRaf);
		document.body.classList.remove("cinema", "film-laedt");
		cinemaFrame.classList.remove("cinema-stage");
		rundblick?.aus();
		if (cinemaVideo === player) {
			player.pause();
			player.classList.remove("on");
		} else {
			cinemaVideo.muted = true;
			cinemaVideo.volume = 1;
		}
		// die Schleife läuft stumm weiter
		if (cinemaLoop) {
			cinemaLoop.muted = true;
			cinemaLoop.volume = 1;
			cinemaLoop.play().catch(() => {});
		}
		cinemaVideo = null;
		cinemaFrame = null;
		cinemaLoop = null;
		musik.leise(false);
	};
	// geht die Seite mitten im Film, spielt die Musik weiter
	signal.addEventListener("abort", () => cinemaVideo && musik.leise(false));
	for (const btn of document.querySelectorAll(".film-btn")) {
		btn.addEventListener("click", () => {
			if (!btn.figure) return;
			// ein offenes Info-Panel schließt mit
			for (const hero of document.querySelectorAll(".hero.open")) {
				hero.classList.remove("open");
				hero.querySelector(".more").setAttribute("aria-expanded", "false");
			}
			cinemaFrame = btn.figure.querySelector(".work-frame");
			cinemaLoop = cinemaFrame.querySelector("video");
			const src = btn.figure.dataset.filmSrc;
			if (src) {
				const p = getPlayer();
				if (p.getAttribute("src") !== src) p.src = src;
				cinemaLoop.pause();
				p.classList.add("on");
				cinemaVideo = p;
				// 360-Grad-Film: Rundumsicht über dem Player
				if (btn.figure.hasAttribute("data-film-360")) rundblick?.an(p);
			} else {
				cinemaVideo = cinemaLoop;
			}
			// jeder Film beginnt von vorn
			cinemaVideo.currentTime = 0;
			cinemaFrame.classList.add("cinema-stage");
			document.body.classList.add("cinema");
			musik.leise(true);
			fadeAudioIn(cinemaVideo);
			cinemaVideo.play().catch(() => {});
			kinoWach();
		});
	}
	document.querySelector(".cinema-close") && document.querySelector(".cinema-close").addEventListener("click", closeCinema);
	addEventListener("keydown", (e) => {
		if (e.key === "Escape") closeCinema();
	});

	// Eigene Kinoleiste: pause/play als Wort, rote Linie zum Springen, Zeit
	const cBar = document.querySelector(".cinema-bar");
	if (cBar) {
		const cPlay = cBar.querySelector(".c-play");
		const cTrack = cBar.querySelector(".c-track");
		const cProg = cBar.querySelector(".c-prog");
		const cTime = cBar.querySelector(".c-time");
		const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
		// Knopf als Zeichen (styles.css): zwei Striche, angehalten ein Dreieck
		const knopf = (angehalten) => {
			if (cPlay.classList.contains("pausiert") === angehalten) return;
			cPlay.classList.toggle("pausiert", angehalten);
			cPlay.setAttribute("aria-label", angehalten ? "Abspielen" : "Anhalten");
		};
		cPlay.addEventListener("click", () => {
			if (!cinemaVideo) return;
			if (cinemaVideo.paused) {
				cinemaVideo.play().catch(() => {});
				knopf(false);
			} else {
				cinemaVideo.pause();
				knopf(true);
			}
		});
		const seek = (e) => {
			if (!cinemaVideo || !cinemaVideo.duration) return;
			const r = cTrack.getBoundingClientRect();
			cinemaVideo.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * cinemaVideo.duration;
		};
		cTrack.addEventListener("pointerdown", (e) => {
			seek(e);
			const move = (ev) => seek(ev);
			const up = () => {
				removeEventListener("pointermove", move);
				removeEventListener("pointerup", up);
			};
			addEventListener("pointermove", move);
			addEventListener("pointerup", up);
		});
		// Die Zeitangabe bekommt so viel Platz wie die breiteste Zeit dieses
		// Films braucht (jede Ziffer durch die breiteste ersetzt): die Linie
		// davor behält ihre Länge, die Ziffern bleiben proportional
		const messen = document.createElement("canvas").getContext("2d");
		let gemessenFuer = 0;
		const zeitBreite = (d) => {
			if (!messen || d === gemessenFuer) return;
			gemessenFuer = d;
			const cs = getComputedStyle(cTime);
			messen.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
			let breit = "0";
			for (let k = 1; k < 10; k++) {
				if (messen.measureText(String(k)).width > messen.measureText(breit).width) breit = String(k);
			}
			const text = `${fmt(d).replace(/\d/g, breit)} / ${fmt(d)}`;
			const abstand = (parseFloat(cs.letterSpacing) || 0) * text.length;
			cTime.style.minWidth = `${Math.ceil(messen.measureText(text).width + abstand)}px`;
		};
		(function cTick() {
			if (cinemaVideo && cinemaVideo.duration) {
				zeitBreite(cinemaVideo.duration);
				cProg.style.width = (cinemaVideo.currentTime / cinemaVideo.duration) * 100 + "%";
				cTime.textContent = `${fmt(cinemaVideo.currentTime)} / ${fmt(cinemaVideo.duration)}`;
				knopf(cinemaVideo.paused);
			}
			requestAnimationFrame(cTick);
		})();
		addEventListener("keydown", (e) => {
			if (e.key === " " && cinemaVideo) {
				e.preventDefault();
				cPlay.click();
			}
		});
	}

	// Design: die Projekte als endloses Karussell. Statt nativ zu scrollen
	// liegen alle Projekte übereinander; Rad, Trackpad, Pfeiltasten und
	// Wischen schieben das nächste herein — nach dem letzten kommt wieder
	// das erste, vom ersten nach oben das letzte. Jedes Projekt behält dabei
	// seinen Zustand (welches Bild gerade steht)
	(() => {
		const deck = document.querySelector("main.snap");
		if (!deck || !deck.querySelector(".media-hero")) return;
		const heroes = [...deck.querySelectorAll(":scope > .hero")];
		if (heroes.length < 2) return;
		deck.classList.add("deck");
		const n = heroes.length;
		// kurz und mit schnellem Start, damit der Wechsel sofort auf die
		// Geste antwortet und weich ausläuft
		const DUR = reduceMotion ? 0 : 750;
		const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
		let cur = Math.max(0, heroes.findIndex((h) => "#" + h.id === location.hash));
		let moving = false;

		const syncAll = () => {
			for (const sl of deck.querySelectorAll(".slider")) sl.syncVideos?.();
		};
		// Laden nach Vorrang: erst das aktuelle Projekt, dann seine beiden
		// Nachbarn, dann der Rest nach Entfernung. Bilder tragen ihre Quelle
		// in data-src, Videos warten mit preload="none". Von jedem Projekt
		// kommen früh die Bilder und die Standbilder der Videos (daraus rechnet
		// der Effekt); Videodaten lädt nur das Projekt, das gerade zu sehen
		// ist — sonst zögen die Videos aller Projekte (zig MB) im Hintergrund
		// die Leitung zu
		const started = new Map();
		// fertig heißt: Bild da und Effekt gerechnet (bei Videos aus dem
		// Standbild). Auf Videodaten wartet die Kette nicht: iOS lädt Videos,
		// die nicht laufen, gar nicht vor, und alles dahinter stünde still
		const ready = (el) =>
			new Promise((res) => {
				const frame = el.closest(".work-frame");
				if (!frame || frame.classList.contains("lens-ready")) return res();
				let mo = null;
				let t = 0;
				const done = () => {
					mo?.disconnect();
					clearTimeout(t);
					res();
				};
				mo = new MutationObserver(() => {
					if (frame.classList.contains("lens-ready")) done();
				});
				mo.observe(frame, { attributes: true, attributeFilter: ["class"] });
				t = setTimeout(done, 10000);
				el.addEventListener("error", done, { once: true });
			});
		const loadHero = (h) => {
			if (started.has(h)) return started.get(h);
			// das gerade sichtbare Bild und seine beiden Nachbarn (die nach einem
			// Pfeildruck hereinkommen) zuerst und mit hoher Priorität, der Rest danach
			const active = h.querySelector(".slider")?.activeFigure?.();
			const near = [active, active?.previousElementSibling, active?.nextElementSibling].filter(Boolean);
			const isNear = (el) => near.some((f) => f.contains(el));
			const media = [...h.querySelectorAll(".work-frame img, .work-frame video")].sort(
				(a, b) => (isNear(b) ? 1 : 0) - (isNear(a) ? 1 : 0)
			);
			const wait = [];
			for (const el of media) {
				// Kopien fürs nahtlose Weiterblättern: Bilder kommen aus dem Cache,
				// Videos zeigen nur das Effektbild ihres Originals
				const clone = !!el.closest("[data-clone]");
				if (el.tagName === "IMG") {
					el.fetchPriority = isNear(el) ? "high" : "low";
					if (el.dataset.src && !el.getAttribute("src")) el.src = el.dataset.src;
				} else if (el.dataset.poster && !el.getAttribute("poster")) {
					// Standbild des ersten Videobilds: daraus rechnet der Effekt vorab
					el.poster = el.dataset.poster;
					el.dispatchEvent(new Event("posterset"));
				}
				if (!clone) wait.push(el);
			}
			const p = Promise.all(wait.map(ready));
			started.set(h, p);
			return p;
		};
		// Videos des sichtbaren (oder gerade hereinfahrenden) Projekts laden
		// vor, damit das nächste Bild im Slider gleich läuft — zuerst das
		// sichtbare Video, die übrigen erst, wenn es durchlaufen kann
		const warm = (v) => {
			if (v.preload === "auto") return;
			v.preload = "auto";
			if (v.paused && v.readyState === 0 && v.networkState !== v.NETWORK_LOADING) v.load();
		};
		const warmVideos = (h) => {
			const vids = [...h.querySelectorAll(".work-frame video")].filter((v) => !v.closest("[data-clone]"));
			const first = h.querySelector(".slider")?.activeFigure?.()?.querySelector("video");
			const rest = () => vids.forEach(warm);
			if (!first || first.closest("[data-clone]")) return rest();
			warm(first);
			if (first.readyState >= 4) return rest();
			const t = setTimeout(rest, 3000);
			first.addEventListener(
				"canplaythrough",
				() => {
					clearTimeout(t);
					rest();
				},
				{ once: true }
			);
		};
		// Reihenfolge beim Laden: zuerst Schrift (vorgeladen) und das sichtbare
		// Standbild (Bild oder Poster), erst dann Videodaten — sonst zieht das
		// Video sofort die ganze Leitung zu, und Schrift und Standbild kommen
		// erst nach Sekunden (in Firefox gemessen: gut 3 s nichts). Dann
		// bekommt das sichtbare Video einen Vorsprung, danach die Standbilder
		// der Nachbarn und des Rests und, solange das Ladebild deckt, die
		// ersten Sekunden des ersten Videos jedes Projekts (Vorlauf); zuletzt
		// lädt das erste Video der beiden Nachbarprojekte weiter vor
		const wait = (ms) => new Promise((r) => setTimeout(r, ms));
		const stillOf = (h) => h.querySelector(".slider")?.activeFigure?.()?.querySelector("img, video");
		let hold = true;
		deck.classList.add("hold");
		const release = () => {
			if (!hold) return;
			hold = false;
			deck.classList.remove("hold");
			warmVideos(heroes[cur]);
			syncAll();
		};
		// das sichtbare Video kann loslaufen (oder es ist gar keins)
		const canPlay = (h) =>
			new Promise((res) => {
				const v = stillOf(h);
				if (!v || v.tagName !== "VIDEO" || v.readyState >= 3) return res();
				v.addEventListener("canplay", res, { once: true });
				v.addEventListener("error", res, { once: true });
			});
		const warmFirst = (h) => {
			const v = stillOf(h);
			if (v?.tagName === "VIDEO" && !v.closest("[data-clone]")) warm(v);
		};

		// Vorlauf, solange das Ladebild deckt (.lader, siehe unten): das erste
		// Video jedes anderen Projekts spielt darunter stumm an, bis seine
		// ersten Sekunden geladen sind, und steht danach wieder auf Anfang —
		// kommt man hin, läuft es sofort. Anspielen statt nur vorladen, weil
		// iOS Videos, die nicht laufen, gar nicht lädt; dafür ist das Projekt
		// solange sichtbar (.vorlauf), denn Safari spielt nur Sichtbares. Eins
		// nach dem anderen, die Nachbarn zuerst
		const VORRAT = 4; // Sekunden ab dem Startpunkt
		const vorlaufAus =
			!document.querySelector(".lader") ||
			document.documentElement.classList.contains("geladen") ||
			!!navigator.connection?.saveData;
		let vorlaufAn = false;
		const erledigt = new Set();
		// geladen ab dem Startpunkt (siehe startOf): der Abschnitt, in dem er
		// liegt — springt ein Video hin, lädt Safari oft erst dort weiter
		const puffer = (v) => {
			const s = startOf(v);
			const b = v.buffered;
			for (let k = 0; k < b.length; k++) {
				if (b.start(k) <= s + 0.1 && b.end(k) > s) return Math.min(1, (b.end(k) - s) / Math.min(VORRAT, (v.duration || Infinity) - s));
			}
			return 0;
		};
		const genug = (v) => !!v.error || (v.readyState >= 3 && puffer(v) >= 0.97);
		const anfang = (v) => {
			v.vorlauf = false;
			v.closest(".hero")?.classList.remove("vorlauf");
			v.pause();
			zumStart(v);
			const fr = v.closest(".work-frame");
			if (fr) {
				fr.live = 0;
				fr.redraw?.();
			}
		};
		const vorladen = (v) =>
			new Promise((res) => {
				let aus = false;
				const fertig = () => {
					if (aus) return;
					aus = true;
					clearInterval(iv);
					if (v.vorlauf) anfang(v);
					erledigt.add(v);
					res();
				};
				let iv = 0;
				if (!vorlaufAn || genug(v) || v.closest(".hero")?.classList.contains("is-current")) return fertig();
				if (v.dataset.poster && !v.getAttribute("poster")) {
					v.poster = v.dataset.poster;
					v.dispatchEvent(new Event("posterset"));
				}
				v.vorlauf = true;
				v.closest(".hero")?.classList.add("vorlauf");
				warm(v);
				iv = setInterval(() => {
					if (genug(v) || !vorlaufAn) fertig();
				}, 150);
				// lässt der Browser es nicht spielen, nicht weiter darauf warten
				v.play().catch(fertig);
			});
		let vorlaufGelaufen = false;
		const vorlauf = async (seq) => {
			// nur einmal, und nur solange das Ladebild noch deckt
			if (vorlaufAus || vorlaufGelaufen || !document.querySelector(".lader:not(.auf)")) return;
			vorlaufGelaufen = true;
			vorlaufAn = true;
			for (const k of seq.slice(1)) {
				const v = stillOf(heroes[k]);
				if (v?.tagName === "VIDEO") await vorladen(v);
				if (!vorlaufAn) return;
			}
			vorlaufAn = false;
		};
		// das Ladebild geht auf: alles Angespielte zurück auf Anfang
		deck.vorlaufEnde = () => {
			vorlaufAn = false;
			for (const h of heroes) {
				const v = stillOf(h);
				if (v?.vorlauf) anfang(v);
			}
			syncAll();
		};
		// Ladestand fürs Ladebild, 0 … 1 (1 = fertig): Schrift, das sichtbare
		// Projekt (Standbild, Video läuft) und von allen anderen das erste
		// Bild bzw. Video (Standbild mit Effekt, erste Sekunden geladen)
		let pausiertSeit = 0;
		deck.ladestand = (t) => {
			const schrift = !document.fonts || document.fonts.status === "loaded";
			let fertig = schrift;
			let jetzt = 1;
			const m0 = stillOf(heroes[cur]);
			const fr0 = m0?.closest(".work-frame");
			if (fr0) {
				const bild = fr0.classList.contains("lens-ready");
				if (m0.tagName !== "VIDEO") jetzt = bild ? 1 : 0;
				else {
					// läuft: mit Effekt erst, wenn die Leinwand Videobilder zeigt
					const laeuft = fr0.live !== undefined ? fr0.live > 1 : !m0.paused && m0.currentTime > startOf(m0) + 0.1;
					// nach dem Standbild bleibt ein Video, das spielen soll, nur
					// pausiert, wenn der Browser es nicht lässt (Stromsparmodus)
					let gesperrt = false;
					if (!laeuft && m0.paused && bild && !hold) {
						pausiertSeit ||= t || 1;
						gesperrt = t - pausiertSeit > 1500;
					} else pausiertSeit = 0;
					jetzt = laeuft || gesperrt ? (bild ? 1 : 0.6) : (bild ? 0.4 : 0) + 0.5 * puffer(m0);
				}
			}
			if (jetzt < 1) fertig = false;
			let summe = 0;
			let zahl = 0;
			heroes.forEach((h, k) => {
				const m = k === cur ? null : stillOf(h);
				if (!m) return;
				zahl++;
				const bild = !!m.closest(".work-frame")?.classList.contains("lens-ready");
				let p;
				if (m.tagName !== "VIDEO") p = bild ? 1 : 0;
				else if (vorlaufAus || erledigt.has(m)) p = bild ? 1 : 0.7;
				else p = (bild ? 0.3 : 0) + 0.7 * puffer(m);
				if (p < 1) fertig = false;
				summe += p;
			});
			const andere = zahl ? summe / zahl : 1;
			if (fertig) return 1;
			return Math.min(0.99, (schrift ? 0.1 : 0) + 0.45 * jetzt + 0.45 * andere);
		};
		let order = 0;
		// die Seite geht: kein Vorladen mehr (es fragt nach jedem Warten nach)
		signal.addEventListener("abort", () => {
			order++;
			vorlaufAn = false;
		});
		const prioritize = async () => {
			const run = ++order;
			const seq = [];
			for (let d = 0; seq.length < n; d++) {
				for (const s of d ? [d, -d] : [0]) {
					const k = (((cur + s) % n) + n) % n;
					if (!seq.includes(k)) seq.push(k);
				}
			}
			const h0 = heroes[seq[0]];
			const all0 = loadHero(h0);
			const still = stillOf(h0);
			if (still) await Promise.race([ready(still), wait(4000)]);
			if (run !== order) return;
			release();
			await Promise.race([Promise.all([all0, canPlay(h0)]), wait(5000)]);
			if (run !== order) return;
			// unterm Ladebild: die ersten Videos aller Projekte anspielen
			vorlauf(seq);
			await Promise.all(seq.slice(1, 3).map((k) => loadHero(heroes[k])));
			for (const k of seq.slice(3)) {
				if (run !== order) return;
				await loadHero(heroes[k]);
			}
			if (run !== order || navigator.connection?.saveData) return;
			for (const k of seq.slice(1, 3)) warmFirst(heroes[k]);
		};

		// Safari färbt Status- und Adressleiste (bis iOS 18 per theme-color,
		// ab Safari 26 nach dem Seitenhintergrund): wir nehmen die Farbe vom
		// oberen Rand des gerade sichtbaren Bildes, damit die Leisten
		// nahtlos ins Bild übergehen. Die Farbe wechselt weich, schon während
		// das neue Bild hereinfährt; im Kino wird sie schwarz
		const themeMeta = document.querySelector('meta[name="theme-color"]');
		const edgeColor = (fig) => {
			const cv = fig?.querySelector(".lens-canvas");
			if (!cv?.width) return null;
			try {
				const d = cv.getContext("2d").getImageData(0, 0, cv.width, Math.max(1, Math.round(cv.height * 0.03))).data;
				let r = 0;
				let g = 0;
				let b = 0;
				let k = 0;
				for (let i = 0; i < d.length; i += 16) {
					if (d[i + 3] < 128) continue;
					r += d[i];
					g += d[i + 1];
					b += d[i + 2];
					k++;
				}
				return k ? [r, g, b].map((v) => Math.round(v / k)) : null;
			} catch {
				return null;
			}
		};
		// theme-color lässt sich nicht per CSS überblenden: Bild für Bild,
		// im selben Takt wie der Wechsel (Hintergrund: CSS-Übergang)
		let metaRgb = null;
		let metaRaf = 0;
		const fadeMeta = (rgb) => {
			if (!themeMeta) return;
			cancelAnimationFrame(metaRaf);
			const from = metaRgb || rgb;
			const t0 = performance.now();
			const step = (now) => {
				const k = DUR ? Math.min(1, (now - t0) / DUR) : 1;
				const e = 1 - Math.pow(1 - k, 5);
				metaRgb = from.map((v, j) => v + (rgb[j] - v) * e);
				themeMeta.content = `rgb(${metaRgb.map(Math.round).join(", ")})`;
				if (k < 1) metaRaf = requestAnimationFrame(step);
			};
			metaRaf = requestAnimationFrame(step);
		};
		let shown = "";
		const tint = (fig = heroes[cur].querySelector(".slider")?.activeFigure?.()) => {
			const rgb = document.body.classList.contains("cinema") ? [0, 0, 0] : edgeColor(fig);
			if (!rgb) return;
			const c = `rgb(${rgb.join(", ")})`;
			if (c === shown) return;
			shown = c;
			// Safari 26 nimmt statt theme-color den Seitenhintergrund
			document.documentElement.style.backgroundColor = c;
			document.body.style.backgroundColor = c;
			fadeMeta(rgb);
		};
		deck.addEventListener("slidestart", (e) => {
			if (heroes[cur].contains(e.target)) tint(e.detail);
		});
		deck.addEventListener("slidechange", (e) => {
			if (heroes[cur].contains(e.target)) tint();
		});
		deck.addEventListener("lensrender", (e) => {
			const fig = heroes[cur].querySelector(".slider")?.activeFigure?.();
			if (fig?.contains(e.target)) tint();
		});
		let inCinema = document.body.classList.contains("cinema");
		new MutationObserver(() => {
			const c = document.body.classList.contains("cinema");
			if (c === inCinema) return;
			inCinema = c;
			tint();
		}).observe(document.body, { attributes: true, attributeFilter: ["class"] });

		const mark = () => {
			heroes.forEach((h, k) => {
				h.classList.toggle("is-current", k === cur);
				h.inert = k !== cur;
				if (k !== cur) h.querySelector(".slider")?.rewind?.();
			});
			if (!hold) warmVideos(heroes[cur]);
			syncAll();
			prioritize();
			tint();
		};
		mark();

		const closeInfo = (h) => {
			if (!h.classList.contains("open")) return;
			h.classList.remove("open");
			h.querySelector(".more")?.setAttribute("aria-expanded", "false");
		};

		const go = (dir) => {
			// nicht, solange das Ladebild deckt
			if (moving || document.body.classList.contains("cinema") || document.querySelector(".lader:not(.auf)")) return;
			const from = heroes[cur];
			const next = (cur + dir + n) % n;
			const to = heroes[next];
			closeInfo(from);
			moving = true;
			const done = () => {
				cur = next;
				to.classList.remove("is-moving");
				mark();
				for (const a of [...from.getAnimations(), ...to.getAnimations()]) {
					if (a.id === "deck") a.cancel();
				}
				moving = false;
				if (heroes[cur].id) history.replaceState(null, "", "#" + heroes[cur].id);
			};
			to.inert = false;
			loadHero(to);
			warmVideos(to);
			to.classList.add("is-moving");
			tint(to.querySelector(".slider")?.activeFigure?.());
			// das kommende Projekt spielt sein Video schon beim Hereinfahren
			to.querySelector(".slider")?.syncVideos?.();
			if (!DUR) return done();
			const opts = { duration: DUR, easing: EASE, fill: "forwards", id: "deck" };
			from.animate([{ transform: "translateY(0)" }, { transform: `translateY(${-dir * 100}%)` }], opts);
			const a = to.animate([{ transform: `translateY(${dir * 100}%)` }, { transform: "translateY(0)" }], opts);
			// Rückfall, falls der Browser das Ende nicht meldet (gedrosselter Tab)
			let finished = false;
			const finish = () => {
				if (finished) return;
				finished = true;
				done();
			};
			a.onfinish = finish;
			setTimeout(finish, DUR + 150);
		};

		// Anker (#projekt) springen direkt zum Projekt; der Container selbst
		// darf nie scrollen, sonst rutscht das aktuelle Projekt aus dem Bild
		deck.addEventListener("scroll", () => {
			deck.scrollTop = 0;
		});
		addEventListener("hashchange", () => {
			const k = heroes.findIndex((h) => "#" + h.id === location.hash);
			deck.scrollTop = 0;
			if (k < 0 || k === cur || moving) return;
			closeInfo(heroes[cur]);
			cur = k;
			mark();
		});

		// Rad und Trackpad: eine Geste = ein Projekt. Der Trackpad-Schwung
		// danach wird geschluckt; eine neue Geste erkennt man daran, dass das
		// Rad kurz ruht oder die Ausschläge wieder deutlich größer werden
		let acc = 0;
		let blocked = false;
		let quietT = 0;
		let last = 0;
		// seitwärts dasselbe für die Bilder im Projekt
		let accX = 0;
		let blockedX = false;
		let quietX = 0;
		let lastX = 0;
		const sideways = (e) => {
			e.preventDefault();
			const d = Math.abs(e.deltaX);
			clearTimeout(quietX);
			quietX = setTimeout(() => {
				blockedX = false;
				accX = 0;
			}, 120);
			if (blockedX && d > lastX * 1.6 + 4) {
				blockedX = false;
				accX = 0;
			}
			lastX = d;
			if (blockedX || moving || document.body.classList.contains("cinema")) return;
			accX += e.deltaX;
			if (Math.abs(accX) > 30) {
				blockedX = true;
				heroes[cur].querySelector(".slider")?.step?.(accX > 0 ? 1 : -1);
				accX = 0;
			}
		};
		addEventListener(
			"wheel",
			(e) => {
				if (e.ctrlKey || e.target.closest?.(".infobox")) return;
				if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return sideways(e);
				e.preventDefault();
				const d = Math.abs(e.deltaY);
				clearTimeout(quietT);
				quietT = setTimeout(() => {
					blocked = false;
					acc = 0;
				}, 120);
				if (blocked && !moving && d > last * 1.6 + 4) {
					blocked = false;
					acc = 0;
				}
				last = d;
				if (moving || blocked) return;
				acc += e.deltaY;
				if (Math.abs(acc) > 24) {
					blocked = true;
					go(acc > 0 ? 1 : -1);
					acc = 0;
				}
			},
			{ passive: false }
		);

		addEventListener("keydown", (e) => {
			if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
			if (document.body.classList.contains("cinema") || heroes[cur].classList.contains("open")) return;
			if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
			const space = e.key === " " && !e.target.closest?.("button, a");
			if (e.key === "ArrowDown" || e.key === "PageDown" || (space && !e.shiftKey)) {
				e.preventDefault();
				go(1);
			} else if (e.key === "ArrowUp" || e.key === "PageUp" || (space && e.shiftKey)) {
				e.preventDefault();
				go(-1);
			}
		});

		// Wischen: hoch/runter wechselt das Projekt, seitwärts das Bild — das
		// folgt dabei dem Finger. Die Richtung entscheidet der erste Zentimeter
		let touch = null;
		deck.addEventListener(
			"touchstart",
			(e) => {
				touch = null;
				if (e.touches.length > 1 || e.target.closest(".infobox")) return;
				const p = e.touches[0];
				touch = { x: p.clientX, y: p.clientY, axis: null, sl: null, lx: p.clientX, lt: e.timeStamp, v: 0 };
			},
			{ passive: true }
		);
		// nirgends scrollen lassen (unter iOS ist die Seite höher als der
		// sichtbare Bereich, damit das Bild unter beide Leisten reicht)
		document.addEventListener(
			"touchmove",
			(e) => {
				if (!e.target.closest?.(".infobox")) e.preventDefault();
				if (!touch) return;
				const p = e.touches[0];
				const dx = p.clientX - touch.x;
				const dy = p.clientY - touch.y;
				if (!touch.axis && Math.hypot(dx, dy) > 10) {
					touch.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
					if (touch.axis === "x") {
						const sl = heroes[cur].querySelector(".slider");
						const free = !moving && !document.body.classList.contains("cinema");
						if (free && sl?.drag?.(0)) touch.sl = sl;
						else touch.axis = "none";
					}
				}
				if (touch.axis !== "x") return;
				const dt = e.timeStamp - touch.lt;
				if (dt > 0) touch.v = 0.7 * ((p.clientX - touch.lx) / dt) + 0.3 * touch.v;
				touch.lx = p.clientX;
				touch.lt = e.timeStamp;
				touch.sl.drag(dx);
			},
			{ passive: false, signal }
		);
		deck.addEventListener("touchend", (e) => {
			const t = touch;
			touch = null;
			if (!t) return;
			const p = e.changedTouches[0];
			const dx = p.clientX - t.x;
			const dy = p.clientY - t.y;
			// kurz vor dem Loslassen stillgehalten: kein Schwung mehr
			const v = e.timeStamp - t.lt > 80 ? 0 : t.v;
			if (t.axis === "x") t.sl.release(dx, v);
			else if (t.axis === "y" && Math.abs(dy) > 50) go(dy < 0 ? 1 : -1);
		});
		deck.addEventListener("touchcancel", () => {
			if (touch?.axis === "x") touch.sl.release(0, 0);
			touch = null;
		});

		// iPhone-Safari 26 (siehe statusleiste): damit Bilder und Videos bis
		// ganz nach oben reichen, steht die Seite um genau die Statusleiste
		// gescrollt, und das Karussell ist so hoch wie der ganze Bildschirm
		// (styles.css, html.bars)
		if (statusleiste) {
			const root = document.documentElement;
			let sb = 0;
			const pin = () => {
				if (Math.abs(scrollY - sb) > 0.5) scrollTo(0, sb);
			};
			const fit = () => {
				const l = statusleiste();
				root.classList.toggle("bars", l.hoch);
				sb = l.sb;
				if (l.hoch) root.style.setProperty("--screen-h", `${l.h}px`);
				root.style.setProperty("--sb", `${sb}px`);
				pin();
			};
			if ("scrollRestoration" in history) history.scrollRestoration = "manual";
			fit();
			addEventListener("resize", fit);
			addEventListener("pageshow", fit);
			addEventListener("load", pin);
			addEventListener("scroll", pin, { passive: true });
			addEventListener("hashchange", () => requestAnimationFrame(pin));
		}

		// Handy: die Pfeile stehen mittig zwischen der Kopfleiste und dem
		// Titelblock unten (Titel, Knöpfe), nicht mittig im ganzen Bildschirm
		// (styles.css, --pfeil-y). Der Titel ist je Projekt verschieden hoch
		const kopf = document.querySelector(".topbar .wordmark");
		if (kopf && window.ResizeObserver) {
			const pfeile = () => {
				// Projekte und Karussell beginnen oben gleich
				const oben = kopf.getBoundingClientRect().bottom - deck.getBoundingClientRect().top;
				for (const h of heroes) {
					// Lage im Projekt (offsetTop: ohne das Hereinfahren)
					let unten = Infinity;
					for (const el of h.querySelectorAll(":scope > h1, :scope > .pill")) unten = Math.min(unten, el.offsetTop);
					if (unten < Infinity) h.style.setProperty("--pfeil-y", `${Math.round((oben + unten) / 2)}px`);
				}
			};
			const ro = new ResizeObserver(pfeile);
			ro.observe(kopf.closest(".topbar"));
			for (const h of heroes) {
				ro.observe(h);
				const t = h.querySelector(":scope > h1");
				if (t) ro.observe(t);
			}
		}

		// Mini-Feld (die Musik läuft weiter, siehe musik): passt es unten
		// nicht zwischen Titel und Knöpfe, steht es über ihnen, eine Lücke
		// höher (styles.css, --mini-hoch). Gemessen über alle Projekte,
		// damit es beim Blättern nicht springt. Das Lot steht, wo das Feld
		// sonst stünde, ohne dessen Ein- und Ausblenden
		const mini = document.querySelector(".hoer-mini");
		if (mini && window.ResizeObserver) {
			const lot = document.createElement("div");
			lot.className = "hoer-mini-lot";
			lot.setAttribute("aria-hidden", "true");
			document.body.append(lot);
			const LUECKE = 12;
			const platz = () => {
				if (signal.aborted || !mini.offsetWidth) return;
				const mitte = document.documentElement.clientWidth / 2;
				const l = mitte - mini.offsetWidth / 2 - LUECKE;
				const r = mitte + mini.offsetWidth / 2 + LUECKE;
				// Lage im Projekt (offsetTop: ohne das Hereinfahren)
				let oben = Infinity;
				for (const h of heroes) {
					for (const el of h.querySelectorAll(":scope > h1, :scope > .pill")) {
						if (el.offsetLeft < r && el.offsetLeft + el.offsetWidth > l) oben = Math.min(oben, el.offsetTop);
					}
				}
				const hoch = oben < Infinity ? lot.getBoundingClientRect().top - (deck.getBoundingClientRect().top + oben - LUECKE) : 0;
				document.body.style.setProperty("--mini-hoch", `${Math.max(0, Math.round(hoch))}px`);
			};
			const ro = new ResizeObserver(platz);
			ro.observe(mini);
			for (const h of heroes) {
				ro.observe(h);
				const t = h.querySelector(":scope > h1");
				if (t) ro.observe(t);
			}
			// die nächste Seite: das Feld rückt wieder nach unten
			signal.addEventListener("abort", () => document.body.style.removeProperty("--mini-hoch"));
		}
	})();

	// Ladebild (styles.css, .lader): deckt das Laden ab, bis die Seite
	// wirklich fertig ist — das sichtbare Video läuft, und von jedem anderen
	// Projekt sind Standbild und die ersten Sekunden Video da (Vorlauf, siehe
	// Projekt-Karussell). Man sieht nie Standbild und Warten, auch nicht beim
	// Weiterblättern. Solange zählt der Stand in voller Breite bis 100 %, und
	// über der Zahl liegt eine extreme Fassung des Rand-Effekts (eigener
	// Shader, gleicher Aufbau wie der der Seite, nur überall und viel
	// stärker). Ist alles da, dreht sich der Effekt heraus, die Zahl blendet
	// aus, und das Ladebild blendet dabei direkt auf die fertige Seite über
	// (auf der Design-Seite läuft darunter schon das erste Video).
	// Beim ersten Besuch je Sitzung zählt es mindestens 5 s lang hoch, auch
	// wenn schon alles da ist: die Animation soll man sehen. Dabei nie
	// gleichmäßig, sondern in Schüben, und dazwischen bleibt die Zahl bei
	// jedes Mal anderen, ungleich verteilten Zahlen stehen (takt); nach
	// spätestens 15 s geht es auf jeden Fall auf
	// (dann dreht sich an noch ladenden Videos der kleine Ladering). Ist es
	// einmal aufgegangen, kommt es in dieser Sitzung nicht wieder (Musik und
	// zurück, neu laden): dann liegt alles im Browser-Cache bzw. die Videos
	// im Zwischenspeicher (sw.js; Kopf von design.html). Kommt man über Musik
	// oder Text auf die Website, läuft das Ladebild dort und lädt den
	// Designbereich vor (siehe "fremd")
	(() => {
		const el = document.querySelector(".lader");
		if (!el) return;
		if (document.documentElement.classList.contains("geladen")) return el.remove();
		// das Script übernimmt: keine Notabschaltung per CSS mehr
		el.style.animation = "none";
		const deck = document.querySelector("main.deck");
		// Musik und Text am iPhone: auch dort bis unter die Leisten wie auf der
		// Design-Seite (die steht ohnehin um die Statusleiste gescrollt). Feste
		// Flächen zeichnet Safari 26 nicht unter die Leisten: das Ladebild liegt
		// deshalb oben in der Seite, die solange oben einen Rand in Höhe der
		// Statusleiste bekommt und um genau ihn gescrollt steht (styles.css,
		// html.lader-oben). Ist das Ladebild weg, fallen Rand und Scroll im
		// selben Bild weg — der Inhalt bleibt, wo er war
		let obenAus = null;
		const leiste = !deck && statusleiste?.();
		if (leiste?.hoch) {
			const root = document.documentElement;
			root.style.setProperty("--sb", `${leiste.sb}px`);
			root.style.setProperty("--screen-h", `${leiste.h}px`);
			root.classList.add("lader-oben");
			const pin = () => {
				if (Math.abs(scrollY - leiste.sb) > 0.5) scrollTo(0, leiste.sb);
			};
			pin();
			addEventListener("scroll", pin, { passive: true });
			addEventListener("load", pin);
			obenAus = () => {
				removeEventListener("scroll", pin);
				removeEventListener("load", pin);
				root.classList.remove("lader-oben");
				root.style.removeProperty("--sb");
				root.style.removeProperty("--screen-h");
				scrollTo(0, 0);
			};
		}
		const cv = el.querySelector(".lader-bild");
		const wert = el.querySelector(".lader-wert");
		let erst = true;
		try {
			erst = !sessionStorage.getItem("lader");
			sessionStorage.setItem("lader", "1");
		} catch {}
		const MIN = reduceMotion ? 0 : erst ? 5000 : 500;
		const MAX = 15000;
		const RUHE = reduceMotion ? 0 : 2000; // ms, bis sich der Effekt herausgedreht hat
		const DREH_ZAHL = 0.15; // Anteil der Drehung bei der Zahl (das Bild darunter: voll)
		// Wie weit die Zahl nach t ms höchstens sein darf (0 … 1, bei MIN genau
		// 1): sie hält bei 0, springt in kurzen Schüben weiter und bleibt
		// dazwischen stehen, mal kurz, einmal lange. Bei welchen Zahlen und wie
		// lange, ist bei jedem Laden anders. Ist das Laden langsamer, zählt der
		// echte Stand
		const takt = (() => {
			if (!MIN) return () => 1;
			const zufall = (a, b) => a + Math.random() * (b - a);
			const summe = (xs) => xs.reduce((a, b) => a + b, 0);
			// Haltepunkte: 0, dazwischen 4 bis 6 zufällige Zahlen (bei kurzem MIN
			// nur eine) ohne jede Ordnung — mal dicht beieinander, mal weit
			// auseinander, nur nie näher als 3 —, zuletzt 100
			const k = MIN < 2000 ? 1 : 4 + Math.floor(Math.random() * 3);
			let zahlen = [];
			for (let versuch = 0; versuch < 50; versuch++) {
				zahlen = Array.from({ length: k }, () => 3 + Math.floor(Math.random() * 95)).sort((a, b) => a - b);
				if (zahlen.every((z, i) => !i || z - zahlen[i - 1] >= 3)) break;
			}
			// eine halbe Stelle darüber, damit genau diese Zahl dasteht
			const stopps = [0, ...zahlen.map((z) => (z + 0.5) / 100), 1];
			// Schübe: je weiter, desto länger, zusammen höchstens 40 % von MIN
			let schuebe = stopps.slice(1).map((s, i) => Math.max(120, (s - stopps[i]) * 1400));
			const zug = Math.min(1, (0.4 * MIN) / summe(schuebe));
			schuebe = schuebe.map((x) => x * zug);
			// den Rest teilen sich die Halte: der bei 0 kurz, einer lang, die
			// anderen mal kaum, mal deutlich
			const lang = 1 + Math.floor(Math.random() * k);
			const gewichte = schuebe.map((_, i) => (i === 0 ? zufall(0.3, 0.6) : i === lang ? zufall(1.6, 2.2) : zufall(0.25, 1.3)));
			const rest = MIN - summe(schuebe);
			const halte = gewichte.map((g) => (rest * g) / summe(gewichte));
			return (t) => {
				let a = 0;
				for (let i = 0; i <= k; i++) {
					a += halte[i];
					if (t < a) return stopps[i];
					if (t < a + schuebe[i]) {
						const x = (t - a) / schuebe[i];
						return stopps[i] + (stopps[i + 1] - stopps[i]) * (1 - Math.pow(1 - x, 3));
					}
					a += schuebe[i];
				}
				return 1;
			};
		})();

		// --- Bild: eigener WebGL-Kontext für die ganze Fläche ---
		const gl = cv.getContext("webgl", { antialias: false, alpha: false });
		let prog = null;
		if (gl) {
			const vs = `
				attribute vec2 a;
				varying vec2 v;
				void main() {
					v = vec2(a.x * 0.5 + 0.5, 0.5 - a.y * 0.5);
					gl_Position = vec4(a, 0.0, 1.0);
				}`;
			// wie der Effekt der Seite (siehe oben), mit amt als Regler:
			// 1 = extrem und über die ganze Fläche, 0 = genau wie auf der Seite.
			// Die Mitte liegt auf der Zahl, und sie dreht sich kaum, damit sie
			// gerade bleibt; beim Ausblenden nimmt die Drehung nur ab (kein Hin
			// und Her).
			// Drehung und Spur deutlich, aber nicht so stark, dass sie Kopien
			// übereinanderlegen (Kaleidoskop); was an Stufen bleibt, glättet die
			// leichte CSS-Unschärfe darüber
			const ebene = (name, probe) => `
				vec3 ${name}(vec2 q, vec2 m, float tw, float sp) {
					vec2 p = q - m;
					vec2 e2 = abs(p) * 2.0;
					float e = pow(pow(e2.x, 3.0) + pow(e2.y, 3.0), 1.0 / 3.0) / 1.1;
					float k = mix(smoothstep(0.8, 1.08, e), 0.3 + 0.7 * smoothstep(0.0, 1.0, e), amt);
					float smear = mix(0.015, 0.15, amt);
					float blur = mix(12.0, stark, amt);
					float c = mix(0.006, 0.06, amt) * k;
					vec2 P = rot(vec2(p.x * aspect, p.y), tw * k);
					vec3 col = ${probe}(m + vec2(P.x / aspect, P.y), m, c);
					if (k > 0.0) {
						vec3 acc = vec3(0.0);
						float ws = 0.0;
						float rad = blur * k;
						for (int i = 0; i < 24; i++) {
							float fi = float(i);
							float s = fi / 23.0;
							float ang = fi * 2.39996;
							float rr = sqrt((fi + 0.5) / 24.0) * rad;
							vec2 R = rot(P, sp * k * (s - 0.5)) * (1.0 - smear * k * s);
							vec2 g = m + vec2(R.x / aspect, R.y) + vec2(cos(ang), sin(ang)) * rr * px;
							vec3 x = ${probe}(g, m, c);
							float l = dot(x, vec3(0.299, 0.587, 0.114));
							float w = 1.0 + 2.0 * l * l * l * l;
							acc += x * w;
							ws += w;
						}
						col = mix(col, acc / ws, smoothstep(0.0, 0.35, k));
					}
					return col;
				}`;
			const fs = `
				precision mediump float;
				varying vec2 v;
				// die Zahl (weiß auf durchsichtig, so groß wie die Fläche)
				uniform sampler2D tz;
				uniform float aspect;
				uniform vec2 px;
				uniform float amt;
				// wie stark sich der Wirbel dreht (Script: schwingt beim Zählen
				// langsam, zieht gegen 100 ganz an)
				uniform float welle;
				// Überstand der Leinwand über die Fläche (Anteil je Seite): darüber
				// liegt eine leichte CSS-Unschärfe, die am Rand sonst ins Schwarze zöge
				uniform vec2 rand;
				// Unschärfe-Radius ganz außen bei amt = 1 (CSS-Pixel): wächst mit
				// der Fläche, damit es am Handy aussieht wie am Laptop
				uniform float stark;
				// Anteil der Drehung bei der Zahl
				uniform float dreh;
				// Mitte der Zahl: dort bleibt es ruhig, zu den freien Flächen hin
				// wird es stark
				uniform vec2 mitte;
				// Deckkraft der Zahl
				uniform float zahlA;
				vec2 rot(vec2 P, float th) {
					float cs = cos(th);
					float sn = sin(th);
					return vec2(P.x * cs - P.y * sn, P.x * sn + P.y * cs);
				}
				// mit Farbsaum: Rot etwas weiter außen, Blau weiter innen
				vec3 ziffern(vec2 g, vec2 m, float c) {
					vec2 d = g - m;
					return vec3(
						texture2D(tz, m + d * (1.0 + c)).a,
						texture2D(tz, g).a,
						texture2D(tz, m + d * (1.0 - c)).a
					);
				}
				${ebene("zahlEbene", "ziffern")}
				void main() {
					vec2 q = v * (1.0 + 2.0 * rand) - rand;
					vec3 col = vec3(20.0 / 255.0);
					if (zahlA > 0.0) {
						vec3 z = zahlEbene(q, mitte, mix(0.02, welle * dreh, amt), mix(0.006, 0.25 * dreh, amt));
						col = mix(col, vec3(1.0), zahlA * z);
					}
					gl_FragColor = vec4(col, 1.0);
				}`;
			const sh = (type, s) => {
				const x = gl.createShader(type);
				gl.shaderSource(x, s);
				gl.compileShader(x);
				return gl.getShaderParameter(x, gl.COMPILE_STATUS) ? x : null;
			};
			const a = sh(gl.VERTEX_SHADER, vs);
			const b = sh(gl.FRAGMENT_SHADER, fs);
			if (a && b) {
				prog = gl.createProgram();
				gl.attachShader(prog, a);
				gl.attachShader(prog, b);
				gl.linkProgram(prog);
				if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) prog = null;
			}
			if (prog) {
				gl.useProgram(prog);
				gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
				gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
				const loc = gl.getAttribLocation(prog, "a");
				gl.enableVertexAttribArray(loc);
				gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
				// die Zahl (bis sie gezeichnet ist: durchsichtig)
				gl.activeTexture(gl.TEXTURE0);
				gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
				gl.uniform1i(gl.getUniformLocation(prog, "tz"), 0);
			}
		}
		const U = (n) => (prog ? gl.getUniformLocation(prog, n) : null);
		const uAspect = U("aspect");
		const uPx = U("px");
		const uAmt = U("amt");
		const uWelle = U("welle");
		const uRand = U("rand");
		const uStark = U("stark");
		const uDreh = U("dreh");
		const uMitte = U("mitte");
		const uZahlA = U("zahlA");
		// Mitte der Zahl (0…1), zeichneZahl setzt sie
		let zahlMitte = [0.5, 0.5];
		let zahlDa = false;
		// Auflösung: beim starken Effekt genügt die halbe, erst wenn er sich
		// beruhigt, wird es schärfer (sonst rechnet die Grafikkarte zu viel).
		// Darüber eine leichte CSS-Unschärfe (gut 1 % der kürzeren Seite), die
		// die Spur glättet und mit dem Effekt abnimmt; die Leinwand ragt dafür
		// um das Dreifache über den Rand (--rand), damit die Unschärfe dort
		// nicht ins Schwarze zieht
		let randPx = -1;
		const zeichneBild = (amt, welle, zahlA) => {
			const W = el.clientWidth;
			const H = el.clientHeight;
			if (!zahlDa || !W || !H) return;
			const weich = Math.round(Math.min(W, H) * 0.012);
			const M = weich * 3;
			if (M !== randPx) el.style.setProperty("--rand", `${(randPx = M)}px`);
			cv.style.filter = amt > 0.01 ? `blur(${(weich * amt).toFixed(1)}px)` : "none";
			const f = amt > 0.9 ? 0.5 : amt > 0.4 ? 1 : Math.min(devicePixelRatio || 1, 1.5);
			const RW = Math.max(1, Math.round((W + 2 * M) * f));
			const RH = Math.max(1, Math.round((H + 2 * M) * f));
			if (cv.width !== RW || cv.height !== RH) {
				cv.width = RW;
				cv.height = RH;
			}
			gl.viewport(0, 0, RW, RH);
			gl.uniform1f(uAspect, W / H);
			gl.uniform2f(uPx, 1 / W, 1 / H);
			gl.uniform1f(uAmt, amt);
			gl.uniform1f(uWelle, welle);
			gl.uniform2f(uRand, M / W, M / H);
			gl.uniform1f(uStark, Math.min(W, H) * 0.04);
			gl.uniform1f(uDreh, DREH_ZAHL);
			gl.uniform2f(uMitte, zahlMitte[0], zahlMitte[1]);
			gl.uniform1f(uZahlA, zahlA);
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
			cv.classList.add("an");
		};

		// --- die Zahl: in voller Breite in ein Bild gezeichnet, das durch den
		// Effekt läuft. Die Zahl im HTML zeigt sich nur ohne WebGL ---
		const zahlEl = el.querySelector(".lader-zahl");
		const zahlBild = document.createElement("canvas");
		const zx = zahlBild.getContext("2d");
		if (prog && zx) el.classList.add("gl");
		// mit der Schrift der Seite zeichnen; kommt sie nicht, nach 1 s mit der
		// Ersatzschrift
		let schriftDa = !document.fonts;
		if (!schriftDa) {
			const da = () => (schriftDa = true);
			document.fonts.load('400 100px "Neue Montreal"').then(da, da);
			setTimeout(da, 1000);
		}
		// die Zahl allein, weiß auf durchsichtig (das Bild darunter kommt erst
		// im Effekt dazu, mit eigener Drehung)
		const zeichneZahl = (text) => {
			const W = el.clientWidth;
			const H = el.clientHeight;
			// halbe Auflösung genügt, der Effekt verwischt ohnehin
			const w = Math.max(1, Math.round(W * 0.5));
			const h = Math.max(1, Math.round(H * 0.5));
			if (zahlBild.width !== w || zahlBild.height !== h) {
				zahlBild.width = w;
				zahlBild.height = h;
			}
			// links unten wie die Zahl im HTML (Seitenrand; unten dazu der Teil
			// unter der Leiste am Handy)
			const zs = getComputedStyle(zahlEl);
			const links = (parseFloat(zs.left) || 0) * 0.5;
			const unten = (parseFloat(zs.bottom) || 0) * 0.5;
			zx.clearRect(0, 0, w, h);
			// Ziffern in gleich breiten Feldern (wie tabular-nums), eng gesetzt
			// (-0.05em) und das Prozentzeichen mit kleinem Abstand: zweistellig
			// füllt die Zahl die Breite, die 100 wird so weit kleiner, dass sie passt
			zx.font = '400 100px "Neue Montreal"';
			let feld = 0;
			for (let i = 0; i < 10; i++) feld = Math.max(feld, zx.measureText(String(i)).width);
			const prozent = zx.measureText("%").width;
			const breite = (n) => n * (feld - 5) + 4 + prozent;
			const frei = w - 2 * links;
			const stellen = text.length;
			const groesse = (100 * frei) / Math.max(breite(2), breite(stellen));
			const s = groesse / 100;
			zx.font = `400 ${groesse}px "Neue Montreal"`;
			zx.fillStyle = "#fff";
			zx.textBaseline = "alphabetic";
			const grund = h - unten;
			zx.textAlign = "center";
			let x = links;
			for (const ch of text) {
				zx.fillText(ch, x + (feld * s) / 2, grund);
				x += (feld - 5) * s;
			}
			zx.textAlign = "left";
			zx.fillText("%", x + 4 * s, grund);
			// die Mitte der Zahl: dort liegt die ruhige Mitte des Effekts
			const hoehe = zx.measureText("0").actualBoundingBoxAscent;
			zahlMitte = [(links + (breite(stellen) * s) / 2) / w, (grund - hoehe / 2) / h];
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, zahlBild);
			zahlDa = true;
		};
		// ein Bild laden (landet so im Browser-Cache)
		const bildLaden = (url) =>
			new Promise((fertig) => {
				const img = new Image();
				img.decoding = "async";
				img.fetchPriority = "low";
				img.onload = img.onerror = () => fertig();
				img.src = url;
			});

		// --- Musik und Text: das Ladebild lädt den Designbereich vor ---
		// Die Design-Seite holen, daraus die Standbilder und von jedem Projekt
		// das erste Bild bzw. die ersten Sekunden des ersten Videos (gut so viel
		// wie der Vorlauf dort), die Videos über den Zwischenspeicher (sw.js):
		// nur dort bleiben sie auch über den Seitenwechsel. Klickt man danach
		// auf Design, steht es sofort, ohne Ladebild
		const fremd =
			!deck &&
			(() => {
				const STUECK = 1 << 20; // wie in sw.js
				const SEK = 4.5;
				let seite = 0;
				let bilderDa = 0;
				let bilderAlle = 0;
				const videos = [];
				let fertig = false;
				// steuert sw.js die Seite? Beim allerersten Besuch erst, wenn er
				// eingerichtet ist (ohne ihn bleiben Videos nicht über den Wechsel)
				const gesteuert = () =>
					new Promise((ja) => {
						const sw = navigator.serviceWorker;
						if (!sw) return ja(false);
						if (sw.controller) return ja(true);
						const t = setTimeout(() => ja(!!sw.controller), 4000);
						sw.addEventListener(
							"controllerchange",
							() => {
								clearTimeout(t);
								ja(true);
							},
							{ once: true }
						);
						// läuft er schon, ohne diese Seite zu steuern: darum bitten
						sw.ready.then((r) => r.active?.postMessage("uebernehmen")).catch(() => {});
					});
				// Länge eines Videos in Sekunden aus seinem Kopf (mvhd), sonst 0
				const laenge = (buf) => {
					const b = new Uint8Array(buf);
					for (let i = 4; i + 36 < b.length; i++) {
						if (b[i] !== 0x6d || b[i + 1] !== 0x76 || b[i + 2] !== 0x68 || b[i + 3] !== 0x64) continue;
						const dv = new DataView(buf, i + 4);
						const v1 = dv.getUint8(0) === 1;
						const skala = dv.getUint32(v1 ? 20 : 12);
						const dauer = v1 ? dv.getUint32(24) * 2 ** 32 + dv.getUint32(28) : dv.getUint32(16);
						return skala ? dauer / skala : 0;
					}
					return 0;
				};
				const stueck = async (pfad, k) => {
					const r = await fetch(pfad, { headers: { range: `bytes=${k * STUECK}-${(k + 1) * STUECK - 1}` } });
					return r.status === 206 ? r : null;
				};
				// erst das erste Stück (Kopf mit der Länge), dann so viele, wie die
				// ersten Sekunden brauchen
				const videoVorladen = async (x) => {
					const r0 = await stueck(x.pfad, 0);
					if (!r0) return;
					const gesamt = Number(/\/(\d+)$/.exec(r0.headers.get("content-range") || "")?.[1]) || 0;
					const dauer = laenge(await r0.arrayBuffer());
					const bytes = dauer && gesamt ? (gesamt / dauer) * SEK + 65536 : 3 * STUECK;
					x.noetig = Math.max(1, Math.min(Math.ceil(bytes / STUECK), gesamt ? Math.ceil(gesamt / STUECK) : 3));
					x.da = 1;
					for (let k = 1; k < x.noetig; k++) {
						const r = await stueck(x.pfad, k);
						if (!r) return;
						await r.arrayBuffer();
						x.da = k + 1;
					}
				};
				(async () => {
					try {
						const sw = await gesteuert();
						const doc = new DOMParser().parseFromString(await (await fetch("/")).text(), "text/html");
						seite = 1;
						// wie die Seite selbst: hochkant die Hochformat-Fassungen
						const hoch = matchMedia("(orientation: portrait)").matches;
						const poster = new Set();
						const erstesBild = [];
						// (im HTML noch main.snap, zum Karussell wird es erst im Script)
						for (const h of doc.querySelectorAll("main > .hero")) {
							for (const v of h.querySelectorAll(".slides > figure video")) {
								const p = (hoch && v.dataset.portraitPoster) || v.dataset.poster;
								if (p) poster.add(p);
							}
							const m = h.querySelector(".slides > figure")?.querySelector("video, img");
							if (m?.tagName === "VIDEO") {
								const src = (hoch && m.dataset.portrait) || m.getAttribute("src");
								if (src && sw) videos.push({ pfad: new URL(src, location.href).pathname, da: 0, noetig: 1 });
							} else if (m) {
								const src = m.dataset.src || m.getAttribute("src");
								if (src) erstesBild.push(src);
							}
						}
						bilderAlle = poster.size + erstesBild.length;
						const gezaehlt = (p) => p.then(() => bilderDa++);
						await Promise.all([
							...[...poster, ...erstesBild].map((u) => gezaehlt(bildLaden(u))),
							...videos.map((x) => videoVorladen(x).catch(() => {})),
						]);
					} catch {}
					fertig = true;
				})();
				return {
					stand: () => {
						if (fertig) return 1;
						const schrift = !document.fonts || document.fonts.status === "loaded";
						const b = bilderAlle ? bilderDa / bilderAlle : 0;
						const v = videos.length ? videos.reduce((s, x) => s + Math.min(1, x.da / x.noetig), 0) / videos.length : 0;
						return Math.min(0.99, (schrift ? 0.1 : 0) + 0.1 * seite + 0.3 * b + 0.5 * v);
					},
				};
			})();

		// --- Ablauf ---
		const stand = (t) => (deck?.ladestand ? deck.ladestand(t) : fremd ? fremd.stand() : 1);
		const t0 = performance.now();
		let d = 0;
		let zahl = -1;
		let gezeichnet = "";
		let ruhigAb = 0;
		const schritt = (now) => {
			const t = now - t0;
			if (!ruhigAb) {
				const z = t > MAX ? 1 : stand(t);
				// weich hinterher, nie zurück, nicht schneller als der Takt
				d += Math.max(0, z - d) * (z >= 1 ? 0.14 : 0.06);
				d = Math.min(d, takt(t));
				const n = z >= 1 && d > 0.995 ? 100 : Math.min(99, Math.floor(d * 100));
				if (n !== zahl) wert.textContent = String((zahl = n));
				if (n === 100) {
					ruhigAb = now;
					ruhig();
				}
			}
			// fertig: der Effekt dreht sich heraus (bis zur Stärke der Seite),
			// die Zahl blendet dabei aus, und das Ladebild blendet gleich mit
			// aus — direkt auf die Seite, wie sie bleibt (auf der Design-Seite
			// läuft darunter schon das erste Video)
			const k = ruhigAb ? (RUHE ? Math.min(1, (now - ruhigAb) / RUHE) : 1) : 0;
			if (ruhigAb && !el.classList.contains("auf")) auf();
			if (!el.isConnected || (ruhigAb && k >= 1 && !prog)) return;
			if (prog && schriftDa) {
				const amt = 1 - (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
				// die Zahl neu zeichnen, wenn sie sich oder die Fläche ändert; der
				// Effekt läuft jedes Bild
				const jetzt = `${zahl} ${el.clientWidth}x${el.clientHeight}`;
				if (jetzt !== gezeichnet) {
					gezeichnet = jetzt;
					zeichneZahl(String(zahl));
				}
				const zahlA = ruhigAb ? Math.max(0, 1 - k * 2.5) : 1;
				// beim Zählen schwingt der Wirbel langsam; ab 80 % zieht er bis
				// ganz an, damit er sich bei 100 sichtbar gerade dreht, egal wo
				// die Welle gerade steht (sonst stand sie nach 6 s fast gerade).
				// Danach steht sie still: beim Herausdrehen dreht sich alles nur
				// in eine Richtung
				const zeit = reduceMotion ? 0 : ((ruhigAb || now) - t0) / 1000;
				const welle = 0.25 + 0.11 * Math.sin(zeit * 0.9);
				const an = Math.min(1, Math.max(0, (d - 0.8) / 0.2));
				zeichneBild(amt, welle + (0.36 - welle) * an * an * (3 - 2 * an), zahlA);
			}
			if (ruhigAb && k >= 1) return;
			requestAnimationFrame(schritt);
		};
		const ruhig = () => {
			try {
				sessionStorage.setItem("lader", "fertig");
			} catch {}
			// Angespieltes zurück auf Anfang, bevor man etwas sieht
			deck?.vorlaufEnde?.();
			el.classList.add("ruhig");
		};
		const auf = () => {
			el.classList.add("auf");
			// danach ganz raus (nach dem Ausblenden, styles.css: 1,6 s): Safari
			// zählt feste Flächen am Rand sonst als Leiste
			setTimeout(() => {
				el.remove();
				obenAus?.();
			}, 1700);
		};
		requestAnimationFrame(schritt);
	})();
}

wechsel.starten(seiteAn);
