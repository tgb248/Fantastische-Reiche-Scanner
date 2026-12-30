// Referenzfotos liegen in IndexedDB, also nur auf diesem Gerät.
const db = new Promise((ok, fehler) => {
  const r = indexedDB.open('reiche-scanner', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('karten');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fehler(r.error);
});

async function vorgang(modus, fn) {
  const tx = (await db).transaction('karten', modus);
  const r = fn(tx.objectStore('karten'));
  return new Promise((ok, fehler) => {
    tx.oncomplete = () => ok(r.result);
    tx.onerror = tx.onabort = () => fehler(tx.error);
  });
}

// Wert ist ein JPEG als Data-URL. (Blobs in IndexedDB machen in Safari gelegentlich Ärger.)
export const speichere = (id, jpeg) => vorgang('readwrite', s => s.put(jpeg, id));

export async function alle() {
  const [ids, werte] = await Promise.all([
    vorgang('readonly', s => s.getAllKeys()), vorgang('readonly', s => s.getAll())]);
  return new Map(ids.map((id, i) => [id, werte[i]]));
}
