"use client";

import { useState, type ChangeEvent } from "react";
import { api, type ImportResult } from "@/lib/api";
import { downloadTemplate, readProductFile, type SheetRow } from "@/lib/spreadsheet";

/**
 * Import products from Excel or CSV in two steps:
 *  1. choose a file: the API does a dry run and says what would be added or changed
 *  2. confirm: the same rows are saved, all or nothing
 */
export function ProductImport({ onCancel, onDone }: { onCancel: () => void; onDone: (message: string) => void }) {
  const [file, setFile] = useState<{ name: string; rows: SheetRow[] } | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const chosen = e.target.files?.[0];
    e.target.value = ""; // choosing the same file again still triggers a change
    if (!chosen) return;
    setBusy(true);
    setError(null);
    setPreview(null);
    setFile(null);
    try {
      const { rows, missing } = await readProductFile(chosen);
      if (missing.length) throw new Error(`The first row must have column headings. Missing: ${missing.join(", ")}`);
      if (rows.length === 0) throw new Error("The file has headings but no products under them");
      setFile({ name: chosen.name, rows });
      setPreview(await api<ImportResult>("/products/import", { method: "POST", body: JSON.stringify({ dryRun: true, rows }) }));
      setKey(crypto.randomUUID()); // a new file is a new import
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read the file");
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportResult>("/products/import", {
        method: "POST", idempotencyKey: key, body: JSON.stringify({ dryRun: false, rows: file.rows }),
      });
      if (!r.committed) {
        setPreview(r); // something changed since the preview: show the new problems
        return;
      }
      onDone(`Imported ${file.name}: ${r.created} added, ${r.updated} updated, ${r.unchanged} unchanged`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  const count = preview ? preview.created + preview.updated : 0;
  const ready = preview && preview.errors.length === 0 && count > 0;

  return (
    <section className="card stack">
      <h3>Import products from Excel</h3>
      <ol className="steps small">
        <li>
          Use a sheet with headings in the first row: <strong>Name</strong> and <strong>Selling price</strong> are
          required; SKU, Barcode, Category, Unit, Buying price and Tax are optional.{" "}
          <button type="button" className="linklike" onClick={downloadTemplate}>Download a template</button>
        </li>
        <li>Rows with a SKU, barcode or name you already have update that product. Blank cells leave it as it is.</li>
        <li>Nothing is saved until you confirm, and if any row has a problem nothing is saved at all.</li>
      </ol>
      <p className="muted small">
        Tip: in Excel, format the Barcode column as Text before typing, or barcodes starting with 0 lose that 0.
      </p>

      <div className="row wrap">
        <label className="file-button">
          <input type="file" accept=".xlsx,.csv" onChange={choose} disabled={busy} />
          <span className="button secondary">{file ? "Choose another file" : "Choose a file (.xlsx or .csv)"}</span>
        </label>
        {file && <span className="muted small">{file.name} · {file.rows.length} rows</span>}
        {busy && <span className="muted small">Checking…</span>}
      </div>

      {error && <div className="alert error" role="alert">{error}</div>}

      {preview && (
        <div className="stack">
          <div className="row wrap" style={{ gap: 8 }}>
            <span className="pill good">{preview.created} new</span>
            <span className="pill">{preview.updated} updated</span>
            <span className="pill">{preview.unchanged} unchanged</span>
            {preview.errors.length > 0 && <span className="pill bad">{preview.errors.length} with problems</span>}
          </div>
          {preview.errors.length > 0 && (
            <>
              <div className="alert error">Fix these rows in your file and choose it again. Nothing has been saved.</div>
              <div className="import-errors">
                <table>
                  <thead><tr><th style={{ width: 70 }}>Row</th><th>Problem</th></tr></thead>
                  <tbody>
                    {preview.errors.slice(0, 200).map((e, i) => (
                      <tr key={i}><td>{e.row}</td><td>{e.message}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.errors.length > 200 && <p className="muted small">…and {preview.errors.length - 200} more.</p>}
            </>
          )}
        </div>
      )}

      <div className="row">
        <button type="button" onClick={commit} disabled={!ready || busy}>
          {busy && preview ? "Importing…" : ready ? `Import ${count} product${count === 1 ? "" : "s"}` : "Import"}
        </button>
        <button type="button" className="secondary" onClick={onCancel}>Close</button>
      </div>
    </section>
  );
}