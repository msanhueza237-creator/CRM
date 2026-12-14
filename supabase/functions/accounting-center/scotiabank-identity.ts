import { bankIsoDate } from "./bank-normalizers.ts";

export type ScotiabankIdentity = {
  currency: "CLP" | "USD";
  account_hint: string;
  requires_existing_account: boolean;
};

// Labels are exact, in column A, before the movement header. Never inspect narratives.
export function scotiabankIdentity(rows: unknown[][], headerIndex: number): ScotiabankIdentity {
  if (!Number.isInteger(headerIndex) || headerIndex < 0 || headerIndex >= rows.length)
    throw new Error("Encabezado de Scotiabank no verificable.");
  const metadata = rows.slice(0, headerIndex);
  const label = (value: unknown) => String(value ?? "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const exact = (names: string[], mode: "required" | "optional" | "allowBlank" = "required"): unknown => {
    const found = metadata.filter(row => names.includes(label(row[0])));
    if (found.length !== 1) {
      if (mode === "optional" && found.length === 0) return undefined;
      throw new Error("Metadato de Scotiabank ausente o ambiguo: " + names[0]);
    }
    if (found[0].slice(2).some(value => String(value ?? "").trim()))
      throw new Error("Metadato de Scotiabank con valores adicionales: " + names[0]);
    const value = found[0][1];
    if (mode !== "allowBlank" && !String(value ?? "").trim()) throw new Error("Metadato vacío: " + names[0]);
    return value;
  };
  const numberId = (value: unknown, line: boolean): string => {
    if (typeof value === "number" && (!Number.isSafeInteger(value) || value < 0))
      throw new Error("Identificador bancario numérico no seguro.");
    const text = String(value ?? "").trim();
    const valid = line ? /^\d{5,15}$/.test(text) : /^\d[\d-]{3,23}\d$/.test(text);
    if (!valid || /^0+$/.test(text.replace(/-/g, "")))
      throw new Error("Identificador bancario inválido; no se usará una cuenta genérica.");
    return text;
  };
  const currency = String(exact(["moneda"])).trim().toUpperCase();
  if (currency !== "CLP" && currency !== "USD") throw new Error("Moneda bancaria no admitida.");
  const line = exact(["numero linea"], "optional");
  const account = exact(["numero cuenta", "n cuenta", "cuenta", "account"], "optional");
  if (line !== undefined) {
    if (account !== undefined) throw new Error("La cartola mezcla Número Línea y Número Cuenta.");
    const expectedHeader = ["fecha", "descripcion", "sucursal", "n doc", "cargos", "abonos", "saldo"];
    const actualHeader = rows[headerIndex].map(label);
    while (actualHeader.at(-1) === "") actualHeader.pop();
    if (JSON.stringify(actualHeader) !== JSON.stringify(expectedHeader))
      throw new Error("Formato Número Línea no reconocido; requiere revisión de cuenta.");
    // Combined signature of the observed export. The label alone does not establish product type.
    for (const key of ["nombre empresa", "fecha consulta", "fecha desde", "fecha hasta",
      "retenciones", "monto autorizado", "saldo disponible"]) exact([key]);
    // In USD exports the credit-line usage cell can be empty. Its label must still be unique.
    exact(["monto utilizado"], currency === "USD" ? "allowBlank" : "required");
    const from = bankIsoDate(exact(["fecha desde"]));
    const to = bankIsoDate(exact(["fecha hasta"]));
    if (!from || !to || from > to || !bankIsoDate(exact(["fecha consulta"])))
      throw new Error("Rango de consulta bancario inválido.");
    return { currency, account_hint: numberId(line, true), requires_existing_account: true };
  }
  if (account === undefined) throw new Error("Falta un número de cuenta explícito antes de los movimientos.");
  return { currency, account_hint: numberId(account, false), requires_existing_account: false };
}
