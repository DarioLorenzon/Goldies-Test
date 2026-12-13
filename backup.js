/* =====================================
   GOLDIES
   Datei: backup.js
   Version: 3.2.0
===================================== */

async function createDailyBackup() {
    const today = new Date().toISOString().substring(0, 10);
    const backupRef = db.collection("backup").doc(today);
    const backupDoc = await backupRef.get();
    if (backupDoc.exists) return;

    const doc = await db.collection("training").doc("list").get();
    if (!doc.exists) return;

    // Beschädigte/fehlende Daten niemals als Sicherung ablegen.
    const d = doc.data();
    if (typeof d.json !== "string" || !d.json.trim()) {
        throw new Error("Backup abgebrochen: Trainingsdaten sind leer oder ungültig.");
    }
    JSON.parse(d.json);

    await backupRef.set({
        created: firebase.firestore.FieldValue.serverTimestamp(),
        version: "3.2.0",
        json: d.json,
        comments: d.comments || {}
    });
}

async function listBackups() {
    try {
        const snapshot = await db.collection("backup").get();
        const backups = [];
        snapshot.forEach(doc => backups.push(doc.id));
        backups.sort().reverse();
        return backups;
    } catch (err) {
        console.error(err);
        throw new Error("Backups konnten nicht geladen werden.");
    }
}

async function restoreBackup() {
    const backups = await listBackups();
    if (!backups.length) {
        alert("Keine Backups vorhanden.");
        return;
    }
    const selected = prompt("Welches Backup wiederherstellen?\n\n" + backups.join("\n"));
    if (!selected) return;
    if (!backups.includes(selected)) {
        alert("Ungültige Backup-Auswahl.");
        return;
    }
    const doc = await db.collection("backup").doc(selected).get();
    if (!doc.exists) {
        alert("Backup nicht gefunden.");
        return;
    }
    const backup = doc.data();
    if (typeof backup.json !== "string" || !backup.json.trim()) {
        alert("Das Backup enthält keine gültigen Trainingsdaten.");
        return;
    }
    try {
        JSON.parse(backup.json);
    } catch {
        alert("Das Backup ist beschädigt und kann nicht wiederhergestellt werden.");
        return;
    }
    if (!confirm("Backup " + selected + " wirklich wiederherstellen?")) return;

    // Vor der Wiederherstellung aktuellen Stand sichern, soweit noch kein Tagesbackup besteht.
    await createDailyBackup();
    await db.collection("training").doc("list").set({
        json: backup.json,
        comments: backup.comments || {},
        schemaVersion: 2,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    await load();
    alert("Backup erfolgreich wiederhergestellt.");
}

async function synchronizeCSV() {
    try {
        await createDailyBackup();
        const csv = await loadCSV();
        const ref = db.collection("training").doc("list");

        await db.runTransaction(async transaction => {
            const doc = await transaction.get(ref);
            let dbData = [];
            let comments = {};

            if (doc.exists) {
                const d = doc.data();
                dbData = parseStoredData(d);
                comments = d.comments && typeof d.comments === "object" ? d.comments : {};
            }

            const merged = mergeData(csv, dbData);
            transaction.set(ref, {
                json: JSON.stringify(merged),
                comments,
                schemaVersion: 2,
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            });
        });

        await load();
        alert("CSV erfolgreich synchronisiert.");
    } catch (err) {
        console.error(err);
        alert("Fehler beim Synchronisieren. Es wurden keine unvollständigen CSV-Daten gespeichert.\n\n" + (err.message || err));
    }
}
