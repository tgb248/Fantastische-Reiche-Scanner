// Kamera-Zusatz zum Punkte-Tool. Benutzt dessen globale Objekte und Funktionen aus app.js,
// deck.js, hand.js und discard.js (deck, hand, discard, switchToHand ...).
import { speichere, alle } from './speicher.js';

const $ = id => document.getElementById(id);
const SEITEN = { lernen: 'Karten einlernen', kamera: 'Karte aufnehmen', pruefen: 'Erkannte Karten' };
const FOTO_MAX = 2000;

// ---------- Erkennung im Worker ----------
const worker = new Worker('js/erkennung.js');
const offen = new Map();
let nummer = 0;
worker.onmessage = ({ data: d }) => {
  const o = offen.get(d.nr);
  if (!o) return;
  if (d.fortschritt !== undefined) return o.fortschritt?.(d.fortschritt);
  offen.delete(d.nr);
  d.fehler ? o.fehler(new Error(d.fehler)) : o.ok(d.wert);
};
worker.onerror = e => {
  offen.forEach(o => o.fehler(new Error(e.message || 'Bilderkennung konnte nicht geladen werden')));
  offen.clear();
};
function erkennung(art, daten, fortschritt) {
  return new Promise((ok, fehler) => {
    offen.set(++nummer, { ok, fehler, fortschritt });
    worker.postMessage({ nr: nummer, art, ...daten });
  });
}

// ---------- Karten ----------
let bilder = new Map();      // id -> Referenzfoto als Data-URL
let referenzenBereit;

const karteVon = id => deck.getCardById(id);
// Verfluchte Gegenstände werden nicht gescannt, sondern wie im Original links in der Liste gewählt.
const alleKarten = () => Object.values(deck.cards);
const text = schluessel => new DOMParser().parseFromString(jQuery.i18n.prop(schluessel), 'text/html').body.textContent;
const name = id => text(id + '.name');
const farbname = suit => text('suit.' + suit);

// ---------- Kleine Helfer ----------
function el(tag, eigenschaften = {}, ...kinder) {
  const e = Object.assign(document.createElement(tag), eigenschaften);
  e.append(...kinder);
  return e;
}
function warte(text, f) {
  $('warten').hidden = !text;
  $('warteText').textContent = text || '';
  if (f === undefined) $('balken').removeAttribute('value'); else $('balken').value = f;
}
function melde(text) { $('meldung').textContent = text || ''; $('meldung').hidden = !text; }

function ladeBild(quelle) {
  return new Promise((ok, fehler) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => fehler(new Error('Das Bild lässt sich nicht öffnen.'));
    i.src = quelle;
  });
}
async function dateiAlsCanvas(datei, max) {
  const url = URL.createObjectURL(datei);
  try {
    const i = await ladeBild(url), f = Math.min(1, max / Math.max(i.naturalWidth, i.naturalHeight));
    return zeichne(i, Math.round(i.naturalWidth * f), Math.round(i.naturalHeight * f));
  } finally { URL.revokeObjectURL(url); }
}
function zeichne(quelle, b, h, ausschnitt) {
  const c = el('canvas', { width: b, height: h }), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  ausschnitt ? x.drawImage(quelle, ...ausschnitt, 0, 0, b, h) : x.drawImage(quelle, 0, 0, b, h);
  return c;
}
const pixel = c => c.getContext('2d').getImageData(0, 0, c.width, c.height);
function waehleDatei(feld) {
  return new Promise(ok => {
    feld.value = '';
    feld.onchange = () => ok(feld.files[0]);
    feld.click();
  });
}

// ---------- Seiten ----------
function geheZu(seite) {
  $('scanner').hidden = !seite;
  document.body.classList.toggle('scanner-offen', !!seite);
  for (const s in SEITEN) $(s).hidden = s !== seite;
  if (seite !== 'kamera') scanArt = null;
  if (seite) $('titel').textContent = scanArt ? $('scannen-text').textContent : SEITEN[seite];
  if (seite === 'lernen') zeigeLernen();
  seite === 'kamera' ? starteKamera() : stoppeKamera();
  $('scanner').scrollTop = 0;
  zeigeLeiste();
}
$('zurueck').onclick = () => geheZu($('kamera').hidden || scanArt ? null : 'lernen');

// ---------- Leiste über der Hand ----------
const gelernt = () => alleKarten().filter(k => bilder.has(k.id)).length;

function zeigeLeiste() {
  const ablage = inputDiscardArea, n = discard.size();
  $('zeige-hand').textContent = 'Hand';
  $('zeige-ablage').textContent = n ? `Ablage (${n})` : 'Ablage';
  $('zeige-hand').classList.toggle('aktiv', !ablage);
  $('zeige-ablage').classList.toggle('aktiv', ablage);
  $('zeige-hand').setAttribute('aria-pressed', !ablage);
  $('zeige-ablage').setAttribute('aria-pressed', ablage);
  $('scannen-text').textContent = ablage ? 'Ablage scannen' : 'Hand scannen';
  $('hand-fuss').hidden = ablage || hand.empty();
  $('lernen-oeffnen').textContent = `Karten einlernen (${gelernt()} von ${alleKarten().length})`;
}
$('zeige-hand').onclick = () => { melde(''); switchToHand(); };
$('zeige-ablage').onclick = () => { melde(''); switchToDiscardArea(); };
$('naechster').onclick = () => { melde(''); nextPlayer(); scrollTo(0, 0); };
for (const id of ['clear', 'cards', 'hand', 'discard']) $(id).addEventListener('click', () => melde(''));
$('lernen-oeffnen').onclick = () => geheZu('lernen');
// Android: Das Aufnahmefeld öffnet je nach Browser nur die Mediathek, deshalb dort die Kamera in der App.
// iPhone: Das Aufnahmefeld öffnet zuverlässig die normale Kamera.
const eigeneKamera = !('standalone' in navigator) && !!navigator.mediaDevices?.getUserMedia && (/Android/.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches);
$('scannen').onclick = async () => {
  if (!gelernt()) return geheZu('lernen');
  const art = inputDiscardArea ? 'discard' : 'hand';
  if (eigeneKamera) { scanArt = art; return geheZu('kamera'); }
  const datei = await waehleDatei($('fotoDatei'));
  if (datei) werteAus(datei, art);
};

// Trägt erkannte Karten ins Punkte-Tool ein. Jede Karte gibt es nur einmal: Der neueste Scan gilt.
function trageEin(art, ids) {
  const doppelt = [], zuviel = [];
  if (art === 'hand') {
    // Karten, die einen zusätzlichen Platz schaffen, zuerst. Sonst lehnt das Tool die letzte Karte ab.
    const folge = [...ids].sort((a, b) => (karteVon(b).extraCard ? 1 : 0) - (karteVon(a).extraCard ? 1 : 0));
    for (const id of folge) {
      if (hand.containsId(id, true)) continue;
      if (!hand.addCard(karteVon(id))) { zuviel.push(id); continue; }
      if (discard.containsId(id)) { discard.deleteCardById(id); doppelt.push(id); }
    }
    switchToHand();
  } else {
    for (const id of ids) {
      if (hand.containsId(id, true)) { hand.deleteCardById(id); doppelt.push(id); }
      discard.addCard(karteVon(id));
    }
    switchToDiscardArea();
  }
  const meldungen = [];
  if (zuviel.length) meldungen.push(`Zu viele Handkarten. Nicht eingetragen: ${zuviel.map(name).join(', ')}.`);
  if (doppelt.length) meldungen.push(`${doppelt.map(name).join(', ')} lag schon ${art === 'hand' ? 'in der Ablage' : 'in der Hand'} und wurde dort entfernt. Bitte kurz prüfen.`);
  melde(meldungen.join(' '));
}

// ---------- Kartenauswahl ----------
function waehleKarte(ohne = [], vorschlaege = []) {
  return new Promise(ok => {
    const d = $('auswahl'), filter = $('filter');
    let ergebnis = null;
    const zeile = k => {
      const b = el('button', { className: 'wahl', onclick: () => { ergebnis = k.id; d.close(); } }, el('span', { textContent: name(k.id) }));
      b.style.setProperty('--farbe', `var(--${k.suit}-color)`);
      return b;
    };
    const fuelle = () => {
      const t = filter.value.trim().toLowerCase();
      const frei = alleKarten().filter(k => !ohne.includes(k.id) && name(k.id).toLowerCase().includes(t));
      const teile = [];
      const v = t ? [] : vorschlaege.map(id => frei.find(k => k.id === id)).filter(Boolean);
      if (v.length) teile.push(el('p', { className: 'gruppe', textContent: 'Ähnlich' }), ...v.map(zeile));
      teile.push(...gruppiert(frei, zeile));
      $('auswahlListe').replaceChildren(...(teile.length ? teile : [el('p', { textContent: 'Keine passende Karte gefunden.' })]));
    };
    filter.value = '';
    filter.oninput = fuelle;
    fuelle();
    d.onclose = () => ok(ergebnis);
    d.showModal();
    d.scrollTop = 0;
  });
}
function gruppiert(karten, zeile) {
  const suits = [...new Set(karten.map(k => k.suit))].sort((a, b) => farbname(a).localeCompare(farbname(b), 'de'));
  return suits.flatMap(s => [el('p', { className: 'gruppe', textContent: farbname(s) }), ...karten.filter(k => k.suit === s).map(zeile)]);
}
$('auswahlZu').onclick = () => $('auswahl').close();

// ---------- Foto auswerten und prüfen ----------
let pruefung = null;     // {art, canvas, karten}

async function werteAus(datei, art) {
  melde('');
  try {
    warte('Karten werden vorbereitet …');
    await referenzenBereit;
    warte('Karten werden gesucht …', 0);
    const canvas = await dateiAlsCanvas(datei, FOTO_MAX);
    const ids = alleKarten().map(k => k.id).filter(id => bilder.has(id));
    const karten = await erkennung('suche', { bild: pixel(canvas), ids }, f => warte('Karten werden gesucht …', f));
    // Lesereihenfolge: grob zeilenweise von oben links.
    const hoehe = canvas.height / 6, m = k => k.ecken.reduce((s, e) => ({ x: s.x + e.x / 4, y: s.y + e.y / 4 }), { x: 0, y: 0 });
    karten.sort((a, b) => Math.round(m(a).y / hoehe) - Math.round(m(b).y / hoehe) || m(a).x - m(b).x);
    pruefung = { art, canvas, karten: karten.map(k => ({ ...k, mitte: m(k) })) };
    geheZu('pruefen');
    zeigePruefung();
  } catch (e) {
    melde('Das Foto konnte nicht ausgewertet werden: ' + e.message);
  } finally { warte(null); }
}

function zeigePruefung() {
  const { canvas, karten } = pruefung, z = $('foto');
  z.width = canvas.width; z.height = canvas.height;
  const x = z.getContext('2d'), g = Math.max(z.width, z.height);
  x.drawImage(canvas, 0, 0);
  karten.forEach((k, i) => {
    if (!k.ecken) return;
    x.strokeStyle = x.fillStyle = k.sicher ? '#2fbf71' : '#ff9d2e';
    x.lineWidth = g / 220;
    x.beginPath(); k.ecken.forEach(p => x.lineTo(p.x, p.y)); x.closePath(); x.stroke();
    x.beginPath(); x.arc(k.mitte.x, k.mitte.y, g / 32, 0, 7); x.fill();
    x.fillStyle = '#111'; x.font = `700 ${g / 26}px system-ui, sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(i + 1, k.mitte.x, k.mitte.y);
  });
  const unsicher = karten.filter(k => !k.sicher).length;
  $('pruefText').textContent = !karten.length
    ? 'Keine Karte erkannt. Fotografiere möglichst gerade von oben, ohne Spiegelung, und prüfe, ob die Karten eingelernt sind.'
    : `${karten.length === 1 ? '1 Karte' : karten.length + ' Karten'} erkannt. Stimmt die Zahl mit dem Tisch überein?` + (unsicher ? ' Orange bitte genau ansehen.' : '');
  $('gefunden').replaceChildren(...karten.map((k, i) => {
    const text = el('span', { className: 'name', textContent: name(k.id) });
    if (!k.sicher) text.append(el('span', { className: 'unsicher', textContent: 'unsicher, bitte prüfen' }));
    const li = el('li', { className: 'karte' }, el('span', { className: 'nr', textContent: i + 1 }), text,
      el('button', { className: 'btn btn-link', textContent: 'Ändern', ariaLabel: name(k.id) + ' ändern', onclick: async () => {
        const id = await waehleKarte(karten.map(o => o.id), (k.andere || []).map(a => a.id));
        if (id) { k.id = id; k.sicher = true; zeigePruefung(); }
      } }),
      el('button', { className: 'btn btn-link', textContent: '✕', ariaLabel: name(k.id) + ' entfernen', onclick: () => { karten.splice(i, 1); zeigePruefung(); } }));
    li.style.setProperty('--farbe', `var(--${karteVon(k.id).suit}-color)`);
    return li;
  }));
  $('uebernehmen').disabled = !karten.length;
}
$('fehlt').onclick = async () => {
  const id = await waehleKarte(pruefung.karten.map(k => k.id));
  if (id) { pruefung.karten.push({ id, sicher: true }); zeigePruefung(); }
};
$('uebernehmen').onclick = () => {
  const { art, karten } = pruefung;
  pruefung = null;
  geheZu(null);
  trageEin(art, karten.map(k => k.id));
  scrollTo(0, 0);
};

// ---------- Einlernen ----------
let lernId = null, einzeln = false, uebersprungen = new Set(), aufgenommen = null, strom = null;
let scanArt = null;      // 'hand' oder 'discard', solange die Kamera zum Scannen offen ist

function zeigeLernen() {
  const karten = alleKarten(), n = karten.filter(k => bilder.has(k.id)).length;
  $('lernStand').textContent = `${n} von ${karten.length}`;
  $('leerHinweis').hidden = n > 0;
  $('kameraStart').disabled = n === karten.length;
  $('sichern').disabled = bilder.size === 0;
  $('lernListe').replaceChildren(...gruppiert(karten, k => {
    const b = el('button', { className: 'wahl', onclick: () => { einzeln = true; lernId = k.id; geheZu('kamera'); } },
      el('span', { textContent: name(k.id) }),
      bilder.has(k.id) ? el('img', { src: bilder.get(k.id), alt: 'eingelernt' }) : el('em', { textContent: 'fehlt' }));
    b.style.setProperty('--farbe', `var(--${k.suit}-color)`);
    return b;
  }));
}

const naechsteOffene = () => alleKarten().find(k => !bilder.has(k.id) && !uebersprungen.has(k.id))?.id;
$('kameraStart').onclick = () => {
  einzeln = false; uebersprungen = new Set(); lernId = naechsteOffene();
  geheZu('kamera');
};

function kameraBereit() {
  aufgenommen = null;
  $('kamera').classList.toggle('scan', !!scanArt);
  $('vorschau').hidden = true;
  $('aufnahme').hidden = false;
  $('bestaetigen').hidden = true;
  $('ausloesen').disabled = !strom;
  $('ueberspringen').hidden = einzeln || !!scanArt;
  if (scanArt) {
    $('kameraKarte').textContent = '';
    $('kameraText').textContent = strom ? 'Von oben fotografieren. Alle Karten müssen ganz im Bild sein, ohne Spiegelung.'
      : kameraFehler || 'Kamera wird geöffnet …';
    return;
  }
  const karten = alleKarten();
  $('kameraKarte').textContent = name(lernId);
  $('kameraText').textContent = `${farbname(karteVon(lernId).suit)}, Karte ${karten.findIndex(k => k.id === lernId) + 1} von ${karten.length}. ` +
    (strom ? 'Karte in den Rahmen legen, so groß wie möglich und ohne Spiegelung.' : 'Die Kamera ist hier nicht verfügbar. Wähle stattdessen ein Foto aus.');
}
let kameraFehler = '';
async function starteKamera() {
  kameraFehler = '';
  kameraBereit();
  if (strom || !navigator.mediaDevices) return;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: scanArt ? 3840 : 1920 }, height: { ideal: scanArt ? 2880 : 1440 } } });
    // Während der Erlaubnisfrage kann die Seite schon verlassen worden sein.
    if ($('kamera').hidden || strom) return s.getTracks().forEach(t => t.stop());
    strom = s;
    $('video').srcObject = s;
    await $('video').play();
  } catch (e) {          // Ohne Kamera bleibt die Fotoauswahl.
    kameraFehler = e?.name === 'NotAllowedError'
      ? 'Die Kamera ist für diese Seite gesperrt. Erlaube sie in den Einstellungen des Browsers. Hast du den Link in WhatsApp oder einer anderen App geöffnet, öffne ihn stattdessen direkt im Browser.'
      : 'Die Kamera lässt sich hier nicht öffnen. Schließe andere Apps, die sie benutzen, oder öffne den Link direkt im Browser.';
  }
  if (!$('kamera').hidden && !aufgenommen) kameraBereit();
}
function stoppeKamera() {
  strom?.getTracks().forEach(t => t.stop());
  strom = null;
}

// Volle Fotoauflösung, wenn der Browser das kann, sonst das aktuelle Videobild.
async function scanFoto() {
  try {
    const foto = new ImageCapture(strom.getVideoTracks()[0]).takePhoto();
    const blob = await Promise.race([foto, new Promise(ok => setTimeout(ok, 4000))]);
    if (blob?.size) { (await createImageBitmap(blob)).close(); return blob; }
  } catch { /* weiter mit dem Videobild */ }
  const v = $('video');
  return new Promise(ok => zeichne(v, v.videoWidth, v.videoHeight, [0, 0, v.videoWidth, v.videoHeight]).toBlob(ok, 'image/jpeg', 0.95));
}
$('ausloesen').onclick = async () => {
  if (scanArt) {
    if (!$('video').videoWidth) return;
    const art = scanArt;
    $('ausloesen').disabled = true;
    warte('Foto wird aufgenommen …');
    const foto = await scanFoto();
    warte(null);
    if (scanArt !== art) return;
    geheZu(null);
    return werteAus(foto, art);
  }
  const v = $('video'), sucher = $('sucher').getBoundingClientRect(), r = $('rahmen').getBoundingClientRect();
  if (!v.videoWidth) return;
  // Das Video füllt den Sucher (object-fit: cover), der Rahmen muss in Videopixel umgerechnet werden.
  const f = Math.max(sucher.width / v.videoWidth, sucher.height / v.videoHeight);
  const b = r.width / f, h = r.height / f;
  const x = v.videoWidth / 2 - b / 2, y = v.videoHeight / 2 - h / 2;
  // Etwas Rand mitnehmen, damit der Kartenumriss gefunden werden kann.
  const rand = 0.05, quelle = [x - b * rand, y - h * rand, b * (1 + 2 * rand), h * (1 + 2 * rand)];
  zeigeAufnahme(zeichne(v, 660, 922, quelle), 0.45, zeichne(v, 400, 560, [x, y, b, h]));
};
$('ausDatei').onclick = async () => {
  if (scanArt) {
    const art = scanArt, foto = await waehleDatei($(strom ? 'lernDatei' : 'fotoDatei'));
    if (!foto) return;
    geheZu(null);
    return werteAus(foto, art);
  }
  const datei = await waehleDatei($('lernDatei'));
  if (!datei) return;
  try {
    const c = await dateiAlsCanvas(datei, 1200);
    // Ohne erkennbaren Umriss: größter mittiger Ausschnitt im Kartenformat.
    const b = Math.min(c.width, c.height * 63 / 88), h = b * 88 / 63;
    zeigeAufnahme(c, 0.12, zeichne(c, 400, 560, [(c.width - b) / 2, (c.height - h) / 2, b, h]));
  } catch (e) { $('kameraText').textContent = e.message; }
};
async function zeigeAufnahme(canvas, minAnteil, ersatz) {
  const id = lernId;
  warte('Karte wird zugeschnitten …');
  try {
    const zugeschnitten = await erkennung('zuschneiden', { bild: pixel(canvas), minAnteil });
    let karte = ersatz;
    if (zugeschnitten) {
      karte = el('canvas', { width: zugeschnitten.width, height: zugeschnitten.height });
      karte.getContext('2d').putImageData(zugeschnitten, 0, 0);
    }
    // Schon unter anderem Namen eingelernt? Dann wurde vermutlich eine Karte verwechselt.
    const andere = alleKarten().map(k => k.id).filter(i => i !== id && bilder.has(i));
    await referenzenBereit;
    const gleich = (await erkennung('suche', { bild: pixel(karte), ids: andere })).find(k => k.sicher);
    if (lernId !== id || $('kamera').hidden) return;
    aufgenommen = karte;
    const v = $('vorschau');
    v.width = karte.width; v.height = karte.height;
    v.getContext('2d').drawImage(karte, 0, 0);
    v.hidden = false;
    $('aufnahme').hidden = true;
    $('bestaetigen').hidden = false;
    $('kameraText').textContent = gleich ? `Achtung: Das sieht aus wie „${name(gleich.id)}“. Ist es wirklich „${name(id)}“?`
      : `Ist „${name(id)}“ ganz und scharf zu sehen?`;
  } catch (e) {
    $('kameraText').textContent = 'Das hat nicht geklappt: ' + e.message;
  } finally { warte(null); }
}
$('nochmal').onclick = kameraBereit;
$('passt').onclick = async () => {
  const id = lernId, karte = aufgenommen;
  if (!karte) return;
  const jpeg = karte.toDataURL('image/jpeg', 0.85);
  try {
    await speichere(id, jpeg);
    await erkennung('lerne', { id, bild: pixel(karte) });
  } catch (e) {
    $('kameraText').textContent = 'Speichern hat nicht geklappt: ' + (e?.message || e);
    return;
  }
  bilder.set(id, jpeg);
  navigator.storage?.persist?.();
  weiterLernen();
};
$('ueberspringen').onclick = () => { uebersprungen.add(lernId); weiterLernen(); };
function weiterLernen() {
  lernId = einzeln ? null : naechsteOffene();
  lernId ? kameraBereit() : geheZu('lernen');
}

// ---------- Sicherung ----------
$('sichern').onclick = async () => {
  const datei = new File([JSON.stringify({ format: 'reiche-scanner-1', karten: Object.fromEntries(bilder) })],
    'reiche-scanner-karten.json', { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(datei), download: datei.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('ladenGross').onclick = $('laden').onclick = async () => {
  const datei = await waehleDatei($('sicherungDatei'));
  if (!datei) return;
  try {
    const s = JSON.parse(await datei.text());
    if (s.format !== 'reiche-scanner-1') throw new Error('Das ist keine Sicherung dieser App.');
    const gut = Object.entries(s.karten).filter(([id, b]) => /^(FR|CH)\d\dP?$/.test(id) && /^data:image\/jpeg;base64,/.test(b));
    let i = 0;
    for (const [id, b] of gut) {
      warte('Sicherung wird geladen …', ++i / gut.length);
      await lerneBild(id, b);
      await speichere(id, b);
      bilder.set(id, b);
    }
    navigator.storage?.persist?.();
    zeigeLernen();
  } catch (e) { alert('Laden hat nicht geklappt: ' + (e?.message || e)); }
  finally { warte(null); }
};

// ---------- Karten-Link ----------
// karten.bin enthält die Referenzfotos, mit AES-GCM verschlüsselt. Der Schlüssel steht nur im Link hinter
// "#karten=". Diesen Teil einer Adresse schickt der Browser nie an den Server.
async function ladeAusLink(adresse) {
  const schluessel = adresse.match(/#karten=([\w-]{43})(?![\w-])/)?.[1];
  if (!schluessel) {
    if (adresse.includes('karten=')) melde('Der Karten-Link ist unvollständig. Bitte lass ihn dir noch einmal schicken.');
    return false;
  }
  if (gelernt() === alleKarten().length) return true;
  try {
    warte('Karten werden geladen …');
    const antwort = await fetch('karten.bin');
    if (!antwort.ok) throw new Error('Die Karten sind gerade nicht erreichbar.');
    const daten = await antwort.arrayBuffer();
    const roh = Uint8Array.from(atob(schluessel.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', roh, 'AES-GCM', false, ['decrypt']);
    let klar;
    try { klar = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: daten.slice(0, 12) }, key, daten.slice(12)); }
    catch { throw new Error('Der Link passt nicht zu den Karten. Bitte lass ihn dir noch einmal schicken.'); }
    // Aufbau: Länge des Kopfs (4 Byte), Kopf als JSON {id: Bytes}, danach die JPEGs hintereinander.
    const kopfLaenge = new DataView(klar).getUint32(0, true);
    const kopf = Object.entries(JSON.parse(new TextDecoder().decode(new Uint8Array(klar, 4, kopfLaenge))));
    let ab = 4 + kopfLaenge, i = 0;
    for (const [id, laenge] of kopf) {
      const jpeg = new Blob([new Uint8Array(klar, ab, laenge)], { type: 'image/jpeg' });
      ab += laenge;
      warte('Karten werden geladen …', ++i / kopf.length);
      if (bilder.has(id)) continue;      // selbst eingelernte Karten nicht überschreiben
      const url = await new Promise((ok, fehler) => {
        const l = new FileReader();
        l.onload = () => ok(l.result);
        l.onerror = () => fehler(l.error);
        l.readAsDataURL(jpeg);
      });
      await lerneBild(id, url);
      await speichere(id, url);
      bilder.set(id, url);
    }
    navigator.storage?.persist?.();
    melde('Alle Karten sind geladen. Du kannst jetzt scannen.');
    return true;
  } catch (e) {
    melde('Karten laden hat nicht geklappt: ' + (e?.message || e));
    return false;
  } finally { warte(null); zeigeLeiste(); }
}
$('linkEinfuegen').onclick = async () => {
  const link = prompt('Karten-Link hier einfügen:');
  if (!link) return;
  if (!link.includes('#karten=')) return alert('Das ist kein Karten-Link.');
  geheZu(null);
  await ladeAusLink(link.trim());
};
addEventListener('hashchange', () => ladeAusLink(location.hash));

async function lerneBild(id, jpeg) {
  const i = await ladeBild(jpeg);
  return erkennung('lerne', { id, bild: pixel(zeichne(i, i.naturalWidth, i.naturalHeight)) });
}

// ---------- Los ----------
bilder = await alle();
if (bilder.size) navigator.storage?.persist?.();     // Browser bitten, die Fotos nicht aufzuräumen
referenzenBereit = (async () => { for (const [id, b] of bilder) await lerneBild(id, b); })();
referenzenBereit.catch(e => melde('Die Bilderkennung konnte nicht starten: ' + e.message));
jQuery(document).on('stand', zeigeLeiste);
zeigeLeiste();
document.documentElement.dataset.bereit = '1';
ladeAusLink(location.hash);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
