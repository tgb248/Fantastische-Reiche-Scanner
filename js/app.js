import { speichere, alle } from './speicher.js';

const $ = id => document.getElementById(id);
const SEITEN = { start: 'Reiche-Scanner', lernen: 'Karten einlernen', kamera: 'Karte aufnehmen', pruefen: 'Erkannte Karten' };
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

// ---------- Zustand ----------
const stand = Object.assign(
  { discard: [], hand: [], aktionen: '', farben: true, items: false, spieler: 2 },
  JSON.parse(localStorage.getItem('scanner') || '{}'));
let bilder = new Map();      // id -> Referenzfoto als Data-URL
let namen = {};
let referenzenBereit;

function sichereStand() { localStorage.setItem('scanner', JSON.stringify(stand)); }

function wendeEinstellungenAn() {
  window.cursedHoardSuits = stand.farben;
  window.playerCount = stand.spieler;
  stand.farben ? deck.enableCursedHoardSuits() : deck.disableCursedHoardSuits();
  stand.items ? deck.enableCursedHoardItems() : deck.disableCursedHoardItems();
}

const karteVon = id => deck.getCardById(id);
const alleKarten = () => [...Object.values(deck.cards), ...Object.values(deck.cursedItems)];
const name = id => namen[id + '.name'] || karteVon(id)?.name || id;
const farbname = suit => namen['suit.' + suit] || suit;

async function ladeNamen() {
  const text = await (await fetch('punkte/i18n/Messages_de.properties')).text();
  for (const zeile of text.split(/\r?\n/)) {
    const m = zeile.match(/^((?:FR|CH)\w+\.name|suit\.[\w-]+)\s*=\s*(.*)$/);
    if (m) namen[m[1]] = m[2].replace(/<[^>]*>/g, '').trim();
  }
  namen['FR55.name'] ??= 'Phönix';
}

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
function zeige() {
  const seite = SEITEN[location.hash.slice(1)] ? location.hash.slice(1) : 'start';
  // Nach einem Neuladen gibt es kein Foto und keine laufende Aufnahme mehr.
  if ((seite === 'pruefen' && !pruefung) || (seite === 'kamera' && !lernId)) return geheZu(seite === 'kamera' ? 'lernen' : 'start');
  for (const s in SEITEN) $(s).hidden = s !== seite;
  $('titel').textContent = SEITEN[seite];
  $('zurueck').hidden = seite === 'start';
  if (seite === 'start') zeigeStart();
  if (seite === 'lernen') zeigeLernen();
  seite === 'kamera' ? starteKamera() : stoppeKamera();
  scrollTo(0, 0);
}
function geheZu(seite) { location.replace('#' + seite); }
addEventListener('hashchange', zeige);
$('zurueck').onclick = () => geheZu($('kamera').hidden ? 'start' : 'lernen');

// ---------- Start ----------
function zeigeStart() {
  for (const b of document.querySelectorAll('.bereich')) {
    const art = b.dataset.bereich;
    b.querySelector('.anzahl').textContent = stand[art].length === 1 ? '1 Karte' : stand[art].length + ' Karten';
    b.querySelector('.karten').replaceChildren(...stand[art].map(id => {
      const li = el('li', { className: 'karte' }, el('span', { className: 'name', textContent: name(id) }),
        el('button', { textContent: '✕', ariaLabel: name(id) + ' entfernen', onclick: () => aendere(art, stand[art].filter(x => x !== id)) }));
      li.style.setProperty('--farbe', `var(--${karteVon(id).suit})`);
      return li;
    }));
  }
  const n = alleKarten().filter(k => bilder.has(k.id)).length;
  $('hinweisLernen').hidden = n > 0;
  document.querySelectorAll('.foto').forEach(k => { k.disabled = n === 0; });
  $('mitFarben').checked = stand.farben;
  $('mitItems').checked = stand.items;
  $('spieler').value = stand.spieler;
  zeigePunkte();
}

// Das Punkte-Tool nimmt Karten der Reihe nach an und lehnt überzählige ab. Karten, die einen
// zusätzlichen Platz schaffen, müssen deshalb zuerst kommen.
function handReihenfolge() {
  return [...stand.hand].sort((a, b) => (karteVon(b).extraCard ? 1 : 0) - (karteVon(a).extraCard ? 1 : 0));
}

function zeigePunkte() {
  $('ergebnis').hidden = stand.hand.length === 0;
  if (!stand.hand.length) return;
  discard.clear(); hand.clear();
  stand.discard.forEach(id => discard.addCard(karteVon(id)));
  hand.loadFromString(handReihenfolge().join() + '+' + stand.aktionen);
  $('punkte').textContent = hand.score(discard);

  const hinweise = [];
  const zuviel = stand.hand.filter(id => !hand.getCardById(id));
  if (zuviel.length) hinweise.push(`Zu viele Handkarten. Nicht gezählt: ${zuviel.map(name).join(', ')}.`);
  const wahl = stand.hand.filter(id => karteVon(id).action && !stand.aktionen.includes(id + ':'));
  if (wahl.length) hinweise.push(`Noch zu entscheiden im Punkte-Tool: ${wahl.map(name).join(', ')}.`);
  if (!stand.discard.length && stand.hand.some(id => karteVon(id).referencesDiscardArea)) hinweise.push('Eine deiner Karten zählt die Ablage. Fotografiere sie noch.');
  $('punkteHinweis').textContent = hinweise.join(' ');
}

function aendere(art, ids) {
  stand[art] = [...new Set(ids)];
  if (art === 'hand') stand.aktionen = '';
  sichereStand();
  zeigeStart();
}

// Jede Karte gibt es nur einmal: Was neu dazukommt, verschwindet aus dem anderen Bereich.
function fuegeHinzu(art, ids) {
  const andere = art === 'hand' ? 'discard' : 'hand';
  const doppelt = stand[andere].filter(id => ids.includes(id));
  if (doppelt.length) {
    stand[andere] = stand[andere].filter(id => !ids.includes(id));
    if (andere === 'hand') stand.aktionen = '';
  }
  aendere(art, [...stand[art], ...ids]);
  melde(doppelt.length ? `${doppelt.map(name).join(', ')} lag schon ${andere === 'hand' ? 'in der Hand' : 'in der Ablage'} und wurde dort entfernt. Bitte kurz prüfen.` : '');
}

for (const b of document.querySelectorAll('.bereich')) {
  const art = b.dataset.bereich;
  b.querySelector('.foto').onclick = async () => {
    const datei = await waehleDatei($('fotoDatei'));
    if (datei) werteAus(datei, art);
  };
  b.querySelector('.dazu').onclick = async () => {
    const id = await waehleKarte([...stand.hand, ...stand.discard]);
    if (id) fuegeHinzu(art, [id]);
  };
}

$('zumTool').onclick = () => {
  const p = [];
  const erw = [stand.items && 'ch_items', stand.farben && 'ch_suits'].filter(Boolean);
  p.push('expansions=' + (erw.join() || 'keine'), 'playerCount=' + stand.spieler);
  p.push('hand=' + handReihenfolge().join() + '%2B' + stand.aktionen);
  if (stand.discard.length) p.push('discard=' + stand.discard.join());
  location.href = 'punkte/index.html?' + p.join('&');
};
$('naechster').onclick = () => { melde(''); aendere('hand', []); scrollTo(0, 0); };
$('neueRunde').onclick = () => {
  if (!confirm('Ablage und Handkarten leeren?')) return;
  melde(''); stand.discard = []; aendere('hand', []); scrollTo(0, 0);
};

function einstellung() {
  stand.farben = $('mitFarben').checked;
  stand.items = $('mitItems').checked;
  stand.spieler = +$('spieler').value;
  wendeEinstellungenAn();
  entferneUnbekannte();
  sichereStand();
  zeigeStart();
}
['mitFarben', 'mitItems', 'spieler'].forEach(id => { $(id).onchange = einstellung; });

function entferneUnbekannte() {
  for (const art of ['hand', 'discard']) {
    const gut = [...new Set(stand[art])].filter(id => karteVon(id));
    if (art === 'hand' && gut.length !== stand.hand.length) stand.aktionen = '';
    stand[art] = gut;
  }
}

// Aus dem Punkte-Tool zurück: dortige Änderungen übernehmen.
function liesAdresse() {
  if (!location.search) return;
  const p = Object.fromEntries(location.search.slice(1).split('&').map(t => t.split('=').map(decodeURIComponent)));
  stand.farben = (p.expansions || '').includes('ch_suits');
  stand.items = (p.expansions || '').includes('ch_items');
  if (['2', '3', '4', '5', '6'].includes(p.playerCount)) stand.spieler = +p.playerCount;
  const [ids, aktionen] = (p.hand || '').split('+');
  stand.hand = ids ? ids.split(',') : [];
  stand.aktionen = aktionen || '';
  stand.discard = p.discard ? p.discard.split(',') : [];
  history.replaceState(null, '', location.pathname);
}

// ---------- Kartenauswahl ----------
function waehleKarte(ohne = [], vorschlaege = []) {
  return new Promise(ok => {
    const d = $('auswahl'), filter = $('filter');
    let ergebnis = null;
    const zeile = k => {
      const b = el('button', { className: 'wahl', onclick: () => { ergebnis = k.id; d.close(); } }, el('span', { textContent: name(k.id) }));
      b.style.setProperty('--farbe', `var(--${k.suit})`);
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
      el('button', { textContent: 'Ändern', ariaLabel: name(k.id) + ' ändern', onclick: async () => {
        const id = await waehleKarte(karten.map(o => o.id), (k.andere || []).map(a => a.id));
        if (id) { k.id = id; k.sicher = true; zeigePruefung(); }
      } }),
      el('button', { textContent: '✕', ariaLabel: name(k.id) + ' entfernen', onclick: () => { karten.splice(i, 1); zeigePruefung(); } }));
    li.style.setProperty('--farbe', `var(--${karteVon(k.id).suit})`);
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
  geheZu('start');
  fuegeHinzu(art, karten.map(k => k.id));
};

// ---------- Einlernen ----------
let lernId = null, einzeln = false, uebersprungen = new Set(), aufgenommen = null, strom = null;

function zeigeLernen() {
  const karten = alleKarten(), n = karten.filter(k => bilder.has(k.id)).length;
  $('lernStand').textContent = `${n} von ${karten.length}`;
  $('kameraStart').disabled = n === karten.length;
  $('sichern').disabled = bilder.size === 0;
  $('lernListe').replaceChildren(...gruppiert(karten, k => {
    const b = el('button', { className: 'wahl', onclick: () => { einzeln = true; lernId = k.id; geheZu('kamera'); } },
      el('span', { textContent: name(k.id) }),
      bilder.has(k.id) ? el('img', { src: bilder.get(k.id), alt: 'eingelernt' }) : el('em', { textContent: 'fehlt' }));
    b.style.setProperty('--farbe', `var(--${k.suit})`);
    return b;
  }));
}

const naechsteOffene = () => alleKarten().find(k => !bilder.has(k.id) && !uebersprungen.has(k.id))?.id;
$('kameraStart').onclick = () => {
  einzeln = false; uebersprungen = new Set(); lernId = naechsteOffene();
  geheZu('kamera');
};
$('zumLernen').onclick = $('lernenOeffnen').onclick = () => geheZu('lernen');

function kameraBereit() {
  aufgenommen = null;
  const karten = alleKarten();
  $('kameraKarte').textContent = name(lernId);
  $('kameraText').textContent = `${farbname(karteVon(lernId).suit)}, Karte ${karten.findIndex(k => k.id === lernId) + 1} von ${karten.length}. ` +
    (strom ? 'Karte in den Rahmen legen, so groß wie möglich und ohne Spiegelung.' : 'Die Kamera ist hier nicht verfügbar. Wähle stattdessen ein Foto aus.');
  $('vorschau').hidden = true;
  $('aufnahme').hidden = false;
  $('bestaetigen').hidden = true;
  $('ausloesen').disabled = !strom;
  $('ueberspringen').hidden = einzeln;
}
async function starteKamera() {
  kameraBereit();
  if (strom || !navigator.mediaDevices) return;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } } });
    // Während der Erlaubnisfrage kann die Seite schon verlassen worden sein.
    if ($('kamera').hidden || strom) return s.getTracks().forEach(t => t.stop());
    strom = s;
    $('video').srcObject = s;
    await $('video').play();
  } catch { /* Ohne Kamera bleibt die Fotoauswahl. */ }
  if (!$('kamera').hidden && !aufgenommen) kameraBereit();
}
function stoppeKamera() {
  strom?.getTracks().forEach(t => t.stop());
  strom = null;
}

$('ausloesen').onclick = () => {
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
$('laden').onclick = async () => {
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

async function lerneBild(id, jpeg) {
  const i = await ladeBild(jpeg);
  return erkennung('lerne', { id, bild: pixel(zeichne(i, i.naturalWidth, i.naturalHeight)) });
}

// ---------- Los ----------
liesAdresse();
await ladeNamen();
wendeEinstellungenAn();
entferneUnbekannte();
sichereStand();
bilder = await alle();
referenzenBereit = (async () => { for (const [id, b] of bilder) await lerneBild(id, b); })();
referenzenBereit.catch(e => melde('Die Bilderkennung konnte nicht starten: ' + e.message));
zeige();
document.documentElement.dataset.bereit = '1';
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
