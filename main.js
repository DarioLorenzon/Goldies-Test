/* =====================================
   GOLDIES
   -------------------------------------
   Datei: main.js
   Version: 3.2.2
   Sichere Speicherung mit Transaktion und Änderungsabgleich
===================================== */

let data = [];
let comments = {};
let currentCommentDate = null;
let initialized = false;
let saveTimer = null;

// Letzter bestätigter Serverstand. Änderungen werden gegen diesen Stand
// ermittelt und innerhalb einer Firestore-Transaktion in den neuesten
// Serverstand eingearbeitet.
let lastSavedData = null;
let lastSavedComments = null;
let saveQueue = Promise.resolve();

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function autoSave() {
    if (!initialized) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        save().catch(err => {
            console.error("Goldies: Speichern fehlgeschlagen", err);
            alert("Die Anmeldung konnte nicht gespeichert werden. Bitte Internetverbindung prüfen und später erneut versuchen.");
        });
    }, 500);
}

function parseStoredData(docData) {
    if (!docData || typeof docData.json !== "string" || !docData.json.trim()) {
        throw new Error("Der gespeicherte Datenbestand ist leer oder ungültig. Aus Sicherheitsgründen wird nichts überschrieben.");
    }
    let parsed;
    try {
        parsed = JSON.parse(docData.json);
    } catch (err) {
        throw new Error("Die gespeicherten Trainingsdaten sind beschädigt. Aus Sicherheitsgründen wird nichts überschrieben.");
    }
    if (!Array.isArray(parsed) || parsed.length < 2 || !Array.isArray(parsed[0])) {
        throw new Error("Die Struktur der gespeicherten Trainingsdaten ist ungültig. Es wird nichts überschrieben.");
    }
    return parsed;
}

function applyCellChanges(base, local, target) {
    const result = clone(target);
    const targetRows = new Map();
    for (let r = 2; r < result.length; r++) {
        targetRows.set(String(result[r]?.[0] || "").trim(), r);
    }

    const targetCols = new Map();
    for (let c = 1; c < (result[0] || []).length; c++) {
        const date = String(result[0][c] || "").trim();
        if (date) targetCols.set(date, c);
    }

    for (let r = 2; r < local.length; r++) {
        const player = String(local[r]?.[0] || "").trim();
        const baseRow = (base || []).findIndex((row, i) => i >= 2 &&
            String(row?.[0] || "").trim() === player);
        if (!player || baseRow < 0) continue;

        let targetRow = targetRows.get(player);
        if (targetRow === undefined) {
            // Eine Person kann bereits in der aktuellen CSV stehen, aber im
            // älteren Firestore-Datensatz noch fehlen (z.B. neu hinzugefügte
            // Spielerinnen). Die Zeile wird ergänzt, statt Änderungen zu verwerfen.
            const newRow = new Array((result[0] || []).length).fill("");
            newRow[0] = player;

            // Die Reihenfolge aus der aktuellen CSV ist massgebend.
            // Fehlende Spielerinnen vor der naechsten bekannten Person einfuegen,
            // statt sie ans Tabellenende zu verschieben.
            let insertAt = -1;
            for (let next = r + 1; next < local.length; next++) {
                const nextPlayer = String(local[next]?.[0] || "").trim();
                if (nextPlayer && targetRows.has(nextPlayer)) {
                    insertAt = targetRows.get(nextPlayer);
                    break;
                }
            }

            // Falls keine spaetere Person existiert, hinter der letzten
            // bereits bekannten vorherigen Person einfuegen.
            if (insertAt < 0) {
                for (let prev = r - 1; prev >= 2; prev--) {
                    const prevPlayer = String(local[prev]?.[0] || "").trim();
                    if (prevPlayer && targetRows.has(prevPlayer)) {
                        insertAt = targetRows.get(prevPlayer) + 1;
                        break;
                    }
                }
            }
            if (insertAt < 0) insertAt = result.length;

            result.splice(insertAt, 0, newRow);
            // Nach dem Einfuegen haben sich die Zeilenindizes verschoben.
            for (const [name, index] of targetRows.entries()) {
                if (index >= insertAt) targetRows.set(name, index + 1);
            }
            targetRow = insertAt;
            targetRows.set(player, targetRow);
        }

        for (let c = 1; c < (local[0] || []).length; c++) {
            const date = String(local[0][c] || "").trim();
            if (!date) continue;
            const baseCol = (base[0] || []).findIndex((v, i) => i > 0 &&
                String(v || "").trim() === date);
            if (baseCol < 0) continue;

            const before = base[baseRow]?.[baseCol] || "";
            const after = local[r]?.[c] || "";
            if (before === after) continue;

            const targetCol = targetCols.get(date);
            if (targetCol === undefined) {
                throw new Error("Der Termin " + date + " fehlt im aktuellen Datenbestand. Bitte CSV synchronisieren; es wurde nichts überschrieben.");
            }
            result[targetRow][targetCol] = after;
        }
    }
    // Nach dem Zusammenführen die Reihenfolge der aktuellen Spielerliste
    // wiederherstellen. Das ist auch wichtig, wenn eine frühere Version eine
    // neue Spielerin bereits ans Ende des Firebase-Datensatzes angehängt hat.
    // Personen, die nur im Serverbestand vorkommen, bleiben erhalten und
    // werden hinter den bekannten CSV-Personen belassen.
    const playerOrder = new Map();
    for (let r = 2; r < local.length; r++) {
        const name = String(local[r]?.[0] || "").trim();
        if (name && !playerOrder.has(name)) playerOrder.set(name, r - 2);
    }

    const indexedRows = result.slice(2).map((row, index) => ({ row, index }));
    indexedRows.sort((a, b) => {
        const nameA = String(a.row?.[0] || "").trim();
        const nameB = String(b.row?.[0] || "").trim();
        const rankA = playerOrder.has(nameA) ? playerOrder.get(nameA) : Number.MAX_SAFE_INTEGER;
        const rankB = playerOrder.has(nameB) ? playerOrder.get(nameB) : Number.MAX_SAFE_INTEGER;
        return rankA - rankB || a.index - b.index;
    });
    result.splice(2, result.length - 2, ...indexedRows.map(item => item.row));

    return result;
}

function applyCommentChanges(base, local, target) {
    const result = { ...(target || {}) };
    const keys = new Set([
        ...Object.keys(base || {}),
        ...Object.keys(local || {})
    ]);
    for (const key of keys) {
        const before = (base || {})[key] || "";
        const after = (local || {})[key] || "";
        if (before === after) continue;
        if (after === "") delete result[key];
        else result[key] = after;
    }
    return result;
}

function mergeLocalChanges(base, current, server) {
    // Änderungen, die während eines laufenden Speichervorgangs lokal entstehen,
    // werden auf den gerade bestätigten Serverstand aufgesetzt.
    return applyCellChanges(base, current, server);
}

async function load() {
    initialized = false;
    clearTimeout(saveTimer);

    try {
        const csv = await loadCSV();
        const ref = db.collection("training").doc("list");
        const doc = await ref.get();

        if (doc.exists) {
            const docData = doc.data();
            const dbData = parseStoredData(docData);
            comments = docData.comments && typeof docData.comments === "object"
                ? clone(docData.comments) : {};
            data = mergeData(csv, dbData);
            lastSavedData = clone(data);
            lastSavedComments = clone(comments);
        } else {
            // Erstinitialisierung: nur bei bestätigtem "Dokument existiert nicht".
            data = mergeData(csv, []);
            comments = {};
            lastSavedData = [];
            lastSavedComments = {};
        }

        initialized = true;
        if (!doc.exists) await save();
        draw();
    } catch (err) {
        initialized = false;
        console.error("Goldies: Laden fehlgeschlagen", err);
        const table = document.getElementById("t");
        if (table) table.innerHTML = "";
        alert("Die Goldies-Daten konnten nicht sicher geladen werden.\n\nEs wurde nichts gespeichert oder gelöscht.\n\n" + (err.message || err));
    }
}

async function saveNow() {
    if (!initialized || !Array.isArray(lastSavedData) || !lastSavedComments) {
        throw new Error("Die App ist noch nicht vollständig geladen. Speichern wurde aus Sicherheitsgründen abgebrochen.");
    }

    const localSnapshot = clone(data);
    const commentsSnapshot = clone(comments);
    const baseSnapshot = clone(lastSavedData);
    const baseCommentsSnapshot = clone(lastSavedComments);
    // Vor der ersten Änderung des Tages den bisherigen Serverstand sichern.
    await createDailyBackup();

    const ref = db.collection("training").doc("list");

    let committedData;
    let committedComments;

    await db.runTransaction(async transaction => {
        const doc = await transaction.get(ref);

        if (!doc.exists) {
            // Nur eine echte Erstinitialisierung darf ein neues Dokument anlegen.
            if (baseSnapshot.length !== 0) {
                throw new Error("Der Trainings-Datensatz ist unerwartet verschwunden. Es wird nichts neu angelegt.");
            }
            committedData = localSnapshot;
            committedComments = commentsSnapshot;
        } else {
            const remote = doc.data();
            const remoteData = parseStoredData(remote);
            const remoteComments = remote.comments && typeof remote.comments === "object"
                ? remote.comments : {};

            committedData = applyCellChanges(baseSnapshot, localSnapshot, remoteData);
            committedComments = applyCommentChanges(
                baseCommentsSnapshot, commentsSnapshot, remoteComments
            );
        }

        transaction.set(ref, {
            json: JSON.stringify(committedData),
            comments: committedComments,
            schemaVersion: 2,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
    });

    // Baseline ist der bestätigte Serverstand. Lokale Änderungen, die während
    // des Speicherns neu hinzukamen, bleiben erhalten und werden danach gesichert.
    const currentData = clone(data);
    const currentComments = clone(comments);
    data = mergeLocalChanges(localSnapshot, currentData, committedData);
    comments = applyCommentChanges(commentsSnapshot, currentComments, committedComments);
    lastSavedData = clone(committedData);
    lastSavedComments = clone(committedComments);
}

function save() {
    const operation = saveQueue.then(() => saveNow());
    saveQueue = operation.catch(err => {
        console.error("Goldies: Speicherwarteschlange", err);
    });
    return operation;
}

// START
load();
