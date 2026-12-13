// Hauptwort-Prüfung für das Schreibprogramm. Liest das Hunspell-Wörterbuch
// (de.aff.txt/de.dic.txt) und beantwortet nur eine Frage: gibt es ein klein
// getipptes Wort ausschließlich großgeschrieben? Keine Grammatik — Wörter,
// die es auch klein gibt (antworten, träume, essen, weg), bleiben klein.
(function (wurzel) {
	// Flags des Wörterbuchs (siehe de.aff.txt)
	const NUR_IM_KOMPOSITUM = "o";
	const BRAUCHT_AFFIX = "h";
	const VERBOTEN = "d";
	const KOMPOSITUM_ENDE = "z";
	const ZIRKUMFIX = "f";

	// Endungen, die fast nur Hauptwörter haben; gilt nur für unbekannte Wörter
	const ENDUNG =
		/(ung|ungen|heit|heiten|keit|keiten|schaft|schaften|nis|nisse|nissen|tum|tümer|ling|linge|lingen|tät|täten|ion|ionen|ismus|ismen)$/;
	// Fugenlaute zwischen den Teilen zusammengesetzter Wörter
	const FUGE = ["s", "es", "n", "en", "e", "er", "ens"];
	// Begleiter: danach kommt (oft über Adjektive) ein Hauptwort
	const BEGLEITER = new Set(
		(
			"der die das den dem des ein eine einen einem einer eines " +
			"kein keine keinen keinem keiner keines mein meine meinen meinem meiner meines " +
			"dein deine deinen deinem deiner deines sein seine seinen seinem seiner seines " +
			"ihr ihre ihren ihrem ihrer ihres unser unsere unseren unserem unserer unseres " +
			"euer eure euren eurem eurer eures diese diesen diesem dieser dieses " +
			"jede jeden jedem jeder jedes jene jenen jenem jener jenes " +
			"manche manchen manchem mancher manches welche welchen welchem welcher welches " +
			"solche solchen solchem solcher solches am im ins vom zum zur beim ans aufs durchs fürs ums"
		).split(" ")
	);
	// Begleiter, die auch Pronomen sein können ("die haben", "das essen
	// wir"): danach bleibt eine Verb-Grundform klein
	const AUCH_PRONOMEN = new Set(
		(
			"der die das den dem diese diesen diesem dieser dieses jene jenen jenem jener jenes " +
			"manche manchen manchem mancher manches welche welchen welchem welcher welches " +
			"solche solchen solchem solcher solches"
		).split(" ")
	);
	// Hauptwörter, die das Wörterbuch nur als Wortanfang kennt (Morgenrot),
	// nicht als eigenes Wort: zählen wie zweideutige (am Morgen / bis morgen)
	const AUCH_GROSS = new Set(["morgen"]);
	// Markierungen im Wörterbuch: A/C Adjektivendungen, D I V W X Y Verben
	const ADJEKTIV = /[AC]/;
	const VERB = /[DIVWXY]/;

	function laden(affText, dicText) {
		const sfx = new Map();
		const pfx = new Map();
		const kreuz = new Map();
		let maxS = 0;
		let maxP = 0;
		for (const zeile of affText.split("\n")) {
			const t = zeile.trim().split(/\s+/);
			if (t[0] !== "SFX" && t[0] !== "PFX") continue;
			if (t.length === 4 && (t[2] === "Y" || t[2] === "N") && /^\d+$/.test(t[3])) {
				kreuz.set(t[0] + t[1], t[2] === "Y");
				continue;
			}
			if (t.length < 5) continue;
			const [add, cont = ""] = t[3].split("/");
			const regel = {
				flag: t[1],
				strip: t[2] === "0" ? "" : t[2],
				add: add === "0" ? "" : add,
				cont,
				kreuz: kreuz.get(t[0] + t[1]) === true,
				cond:
					t[4] === "."
						? null
						: new RegExp(t[0] === "SFX" ? "(?:" + t[4] + ")$" : "^(?:" + t[4] + ")", "u"),
			};
			const ziel = t[0] === "SFX" ? sfx : pfx;
			if (!ziel.has(regel.add)) ziel.set(regel.add, []);
			ziel.get(regel.add).push(regel);
			if (t[0] === "SFX") maxS = Math.max(maxS, regel.add.length);
			else maxP = Math.max(maxP, regel.add.length);
		}

		const staemme = new Map();
		for (const zeile of dicText.split("\n")) {
			if (!zeile || /^\s/.test(zeile)) continue;
			const schnitt = zeile.indexOf("/");
			const wort = (schnitt < 0 ? zeile : zeile.slice(0, schnitt)).trim();
			const flags = schnitt < 0 ? "" : zeile.slice(schnitt + 1).trim().split(/\s/)[0];
			if (!wort || /^\d+$/.test(wort)) continue;
			if (!staemme.has(wort)) staemme.set(wort, []);
			staemme.get(wort).push(flags);
		}

		const passt = (r, stamm) => !r.cond || r.cond.test(stamm);

		// Gibt es eine Ableitung von wort, deren Stamm-Flags ok(flags,
		// mitAffix, fortsetzung) erfüllen? Ohne Affix, mit Suffix, mit
		// Präfix und mit Präfix und Suffix zusammen.
		function finde(wort, ok) {
			const direkt = staemme.get(wort);
			if (direkt) for (const f of direkt) if (ok(f, false, "")) return true;
			// n = 0 sind Regeln, die nur etwas wegnehmen (träumen -> träume)
			for (let n = 0; n <= Math.min(maxS, wort.length - 1); n++) {
				const regeln = sfx.get(wort.slice(wort.length - n));
				if (!regeln) continue;
				const rest = wort.slice(0, wort.length - n);
				for (const r of regeln) {
					const stamm = rest + r.strip;
					if (!passt(r, stamm)) continue;
					const es = staemme.get(stamm);
					if (es) for (const f of es) if (f.includes(r.flag) && ok(f, true, r.cont)) return true;
				}
			}
			for (let n = 0; n <= Math.min(maxP, wort.length - 1); n++) {
				const regeln = pfx.get(wort.slice(0, n));
				if (!regeln) continue;
				const rest = wort.slice(n);
				for (const p of regeln) {
					const stamm = p.strip + rest;
					if (passt(p, stamm)) {
						const es = staemme.get(stamm);
						if (es) for (const f of es) if (f.includes(p.flag) && ok(f, true, p.cont)) return true;
					}
					if (!p.kreuz) continue;
					for (let m = 0; m <= Math.min(maxS, stamm.length - 1); m++) {
						const sRegeln = sfx.get(stamm.slice(stamm.length - m));
						if (!sRegeln) continue;
						const sRest = stamm.slice(0, stamm.length - m);
						for (const s of sRegeln) {
							if (!s.kreuz) continue;
							const basis = sRest + s.strip;
							if (!passt(s, basis) || !passt(p, basis)) continue;
							const es = staemme.get(basis);
							if (!es) continue;
							for (const f of es)
								if (f.includes(p.flag) && f.includes(s.flag) && ok(f, true, p.cont + s.cont))
									return true;
						}
					}
				}
			}
			return false;
		}

		// ein eigenständiges Wort: kein Teil, der nur in Zusammensetzungen
		// vorkommt, nichts Verbotenes, kein Stamm, der ein Affix braucht
		const eigenstaendig = (f, mitAffix, fort) =>
			!f.includes(NUR_IM_KOMPOSITUM) &&
			!f.includes(VERBOTEN) &&
			!(!mitAffix && f.includes(BRAUCHT_AFFIX)) &&
			!fort.includes(NUR_IM_KOMPOSITUM) &&
			!fort.includes(ZIRKUMFIX);
		const gross = (w) => w.charAt(0).toUpperCase() + w.slice(1);
		const klein = (w) => finde(w, eigenstaendig);
		const grossGibt = (w) => finde(gross(w), eigenstaendig);
		const irgendwie = (w) => finde(w, () => true) || finde(gross(w), () => true);

		// Vorderteil eines zusammengesetzten Worts: ein bekanntes Wort,
		// eins mit Fugenlaut, oder selbst wieder zusammengesetzt
		function kopfOk(kopf, tiefe) {
			if (kopf.length < 3) return false;
			if (irgendwie(kopf)) return true;
			for (const fuge of FUGE)
				if (kopf.length - fuge.length >= 3 && kopf.endsWith(fuge) && irgendwie(kopf.slice(0, -fuge.length)))
					return true;
			if (tiefe >= 2) return false;
			for (let i = 3; i <= kopf.length - 3; i++)
				if (kopfOk(kopf.slice(0, i), tiefe + 1) && kopfOk(kopf.slice(i), tiefe + 1)) return true;
			return false;
		}

		// ein gebeugtes Adjektiv (kalten, hoffnungslose, allen): danach
		// folgt so gut wie immer ein Hauptwort
		const adjektivGebeugt = (w) =>
			finde(w, (f, mitAffix, fort) => mitAffix && ADJEKTIV.test(f) && eigenstaendig(f, mitAffix, fort));
		// klein auch die Grundform eines Verbs (leben, haben, antworten):
		// nach "das"/"die" bleibt das offen (das Leben / die haben)
		const grundformVerb = (w) => (staemme.get(w) || []).some((f) => VERB.test(f) && !f.includes(NUR_IM_KOMPOSITUM));

		// vorher: die Wörter davor, das nächste zuerst
		function hauptwort(w, vorher = []) {
			if (w.length < 2 || !/^[a-zäöüß]+$/.test(w)) return false;
			if (klein(w)) {
				// zweideutig (Sonne/sonne): nur der Zusammenhang entscheidet
				if ((!grossGibt(w) && !AUCH_GROSS.has(w)) || !vorher.length) return false;
				// selbst ein gebeugtes Adjektiv (die arme Frau, die liebe
				// Frau): ohne das nächste Wort nicht zu entscheiden
				if (adjektivGebeugt(w)) return false;
				const davor = vorher[0].toLowerCase();
				if (adjektivGebeugt(davor)) return true;
				if (!BEGLEITER.has(davor)) return false;
				return !AUCH_PRONOMEN.has(davor) || !grundformVerb(w);
			}
			if (grossGibt(w)) return true;
			// unbekannt, vielleicht zusammengesetzt: der längste bekannte
			// hintere Teil entscheidet (Lebensabschnitt -> Abschnitt)
			if (w.length >= 6) {
				for (let i = 3; i <= w.length - 3; i++) {
					const hinten = w.slice(i);
					const g = grossGibt(hinten);
					const k = klein(hinten);
					if (!g && !k) continue;
					if (!kopfOk(w.slice(0, i), 0)) continue;
					if (g && !k) return true;
					// beides möglich: das Wörterbuch hat für Hauptwörter
					// eigene kleine Endformen fürs Zusammensetzen
					if (g && k) return finde(hinten, (f) => f.includes(KOMPOSITUM_ENDE) && f.includes(NUR_IM_KOMPOSITUM));
					return false;
				}
			}
			return w.length >= 6 && ENDUNG.test(w);
		}

		return { hauptwort, klein, grossGibt };
	}

	wurzel.Hauptwort = { laden };
})(typeof self !== "undefined" ? self : globalThis);
