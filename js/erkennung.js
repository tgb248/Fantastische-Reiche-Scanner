// Kartenerkennung (läuft als Web Worker, damit die Oberfläche flüssig bleibt).
//
// 1. Karten finden: über ihren Umriss, sonst über markante Bildpunkte (ORB) im ganzen Foto.
// 2. Ausrichten: Der Rahmen ist auf allen Karten gleich. Seine Merkmalspunkte (rahmen.js) legen
//    jede Karte exakt übereinander, auch wenn sie schief liegt oder ungenau zugeschnitten ist.
// 3. Benennen: Nur vergleichen, was Karten unterscheidet, also Motiv, Name und Text. Der gleiche
//    Rahmen würde sonst fremde Karten ähnlich aussehen lassen.
'use strict';

const REF_W = 400, REF_H = 560;    // Größe, auf die jede Karte gebracht wird
const KW = 100, KH = 140;          // verkleinerte Karte für den Bildvergleich
const RATIO = 0.8;
const MIN_INLIER = 12, MIN_RAHMEN = 14;
const FW = 200, FH = 280;          // feinere Graustufen-Fassung für die Schrift
// Bereiche: x, y, Breite, Höhe, Felder waagrecht/senkrecht, erlaubter Versatz
const MOTIV = { x: 16, y: 25, b: 68, h: 48, fx: 4, fy: 3, versatz: 1 };
const NAME = { x: 60, y: 20, b: 108, h: 26, fx: 3, fy: 1, versatz: 2 };
const TEXT = { x: 26, y: 183, b: 144, h: 66, fx: 3, fy: 2, versatz: 1 };   // ohne die Zeile "BONUS:"
const MIN_WERT = 0.4, SICHER_WERT = 0.55, SICHER_VORSPRUNG = 0.15;

const refs = new Map();            // id -> {pts, desc, bild}
let bereit;
// Nicht mit await laden: das Modul ist selbst "thenable" und würde endlos aufgelöst.
const geladen = new Promise(r => { bereit = r; });
importScripts('rahmen.js', '../vendor/opencv.js');
if (cv.Mat) bereit(); else cv.onRuntimeInitialized = () => bereit();
const rahmenDesc = Uint8Array.from(atob(RAHMEN.desc), c => c.charCodeAt(0));

// Merkt sich OpenCV-Objekte und gibt sie am Ende frei (kein Garbage Collector im WASM-Speicher).
function mitSpeicher(fn) {
  const liste = [];
  try { return fn(o => { liste.push(o); return o; }); }
  finally { liste.forEach(o => o.delete()); }
}

// ORB in Kacheln, damit gemusterte Stellen nicht alle Punkte für sich beanspruchen.
function merkmale(grau, spalten, zeilen, proKachel) {
  return mitSpeicher(m => {
    const orb = m(new cv.ORB(proKachel));
    const ohne = m(new cv.Mat());
    const pts = [], teile = [];
    const kw = grau.cols / spalten, kh = grau.rows / zeilen, rand = 40;
    for (let z = 0; z < zeilen; z++) for (let s = 0; s < spalten; s++) {
      const x0 = Math.floor(s * kw), y0 = Math.floor(z * kh);
      const x1 = Math.floor((s + 1) * kw), y1 = Math.floor((z + 1) * kh);
      const rx = Math.max(0, x0 - rand), ry = Math.max(0, y0 - rand);
      const rect = new cv.Rect(rx, ry, Math.min(grau.cols, x1 + rand) - rx, Math.min(grau.rows, y1 + rand) - ry);
      mitSpeicher(k => {
        const teil = k(grau.roi(rect)), kp = k(new cv.KeyPointVector()), d = k(new cv.Mat());
        orb.detectAndCompute(teil, ohne, kp, d);
        for (let i = 0; i < kp.size(); i++) {
          const p = kp.get(i).pt, x = p.x + rx, y = p.y + ry;
          // Überlappung nicht doppelt zählen, sonst scheitert der Ratio-Test an Zwillingen.
          if (x < x0 || x >= x1 || y < y0 || y >= y1) continue;
          pts.push(x, y);
          teile.push(d.data.slice(i * 32, i * 32 + 32));
        }
      });
    }
    const desc = new Uint8Array(teile.length * 32);
    teile.forEach((t, i) => desc.set(t, i * 32));
    return { pts, desc };
  });
}

function descMat(desc) {
  const mat = new cv.Mat(desc.length / 32, 32, cv.CV_8U);
  mat.data.set(desc);
  return mat;
}

// Bereitet ein ausgerichtetes Kartenbild für den Vergleich auf.
function vorbereitet(rgb) {
  return mitSpeicher(m => {
    const klein = m(new cv.Mat()), fein = m(new cv.Mat()), grau = m(new cv.Mat());
    cv.resize(rgb, klein, new cv.Size(KW, KH), 0, 0, cv.INTER_AREA);
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    cv.resize(grau, fein, new cv.Size(FW, FH), 0, 0, cv.INTER_AREA);
    const farbe = klein.data.slice();
    return { farbe, fein: fein.data.slice(), grob: vorschau(farbe) };
  });
}

// Korrelation eines Feldes, unabhängig von Helligkeit, Kontrast und Farbstich. 1 = gleich.
function korrelation(a, b, kanaele, bw, bh, x0, y0, w, h, dx, dy) {
  let wert = 0;
  for (let c = 0; c < kanaele; c++) {
    let n = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
    for (let y = y0; y < y0 + h; y++) {
      if (y + dy < 0 || y + dy >= bh) continue;
      for (let x = x0; x < x0 + w; x++) {
        if (x + dx < 0 || x + dx >= bw) continue;
        const u = a[(y * bw + x) * kanaele + c], v = b[((y + dy) * bw + x + dx) * kanaele + c];
        n++; sa += u; sb += v; aa += u * u; bb += v * v; ab += u * v;
      }
    }
    const va = Math.max(0, aa - sa * sa / n), vb = Math.max(0, bb - sb * sb / n);
    // Der Zusatz dämpft einfarbige Flächen, in denen nur Rauschen verglichen würde.
    wert += (ab - sa * sb / n) / (Math.sqrt(va * vb) + 12 * n);
  }
  return wert / kanaele;
}

// Bester Wert eines Bereichs im Umkreis. Von den Feldern dürfen einige durch Spiegelung ausfallen.
function bereichswert(a, b, kanaele, bw, bh, r, dx, dy) {
  const w = Math.floor(r.b / r.fx), h = Math.floor(r.h / r.fy), n = Math.ceil(r.fx * r.fy * 0.7);
  let best = -1;
  for (let vy = -r.versatz; vy <= r.versatz; vy++) for (let vx = -r.versatz; vx <= r.versatz; vx++) {
    const felder = [];
    for (let j = 0; j < r.fy; j++) for (let i = 0; i < r.fx; i++) {
      felder.push(korrelation(a, b, kanaele, bw, bh, r.x + i * w, r.y + j * h, w, h, dx + vx, dy + vy));
    }
    felder.sort((p, q) => q - p);
    best = Math.max(best, felder.slice(0, n).reduce((p, q) => p + q, 0) / n);
  }
  return best;
}

// Vergleicht zwei Karten. Was gut lesbar ist, zählt am meisten: Bei Spiegelung im Motiv trägt der Name.
function vergleiche(ref, bild, dx, dy) {
  const [a, b, c] = [
    bereichswert(ref.farbe, bild.farbe, 3, KW, KH, MOTIV, dx, dy),
    bereichswert(ref.fein, bild.fein, 1, FW, FH, NAME, dx * 2, dy * 2),
    bereichswert(ref.fein, bild.fein, 1, FW, FH, TEXT, dx * 2, dy * 2),
  ].sort((p, q) => q - p);
  return 0.5 * a + 0.35 * b + 0.15 * c;
}

// Motiv in Graustufen und halber Größe, für die schnelle Vorauswahl.
const VW = KW / 2, VH = KH / 2, VM = { x: 8, y: 13, b: 34, h: 23 };
function vorschau(klein) {
  const aus = new Float32Array(VW * VH);
  for (let y = 0; y < VH; y++) for (let x = 0; x < VW; x++) {
    let t = 0;
    for (const o of [0, 3, KW * 3, KW * 3 + 3]) for (let c = 0; c < 3; c++) t += klein[(y * 2 * KW + x * 2) * 3 + o + c];
    aus[y * VW + x] = t / 12;
  }
  return aus;
}
function motivGrob(a, b, dx, dy) {
  let sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
  const n = VM.b * VM.h;
  for (let y = VM.y; y < VM.y + VM.h; y++) for (let x = VM.x; x < VM.x + VM.b; x++) {
    const u = a[y * VW + x], v = b[(y + dy) * VW + x + dx];
    sa += u; sb += v; aa += u * u; bb += v * v; ab += u * v;
  }
  return (ab - sa * sb / n) / Math.sqrt((aa - sa * sa / n) * (bb - sb * sb / n) + 1e-6);
}

// Rangliste der Karten für ein ausgerichtetes Kartenbild. weite: wie ungenau die Lage sein darf.
function benenne(bild, ids, weite) {
  const schritt = Math.floor(weite / 2);
  let auswahl = ids.map(id => {
    const r = refs.get(id);
    let w = -1, dx = 0, dy = 0;
    for (let y = -schritt; y <= schritt; y++) for (let x = -schritt; x <= schritt; x++) {
      const k = motivGrob(r.bild.grob, bild.grob, x, y);
      if (k > w) { w = k; dx = x * 2; dy = y * 2; }
    }
    return { id, w, dx, dy };
  });
  // Bei genauer Lage alle prüfen, denn eine Spiegelung im Motiv kann die Vorauswahl täuschen.
  if (weite > 2) auswahl = auswahl.sort((a, b) => b.w - a.w).slice(0, 15);
  return auswahl.map(({ id, dx, dy }) => ({ id, wert: vergleiche(refs.get(id).bild, bild, dx, dy) }))
    .sort((a, b) => b.wert - a.wert);
}

function alsRgb(m, bild) {
  const rgba = m(cv.matFromImageData(bild)), rgb = m(new cv.Mat());
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
  return rgb;
}

function lerne(id, bild) {
  mitSpeicher(m => {
    const roh = m(new cv.Mat()), grau = m(new cv.Mat());
    cv.resize(alsRgb(m, bild), roh, new cv.Size(REF_W, REF_H), 0, 0, cv.INTER_AREA);
    cv.cvtColor(roh, grau, cv.COLOR_RGB2GRAY);
    // Ungenau zugeschnittene Fotos am Rahmen geraderücken. Ohne Rahmen bleibt das Foto, wie es ist.
    const h = findeRahmen(m, merkmale(grau, 4, 5, 60), REF_W, REF_H);
    const rgb = h ? m(ausgerichtet(roh, h)) : roh;
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    refs.set(id, { ...merkmale(grau, 2, 3, 90), bild: vorbereitet(rgb) });
  });
}

// Bringt den Bildausschnitt, auf den h die Karte abbildet, auf Kartengröße.
function ausgerichtet(rgb, h) {
  const aus = new cv.Mat();
  cv.warpPerspective(rgb, aus, h, new cv.Size(REF_W, REF_H), cv.INTER_LINEAR + cv.WARP_INVERSE_MAP);
  return aus;
}

function ecken(h) {
  const d = h.data64F;
  return [[0, 0], [REF_W, 0], [REF_W, REF_H], [0, REF_H]].map(([x, y]) => {
    const w = d[6] * x + d[7] * y + d[8];
    return { x: (d[0] * x + d[1] * y + d[2]) / w, y: (d[3] * x + d[4] * y + d[5]) / w };
  });
}

// Sucht den gemeinsamen Kartenrahmen in einem Ausschnitt mit genau einer Karte.
function findeRahmen(m, f, w, h) {
  if (f.desc.length < 32 * MIN_RAHMEN) return null;
  const paare = m(new cv.DMatchVector()), bf = m(new cv.BFMatcher(cv.NORM_HAMMING, true));
  bf.match(m(descMat(rahmenDesc)), m(descMat(f.desc)), paare);
  const von = [], nach = [];
  for (let i = 0; i < paare.size(); i++) {
    const p = paare.get(i);
    if (p.distance > 75) continue;
    von.push(RAHMEN.pts[p.queryIdx * 2], RAHMEN.pts[p.queryIdx * 2 + 1]);
    nach.push(f.pts[p.trainIdx * 2], f.pts[p.trainIdx * 2 + 1]);
  }
  if (von.length < 2 * MIN_RAHMEN) return null;
  const maske = m(new cv.Mat());
  const H = m(cv.findHomography(m(cv.matFromArray(von.length / 2, 1, cv.CV_32FC2, von)),
    m(cv.matFromArray(nach.length / 2, 1, cv.CV_32FC2, nach)), cv.RANSAC, 4, maske));
  if (H.empty() || cv.countNonZero(maske) < MIN_RAHMEN) return null;
  return plausibel(ecken(H), w, h, 0.25) ? H : null;
}

const abstand = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mitte = q => ({ x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 });

function imViereck(p, q) {
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) return false;
  }
  return true;
}

// Sieht das Viereck aus wie eine flach fotografierte Karte?
function plausibel(q, w, h, minAnteil = 0.004) {
  let flaeche = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    if (!isFinite(a.x) || !isFinite(a.y)) return false;
    // Alle Ecken gleiche Drehrichtung: konvex und nicht gespiegelt.
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) return false;
    flaeche += a.x * b.y - b.x * a.y;
  }
  flaeche /= 2;
  if (flaeche < w * h * minAnteil || flaeche > w * h * 1.3) return false;
  const o = abstand(q[0], q[1]), r = abstand(q[1], q[2]), u = abstand(q[2], q[3]), l = abstand(q[3], q[0]);
  if (Math.max(o / u, u / o, l / r, r / l) > 1.7) return false;
  const seiten = (l + r) / (o + u);
  return seiten > 0.85 && seiten < 2.2;
}

function sucheKarte(ref, szene, matcher) {
  return mitSpeicher(m => {
    const n = ref.desc.length / 32;
    if (n < 8) return null;
    const paare = m(new cv.DMatchVectorVector()), dr = m(descMat(ref.desc));
    matcher.knnMatch(dr, szene.mat, paare, 2);
    const von = [], nach = [];
    for (let i = 0; i < paare.size(); i++) {
      const p = paare.get(i);
      if (p.size() === 2) {
        const a = p.get(0), b = p.get(1);
        if (a.distance < RATIO * b.distance) {
          von.push(ref.pts[a.queryIdx * 2], ref.pts[a.queryIdx * 2 + 1]);
          nach.push(szene.pts[a.trainIdx * 2], szene.pts[a.trainIdx * 2 + 1]);
        }
      }
      p.delete();
    }
    if (von.length / 2 < MIN_INLIER) return null;
    const mv = m(cv.matFromArray(von.length / 2, 1, cv.CV_32FC2, von));
    const mn = m(cv.matFromArray(nach.length / 2, 1, cv.CV_32FC2, nach));
    const maske = m(new cv.Mat());
    const H = m(cv.findHomography(mv, mn, cv.RANSAC, 6, maske));
    if (H.empty()) return null;
    const inlier = cv.countNonZero(maske);
    if (inlier < MIN_INLIER) return null;

    const q = ecken(H);
    return plausibel(q, szene.rgb.cols, szene.rgb.rows) ? { q, inlier } : null;
  });
}

const amSelbenOrt = (a, b) => imViereck(mitte(a), b) || imViereck(mitte(b), a);

const RAND = 40;

// Lage des Textfelds auf der Karte.
const TEXTFELD = { x: 36, y: 316, b: 332, h: 200 };
// Schließt vom Viereck des Textfelds auf das der ganzen Karte.
function umTextfeld(q) {
  return mitSpeicher(m => {
    const t = TEXTFELD, r = t.x + t.b, u = t.y + t.h;
    return ecken(m(cv.getPerspectiveTransform(m(cv.matFromArray(4, 1, cv.CV_32FC2, [t.x, t.y, r, t.y, r, u, t.x, u])),
      m(cv.matFromArray(4, 1, cv.CV_32FC2, q.flatMap(p => [p.x, p.y]))))));
  });
}

// Alle Karten im Foto sind ähnlich groß. Sobald ein paar sicher sind, fällt alles andere weg.
function flaecheVon(q) {
  return Math.abs(q.reduce((s, a, i) => s + a.x * q[(i + 1) % 4].y - q[(i + 1) % 4].x * a.y, 0)) / 2;
}
function passtGroesse(funde, flaeche) {
  const f = funde.filter(k => k.rang[0].wert >= SICHER_WERT).map(k => flaecheVon(k.ecken)).sort((a, b) => a - b);
  if (f.length < 2) return true;
  const v = flaeche / f[f.length >> 1];
  return v > 0.45 && v < 2.2;
}

// Richtet die Karte in einem Viereck aus und benennt sie. null, wenn dort keine bekannte Karte liegt.
function untersuche(rgb, q, ids, nurRahmen = false) {
  return mitSpeicher(m => {
    const { bild, zurueck } = entzerre(rgb, q, RAND);
    m(bild);
    const grau = m(new cv.Mat());
    cv.cvtColor(bild, grau, cv.COLOR_RGB2GRAY);
    cv.normalize(grau, grau, 0, 255, cv.NORM_MINMAX);
    const rahmen = findeRahmen(m, merkmale(grau, 4, 5, 60), bild.cols, bild.rows);
    let rang = [], lage = null;
    if (rahmen) {
      const gerade = m(ausgerichtet(bild, rahmen));
      rang = benenne(vorbereitet(gerade), ids, 0);
      lage = ecken(rahmen);
      if (rang[0].wert < 0.75) {
        // Zweiter Durchgang: Auf der schon geraden Karte passt der Rahmen besser und verfeinert die Lage.
        const g = m(new cv.Mat());
        cv.cvtColor(gerade, g, cv.COLOR_RGB2GRAY);
        cv.normalize(g, g, 0, 255, cv.NORM_MINMAX);
        const nach = findeRahmen(m, merkmale(g, 4, 5, 90), REF_W, REF_H);
        const besser = benenne(vorbereitet(nach ? m(ausgerichtet(gerade, nach)) : gerade), ids, 2);
        if (besser[0].wert > rang[0].wert) rang = besser;
        if (rang[0].wert < 0.75) rang = nachgeprueft(gerade, g, rang);
      }
    }
    // Rahmen nicht lesbar (unscharf, andere Kartenart): dem Umriss vertrauen, aufrecht und kopfüber.
    if (!nurRahmen && (!rang.length || rang[0].wert < SICHER_WERT)) {
      const a = RAND, r = RAND + REF_W, u = RAND + REF_H;
      for (const e of [[a, a, r, a, r, u, a, u], [r, u, a, u, a, a, r, a]]) {
        const H = m(cv.getPerspectiveTransform(
          m(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, REF_W, 0, REF_W, REF_H, 0, REF_H])),
          m(cv.matFromArray(4, 1, cv.CV_32FC2, e))));
        const anders = benenne(vorbereitet(m(ausgerichtet(bild, H))), ids, 4);
        if (!rang.length || anders[0].wert > rang[0].wert) { rang = anders; lage = ecken(H); }
      }
    }
    if (!rang.length || rang[0].wert < MIN_WERT) return null;
    const z = zurueck;
    return { rang: rang.slice(0, 5), ecken: lage.map(({ x, y }) => {
      const w = z[6] * x + z[7] * y + z[8];
      return { x: (z[0] * x + z[1] * y + z[2]) / w, y: (z[3] * x + z[4] * y + z[5]) / w };
    }) };
  });
}

// Richtet die besten Vermutungen anhand ihres eigenen Motivs und Textes aus. Nur die richtige gewinnt dabei deutlich.
function nachgeprueft(rgb, grau, rang) {
  return mitSpeicher(m => {
    const f = merkmale(grau, 2, 3, 130);
    if (f.desc.length < 64) return rang;
    const szene = { rgb, pts: f.pts, mat: m(descMat(f.desc)) }, matcher = m(new cv.BFMatcher(cv.NORM_HAMMING, false));
    return rang.map((r, i) => {
      const t = i < 8 && sucheKarte(refs.get(r.id), szene, matcher);
      if (!t) return r;
      const [neu] = benenne(vorbereitet(m(entzerre(rgb, t.q, 0).bild)), [r.id], 0);
      return neu.wert > r.wert ? neu : r;
    }).sort((a, b) => b.wert - a.wert);
  });
}

function suche(bild, alleIds, fortschritt) {
  return mitSpeicher(m => {
    const rgb = alsRgb(m, bild), grau = m(new cv.Mat());
    const ids = alleIds.filter(id => refs.has(id));
    if (!ids.length) return [];
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    let funde = [];
    const nimm = f => {
      if (!f) return;
      const dort = funde.filter(k => amSelbenOrt(f.ecken, k.ecken));
      if (dort.some(k => k.rang[0].wert >= f.rang[0].wert)) return;
      funde = funde.filter(k => !dort.includes(k));
      funde.push(f);
    };

    // Schritt 1: Umrisse. Schnell, und der Tisch stört nicht.
    const kandidaten = umrisse(rgb, 0.003, 0.9), erledigt = [];
    kandidaten.forEach((u, nr) => {
      fortschritt(0.5 * nr / kandidaten.length);
      const c = mitte(u.q);
      if (funde.some(k => k.rang[0].wert >= SICHER_WERT && imViereck(c, k.ecken))) return;
      // Dasselbe Viereck taucht mehrfach auf (innen, außen, mehrere Kantenstufen).
      if (erledigt.some(e => abstand(e.c, c) < 12 && Math.abs(e.flaeche / u.flaeche - 1) < 0.1)) return;
      erledigt.push({ c, flaeche: u.flaeche });
      if (passtGroesse(funde, u.flaeche)) nimm(untersuche(rgb, u.q, ids));
      if (funde.some(k => imViereck(c, k.ecken))) return;
      // Vielleicht ist es nur das helle Textfeld. Dann liegt die Karte darum herum, in eine der beiden Richtungen.
      if (!passtGroesse(funde, u.flaeche * REF_W * REF_H / (TEXTFELD.b * TEXTFELD.h))) return;
      for (const q of [[u.q[1], u.q[2], u.q[3], u.q[0]], [u.q[3], u.q[0], u.q[1], u.q[2]]]) nimm(untersuche(rgb, umTextfeld(q), ids, true));
    });

    // Schritt 2: Rest des Fotos über Bildpunkte, für Karten, die sich kaum vom Tisch abheben.
    const quer = rgb.cols >= rgb.rows;
    const alle = merkmale(grau, quer ? 5 : 4, quer ? 4 : 5, 450), pts = [], teile = [];
    for (let i = 0; i < alle.pts.length / 2; i++) {
      const p = { x: alle.pts[i * 2], y: alle.pts[i * 2 + 1] };
      if (funde.some(k => imViereck(p, k.ecken))) continue;
      pts.push(p.x, p.y);
      teile.push(i);
    }
    if (teile.length >= MIN_INLIER) {
      const desc = new Uint8Array(teile.length * 32);
      teile.forEach((i, n) => desc.set(alle.desc.subarray(i * 32, i * 32 + 32), n * 32));
      const szene = { rgb, pts, mat: m(descMat(desc)) };
      const matcher = m(new cv.BFMatcher(cv.NORM_HAMMING, false));
      const rest = ids.filter(id => !funde.some(k => k.rang[0].id === id)), stellen = [];
      rest.forEach((id, i) => {
        const t = sucheKarte(refs.get(id), szene, matcher);
        if (t) stellen.push(t);
        if (i % 4 === 0) fortschritt(0.5 + 0.5 * i / rest.length);
      });
      stellen.sort((a, b) => b.inlier - a.inlier);
      for (const t of stellen) if (!funde.some(k => amSelbenOrt(t.q, k.ecken))) nimm(untersuche(rgb, t.q, ids));
    }

    // Jede Karte gibt es nur einmal: Wer sie deutlicher zeigt, bekommt sie, der andere seine nächstbeste.
    funde.sort((a, b) => b.rang[0].wert - a.rang[0].wert);
    const vergeben = new Set(), karten = [];
    for (const f of funde) {
      const frei = f.rang.filter(r => !vergeben.has(r.id));
      if (!frei.length || frei[0].wert < MIN_WERT) continue;
      vergeben.add(frei[0].id);
      const vorsprung = frei[0].wert - (f.rang.find(r => r.id !== frei[0].id)?.wert ?? 0);
      karten.push({ id: frei[0].id, ecken: f.ecken, wert: frei[0].wert, vorsprung, andere: f.rang.filter(r => r !== frei[0]),
        sicher: frei[0].wert >= SICHER_WERT && vorsprung >= SICHER_VORSPRUNG });
    }
    return karten;
  });
}

// Abgerundete Ecken verziehen das grobe Viereck. Deshalb durch den geraden Teil jeder Seite eine
// Linie legen und die Ecken als deren Schnittpunkte bestimmen.
function schaerfeEcken(q, kontur) {
  const linien = [];
  for (let s = 0; s < 4; s++) {
    const a = q[s], b = q[(s + 1) % 4], l = abstand(a, b), ux = (b.x - a.x) / l, uy = (b.y - a.y) / l;
    let n = 0, mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
    for (let i = 0; i < kontur.length; i += 2) {
      const dx = kontur[i] - a.x, dy = kontur[i + 1] - a.y, t = (dx * ux + dy * uy) / l;
      if (t < 0.15 || t > 0.85 || Math.abs(dx * uy - dy * ux) > 0.04 * l) continue;
      n++; mx += dx; my += dy; xx += dx * dx; xy += dx * dy; yy += dy * dy;
    }
    if (n < 10) return q;
    mx /= n; my /= n;
    const w = 0.5 * Math.atan2(2 * (xy / n - mx * my), xx / n - mx * mx - (yy / n - my * my));
    linien.push({ x: a.x + mx, y: a.y + my, dx: Math.cos(w), dy: Math.sin(w) });
  }
  const neu = [];
  for (let s = 0; s < 4; s++) {
    const g = linien[(s + 3) % 4], h = linien[s], det = g.dx * h.dy - g.dy * h.dx;
    if (Math.abs(det) < 0.3) return q;
    const t = ((h.x - g.x) * h.dy - (h.y - g.y) * h.dx) / det;
    const p = { x: g.x + t * g.dx, y: g.y + t * g.dy };
    if (abstand(p, q[s]) > 0.12 * abstand(q[0], q[1])) return q;
    neu.push(p);
  }
  return neu;
}

// Alle kartenförmigen Umrisse im Bild, größte zuerst. Ecke 0 und 1 liegen an einer kurzen Seite.
function umrisse(rgb, minAnteil, maxAnteil) {
  return mitSpeicher(m => {
    const kern = m(cv.Mat.ones(3, 3, cv.CV_8U)), grau = m(new cv.Mat()), hsv = m(new cv.Mat()), kanaele = m(new cv.MatVector());
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    cv.split(hsv, kanaele);
    const saettigung = m(kanaele.get(1));
    // Stark geglättet verschwinden Holzmaserung und Stoffmuster, die Farbe trennt Karte und Tisch bei gleicher Helligkeit.
    const quellen = [[grau, 5, 15, 45], [grau, 5, 40, 120], [grau, 5, 80, 200], [grau, 13, 10, 30], [grau, 13, 25, 70],
      [saettigung, 9, 20, 60], [saettigung, 15, 12, 35]];
    const gesamt = grau.cols * grau.rows, gefunden = [];
    for (const [quelle, glatt, unten, oben] of quellen) mitSpeicher(k => {
      const kanten = k(new cv.Mat()), konturen = k(new cv.MatVector()), hier = k(new cv.Mat()), weich = k(new cv.Mat());
      cv.normalize(quelle, weich, 0, 255, cv.NORM_MINMAX);     // dunkle Fotos aufhellen
      cv.GaussianBlur(weich, weich, new cv.Size(glatt, glatt), 0);
      cv.Canny(weich, kanten, unten, oben);
      cv.dilate(kanten, kanten, kern);
      cv.findContours(kanten, konturen, hier, cv.RETR_LIST, cv.CHAIN_APPROX_NONE);
      for (let i = 0; i < konturen.size(); i++) mitSpeicher(j => {
        const kontur = j(konturen.get(i));
        const r = cv.boundingRect(kontur);
        if (r.width * r.height < minAnteil * gesamt) return;
        const huelle = j(new cv.Mat()), eck = j(new cv.Mat());
        cv.convexHull(kontur, huelle);
        cv.approxPolyDP(huelle, eck, 0.03 * cv.arcLength(huelle, true), true);
        const flaeche = cv.contourArea(eck);
        if (eck.rows !== 4 || flaeche < minAnteil * gesamt || flaeche > maxAnteil * gesamt) return;
        let q = [0, 1, 2, 3].map(e => ({ x: eck.data32S[e * 2], y: eck.data32S[e * 2 + 1] }));
        const c = mitte(q);
        q.sort((a, b) => Math.atan2(a.y - c.y, a.x - c.x) - Math.atan2(b.y - c.y, b.x - c.x));
        const o = abstand(q[0], q[1]) + abstand(q[2], q[3]), l = abstand(q[1], q[2]) + abstand(q[3], q[0]);
        if (o > l) q = [q[1], q[2], q[3], q[0]];
        const v = Math.max(o, l) / Math.min(o, l);
        if (v < 1.1 || v > 1.9) return;
        gefunden.push({ q: schaerfeEcken(q, kontur.data32S), flaeche });
      });
    });
    return gefunden.sort((a, b) => b.flaeche - a.flaeche);
  });
}

// Entzerrt ein Viereck auf Kartengröße, mit etwas Rand außen herum.
function entzerre(rgb, q, rand) {
  return mitSpeicher(m => {
    const r = REF_W + rand, u = REF_H + rand, aus = new cv.Mat();
    const von = m(cv.matFromArray(4, 1, cv.CV_32FC2, q.flatMap(p => [p.x, p.y])));
    const nach = m(cv.matFromArray(4, 1, cv.CV_32FC2, [rand, rand, r, rand, r, u, rand, u]));
    const H = m(cv.getPerspectiveTransform(von, nach));
    cv.warpPerspective(rgb, aus, H, new cv.Size(REF_W + 2 * rand, REF_H + 2 * rand), cv.INTER_LINEAR);
    const zurueck = m(cv.getPerspectiveTransform(nach, von));
    return { bild: aus, zurueck: Array.from(zurueck.data64F) };
  });
}

// Wie viel vom Rand des Vierecks tatsächlich auf Kanten liegt; es zählt die schwächste Seite.
function kantenAnteil(kanten, q) {
  let schwach = 1;
  for (let s = 0; s < 4; s++) {
    const a = q[s], b = q[(s + 1) % 4], N = 60;
    let n = 0;
    for (let i = 0; i < N; i++) {
      const f = 0.08 + 0.84 * i / (N - 1);        // runde Ecken auslassen
      const x = Math.round(a.x + (b.x - a.x) * f), y = Math.round(a.y + (b.y - a.y) * f);
      if (x > 2 && y > 2 && x < kanten.cols - 3 && y < kanten.rows - 3 && kanten.data[y * kanten.cols + x]) n++;
    }
    schwach = Math.min(schwach, n / N);
  }
  return schwach;
}

// Sucht den Kartenumriss und liefert die entzerrte Karte, oder null wenn kein klarer Umriss da ist.
function zuschneiden(bild, minAnteil) {
  return mitSpeicher(m => {
    const rgb = alsRgb(m, bild), grau = m(new cv.Mat()), rgba = m(new cv.Mat());
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    // Tischmuster kann falsche Vierecke ergeben. Echte Kartenränder sind ringsum als Kante sichtbar.
    const kanten = m(new cv.Mat());
    cv.GaussianBlur(grau, kanten, new cv.Size(5, 5), 0);
    cv.Canny(kanten, kanten, 60, 150);
    cv.dilate(kanten, kanten, m(cv.Mat.ones(5, 5, cv.CV_8U)));
    const liste = umrisse(rgb, minAnteil, 0.97).map(k => ({ ...k, belegt: kantenAnteil(kanten, k.q) }));
    const u = liste.find(k => k.belegt >= 0.8 && k.belegt >= 0.92 * Math.max(...liste.map(l => l.belegt)));
    if (!u) return null;
    cv.cvtColor(m(entzerre(rgb, u.q, 0).bild), rgba, cv.COLOR_RGB2RGBA);
    return new ImageData(new Uint8ClampedArray(rgba.data), REF_W, REF_H);
  });
}

onmessage = async ({ data: a }) => {
  await geladen;
  try {
    let wert = null;
    if (a.art === 'lerne') lerne(a.id, a.bild);
    else if (a.art === 'vergiss') refs.delete(a.id);
    else if (a.art === 'suche') wert = suche(a.bild, a.ids, f => postMessage({ nr: a.nr, fortschritt: f }));
    else if (a.art === 'zuschneiden') wert = zuschneiden(a.bild, a.minAnteil);
    postMessage({ nr: a.nr, wert });
  } catch (e) {
    const text = typeof e === 'number' ? cv.exceptionFromPtr(e).msg : String(e && e.message || e);
    postMessage({ nr: a.nr, fehler: text });
  }
};
