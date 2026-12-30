// Kartenerkennung (läuft als Web Worker, damit die Oberfläche flüssig bleibt).
//
// Idee: Jede Karte wird einmal fotografiert (Referenz). Auf Referenz und Tischfoto werden markante
// Bildpunkte gesucht (ORB) und verglichen. Passen genug Punkte geometrisch zusammen (Homographie),
// liegt die Karte dort. Danach wird der Ausschnitt entzerrt und noch einmal als Bild verglichen,
// weil alle Karten denselben Rahmen haben und Rahmenpunkte allein nichts beweisen.
'use strict';

const REF_W = 400, REF_H = 560;    // Größe, auf die Referenzen gebracht werden
const MINI_W = 40, MINI_H = 56;    // Größe für den abschließenden Bildvergleich
const RATIO = 0.8;
const MIN_INLIER = 12, MIN_BILD = 0.45;
const SICHER_INLIER = 25, SICHER_BILD = 0.65;

const refs = new Map();            // id -> {pts, desc, mini}
let bereit;
// Nicht mit await laden: das Modul ist selbst "thenable" und würde endlos aufgelöst.
const geladen = new Promise(r => { bereit = r; });
importScripts('../vendor/opencv.js');
if (cv.Mat) bereit(); else cv.onRuntimeInitialized = () => bereit();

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

function miniBild(rgb) {
  return mitSpeicher(m => {
    const klein = m(new cv.Mat());
    cv.resize(rgb, klein, new cv.Size(MINI_W, MINI_H), 0, 0, cv.INTER_AREA);
    return klein.data.slice();
  });
}

// Korrelation je Farbkanal, unabhängig von Helligkeit und Kontrast. 1 = gleich, 0 = nichts gemeinsam.
function aehnlichkeit(a, b) {
  const n = a.length / 3;
  let summe = 0;
  for (let c = 0; c < 3; c++) {
    let ma = 0, mb = 0;
    for (let i = c; i < a.length; i += 3) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let ab = 0, aa = 0, bb = 0;
    for (let i = c; i < a.length; i += 3) {
      const x = a[i] - ma, y = b[i] - mb;
      ab += x * y; aa += x * x; bb += y * y;
    }
    summe += ab / Math.sqrt(aa * bb + 1e-9);
  }
  return summe / 3;
}

function alsRgb(m, bild) {
  const rgba = m(cv.matFromImageData(bild)), rgb = m(new cv.Mat());
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
  return rgb;
}

function lerne(id, bild) {
  mitSpeicher(m => {
    const rgb = m(new cv.Mat()), grau = m(new cv.Mat());
    cv.resize(alsRgb(m, bild), rgb, new cv.Size(REF_W, REF_H), 0, 0, cv.INTER_AREA);
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    refs.set(id, { ...merkmale(grau, 2, 3, 90), mini: miniBild(rgb) });
  });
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
function plausibel(q, w, h) {
  let flaeche = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    if (!isFinite(a.x) || !isFinite(a.y)) return false;
    // Alle Ecken gleiche Drehrichtung: konvex und nicht gespiegelt.
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) return false;
    flaeche += a.x * b.y - b.x * a.y;
  }
  flaeche /= 2;
  if (flaeche < w * h * 0.004 || flaeche > w * h * 1.3) return false;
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

    const ecken = m(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, REF_W, 0, REF_W, REF_H, 0, REF_H]));
    const ziel = m(new cv.Mat());
    cv.perspectiveTransform(ecken, ziel, H);
    const e = ziel.data32F;
    const q = [0, 1, 2, 3].map(i => ({ x: e[i * 2], y: e[i * 2 + 1] }));
    if (!plausibel(q, szene.rgb.cols, szene.rgb.rows)) return null;

    const gerade = m(new cv.Mat());
    cv.warpPerspective(szene.rgb, gerade, H, new cv.Size(REF_W, REF_H), cv.INTER_LINEAR + cv.WARP_INVERSE_MAP);
    const bild = aehnlichkeit(ref.mini, miniBild(gerade));
    if (bild < MIN_BILD) return null;
    return { ecken: q, inlier, bild, wert: inlier * bild };
  });
}

function gedreht(mini) {
  const aus = new Uint8Array(mini.length);
  for (let i = 0; i < mini.length; i += 3) for (let c = 0; c < 3; c++) aus[mini.length - 3 - i + c] = mini[i + c];
  return aus;
}

const amSelbenOrt = (a, b) => imViereck(mitte(a), b) || imViereck(mitte(b), a);

// Schritt 1: Kartenumrisse suchen und jede Karte einzeln vergleichen. Schnell, und der Tisch stört nicht.
function sucheUmrisse(rgb, grau, ids, matcher, karten, fortschritt) {
  const RAND = 40;
  const kandidaten = umrisse(grau, 0.008, 0.9);
  const erledigt = [];
  kandidaten.forEach((u, nr) => {
    fortschritt(nr / kandidaten.length);
    if (karten.some(k => amSelbenOrt(u.q, k.ecken))) return;
    // Dasselbe Viereck taucht mehrfach auf (innen, außen, drei Kantenstufen).
    const c = mitte(u.q);
    if (erledigt.filter(e => abstand(e.c, c) < 12 && e.flaeche < u.flaeche * 1.15).length) return;
    erledigt.push({ c, flaeche: u.flaeche });
    mitSpeicher(m => {
      const { bild, zurueck: h } = entzerre(rgb, u.q, RAND);
      m(bild);
      const kern = m(bild.roi(new cv.Rect(RAND, RAND, REF_W, REF_H)));
      const mini = miniBild(m(kern.clone())), kopf = gedreht(mini);
      // Erst grob nach Bild sortieren, nur die ähnlichsten genau prüfen.
      const rang = ids.map(id => ({ id, w: Math.max(aehnlichkeit(refs.get(id).mini, mini), aehnlichkeit(refs.get(id).mini, kopf)) }))
        .sort((a, b) => b.w - a.w).slice(0, 12);
      if (!rang.length || rang[0].w < 0.3) return;
      const g = m(new cv.Mat());
      cv.cvtColor(bild, g, cv.COLOR_RGB2GRAY);
      const f = merkmale(g, 2, 3, 130);
      if (f.desc.length < 64) return;
      const szene = { rgb: bild, pts: f.pts, mat: m(descMat(f.desc)) };
      const treffer = [];
      for (const r of rang) {
        const t = sucheKarte(refs.get(r.id), szene, matcher);
        if (!t) continue;
        t.ecken = t.ecken.map(({ x, y }) => {
          const w = h[6] * x + h[7] * y + h[8];
          return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
        });
        treffer.push({ id: r.id, ...t });
      }
      ordneEin(treffer, karten);
    });
  });
}

// Pro Stelle im Foto gewinnt die Karte mit dem besten Wert, die übrigen werden Vorschläge.
function ordneEin(treffer, karten) {
  treffer.sort((a, b) => b.wert - a.wert);
  for (const t of treffer) {
    const dort = karten.find(k => amSelbenOrt(t.ecken, k.ecken));
    if (dort) dort.andere.push({ id: t.id, wert: t.wert });
    else if (!karten.some(k => k.id === t.id)) karten.push({ ...t, andere: [] });
  }
}

function suche(bild, alleIds, fortschritt) {
  return mitSpeicher(m => {
    const rgb = alsRgb(m, bild), grau = m(new cv.Mat()), karten = [];
    const ids = alleIds.filter(id => refs.has(id));
    cv.cvtColor(rgb, grau, cv.COLOR_RGB2GRAY);
    const matcher = m(new cv.BFMatcher(cv.NORM_HAMMING, false));
    sucheUmrisse(rgb, grau, ids, matcher, karten, f => fortschritt(f * 0.4));

    // Schritt 2: Rest des Fotos ohne Umrisse durchsuchen, für Karten, die sich kaum vom Tisch abheben.
    const quer = rgb.cols >= rgb.rows;
    const alle = merkmale(grau, quer ? 5 : 4, quer ? 4 : 5, 450);
    const pts = [], teile = [];
    for (let i = 0; i < alle.pts.length / 2; i++) {
      const p = { x: alle.pts[i * 2], y: alle.pts[i * 2 + 1] };
      if (karten.some(k => imViereck(p, k.ecken))) continue;
      pts.push(p.x, p.y);
      teile.push(i);
    }
    if (teile.length >= MIN_INLIER) {
      const desc = new Uint8Array(teile.length * 32);
      teile.forEach((i, n) => desc.set(alle.desc.subarray(i * 32, i * 32 + 32), n * 32));
      const szene = { rgb, pts, mat: m(descMat(desc)) }, treffer = [];
      const rest = ids.filter(id => !karten.some(k => k.id === id));
      rest.forEach((id, i) => {
        const t = sucheKarte(refs.get(id), szene, matcher);
        if (t) treffer.push({ id, ...t });
        if (i % 4 === 0) fortschritt(0.4 + 0.6 * i / rest.length);
      });
      ordneEin(treffer, karten);
    }

    for (const k of karten) {
      k.andere.sort((a, b) => b.wert - a.wert);
      const zweiter = k.andere.length ? k.andere[0].wert / k.wert : 0;
      k.sicher = k.inlier >= SICHER_INLIER && k.bild >= SICHER_BILD && zweiter < 0.5;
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
function umrisse(grau, minAnteil, maxAnteil) {
  return mitSpeicher(m => {
    const weich = m(new cv.Mat()), kern = m(cv.Mat.ones(3, 3, cv.CV_8U));
    cv.GaussianBlur(grau, weich, new cv.Size(5, 5), 0);
    const gesamt = grau.cols * grau.rows, gefunden = [];
    for (const [unten, oben] of [[15, 45], [40, 120], [80, 200]]) mitSpeicher(k => {
      const kanten = k(new cv.Mat()), konturen = k(new cv.MatVector()), hier = k(new cv.Mat());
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
    const liste = umrisse(grau, minAnteil, 0.97).map(k => ({ ...k, belegt: kantenAnteil(kanten, k.q) }));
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
