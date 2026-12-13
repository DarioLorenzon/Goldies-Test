/* =====================================
   GOLDIES
   Datei: csv.js
   Version: 3.2.0
===================================== */

async function loadCSV() {
    const kalender = await loadCalendar();
    const spieler = await loadPlayers();

    if (!kalender.length) {
        throw new Error("kalender.csv enthält keine Termine oder konnte nicht gelesen werden.");
    }
    if (!spieler.length) {
        throw new Error("spieler.csv enthält keine Spielernamen oder konnte nicht gelesen werden.");
    }

    const table = [[""], [""]];
    kalender.forEach(k => {
        table[0].push(String(k.Datum).trim());
        table[1].push(String(k.Typ || "").trim());
    });
    spieler.forEach(name => {
        const row = [name];
        while (row.length < table[0].length) row.push("");
        table.push(row);
    });
    return table;
}

const CSV_ASSET_VERSION = "3.2.0";

function parseCSVFile(path, validate) {
    const separator = path.includes("?") ? "&" : "?";
    const versionedPath = path + separator + "v=" + CSV_ASSET_VERSION;
    return new Promise((resolve, reject) => {
        Papa.parse(versionedPath, {
            download: true,
            header: true,
            delimiter: ",", // Explizit: kalender.csv und spieler.csv verwenden Kommas.
            skipEmptyLines: true,
            complete: res => {
                // In kalender.csv sind Ort und Zeit optionale Spalten.
                // PapaParse meldet deshalb bei Zeilen mit nur Datum und Typ
                // "TooFewFields". Das ist in diesem Datenformat erwartbar.
                const fatalErrors = (res.errors || []).filter(
                    err => err.code !== "TooFewFields"
                );
                if (fatalErrors.length) {
                    reject(new Error(path + ": CSV-Fehler: " + fatalErrors[0].message));
                    return;
                }
                try {
                    resolve(validate(res.data));
                } catch (err) {
                    reject(err);
                }
            },
            error: err => reject(new Error(path + " konnte nicht geladen werden: " + err.message))
        });
    });
}

async function loadCalendar() {
    return parseCSVFile("./kalender.csv", rows =>
        rows.filter(r => r.Datum && String(r.Datum).trim())
    );
}

async function loadPlayers() {
    return parseCSVFile("./spieler.csv", rows =>
        rows.filter(r => r.Name && String(r.Name).trim())
            .map(r => String(r.Name).trim())
    );
}

function mergeData(csv, dbData) {
    const result = [];
    const lookup = {};

    if (dbData && dbData.length > 2 && Array.isArray(dbData[0])) {
        for (let r = 2; r < dbData.length; r++) {
            const player = String(dbData[r]?.[0] || "").trim();
            for (let c = 1; c < dbData[0].length; c++) {
                const date = String(dbData[0][c] || "").trim();
                const value = dbData[r]?.[c] || "";
                if (value !== "") lookup[player + "|" + date] = value;
            }
        }
    }

    result.push([...csv[0]]);
    result.push([...csv[1]]);

    for (let r = 2; r < csv.length; r++) {
        const player = String(csv[r][0] || "").trim();
        const row = [player];
        for (let c = 1; c < csv[0].length; c++) {
            const date = String(csv[0][c] || "").trim();
            const key = player + "|" + date;
            const oldKey = player + "|" + date.substring(0, 5);
            row.push(lookup[key] ?? lookup[oldKey] ?? "");
        }
        result.push(row);
    }
    return result;
}
