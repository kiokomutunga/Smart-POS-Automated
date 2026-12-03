import { readSheet } from "read-excel-file/browser";

/**
 * Turns an Excel (.xlsx) or CSV file into product rows for POST /products/import.
 * Columns are found by their heading, in any order, so people can use their own
 * sheets. Values are sent as typed; the API understands "Zero rated", "kg",
 * "1,250.50" and so on, and reports problems by row number.
 */

type Cell = string | number | boolean | Date | null;
export type SheetRow = Record<string, string | number | null> & { row: number };

/** Field name -> headings we accept for it (lowercase, spaces and symbols ignored). */
const COLUMNS: Record<string, string[]> = {
  name: ["name", "productname", "product", "item", "itemname", "description"],
  sku: ["sku", "code", "itemcode", "productcode"],
  barcode: ["barcode", "ean", "upc", "gtin"],
  category: ["category", "group", "department"],
  unit: ["unit", "uom", "unitofmeasure"],
  sellingPrice: ["sellingprice", "price", "retailprice", "sellingpricekes", "pricekes"],
  costPrice: ["buyingprice", "costprice", "cost", "buyingpricekes", "costkes"],
  taxCategory: ["tax", "vat", "taxcategory", "vatcategory", "taxtype"],
};
const REQUIRED = ["name", "sellingPrice"];
const HEADINGS = ["Name", "SKU", "Barcode", "Category", "Unit", "Selling price", "Buying price", "Tax"];

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

export async function readProductFile(file: File): Promise<{ rows: SheetRow[]; missing: string[] }> {
  const grid: Cell[][] = file.name.toLowerCase().endsWith(".csv") ? parseCsv(await file.text()) : await readSheet(file);
  const [header = [], ...body] = grid;

  const columnOf: Record<string, number> = {};
  header.forEach((h, i) => {
    const key = squash(String(h ?? ""));
    for (const [field, names] of Object.entries(COLUMNS)) {
      if (names.includes(key) && columnOf[field] === undefined) columnOf[field] = i;
    }
  });
  const missing = REQUIRED.filter((f) => columnOf[f] === undefined)
    .map((f) => (f === "name" ? "Name" : "Selling price"));

  const rows: SheetRow[] = [];
  body.forEach((cells, i) => {
    if (cells.every((c) => c === null || String(c).trim() === "")) return; // skip blank lines
    const row: SheetRow = { row: i + 2 }; // +1 for the header, +1 because sheets count from 1
    for (const [field, col] of Object.entries(columnOf)) {
      const v = cells[col] ?? null;
      row[field] = v instanceof Date ? v.toISOString() : typeof v === "boolean" ? String(v) : v;
    }
    rows.push(row);
  });
  return { rows, missing };
}

/** A small sheet showing the expected columns, which opens in Excel. */
export function downloadTemplate() {
  const lines = [
    HEADINGS,
    ["Sugar 2kg", "SUG-2KG", "6161100110017", "Groceries", "pcs", "230.00", "205.00", "Standard"],
    ["Bread 400g", "", "", "Bakery", "pcs", "65", "55", "Zero rated"],
    ["Tomatoes", "", "", "Fresh produce", "kg", "120", "80", "Exempt"],
  ];
  const csv = lines.map((l) => l.map(csvCell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "kyapta-products-template.csv" });
  a.click();
  URL.revokeObjectURL(url);
}

function csvCell(v: string) {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}