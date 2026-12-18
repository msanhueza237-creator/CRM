import { isPostableFactoDocument, isRejectedFactoDocument } from "./facto-document-policy.ts";

type Row = Record<string, unknown>;
type Read = (path: string) => Promise<Row[]>;

// Existing RCV adjustments are manual entries in a later month than the DTE.
// Their reference identifies the issuer and folio, not a new supplier debt.
const scotia = "970180001";
const rut = (value: unknown) => String(value ?? "").replace(/[.\s-]/g, "").toUpperCase();
const reference = /^IVA\d{2}-SCOTIA-(\d+)$/i;

function bankInvoice(doc: Row) {
  return doc.source_type === "FACTO" && doc.document_type === "purchase_invoice" &&
    rut(doc.counterpart_tax_id) === scotia;
}

async function claims(read: Read, entity: string, folio: string) {
  // Never limit this search to the date range of the import.
  const rows = await read("accounting_journal_entries?select=id,reference,status,source_type" +
    "&entity_id=eq." + entity + "&source_type=eq.MANUAL&status=neq.voided&reference=ilike.IVA*-SCOTIA-" + folio);
  return rows.filter(row => reference.exec(String(row.reference))?.[1] === folio);
}

export async function bankPurchaseConflict(read: Read, doc: Row) {
  if (!bankInvoice(doc)) return;
  const folio = String(doc.folio ?? "").trim();
  if (!/^\d+$/.test(folio)) return "Verifica el folio de la factura de Scotiabank.";
  if ((await claims(read, String(doc.entity_id), folio)).length) {
    return "La factura de Scotiabank " + folio + " tiene un ajuste de IVA en el libro. Revisa el asiento antes de volver a contabilizar la compra.";
  }
}

export async function bankVatConflict(read: Read, entryId: string) {
  const [entry] = await read("accounting_journal_entries?select=id,entity_id,reference,status,source_type,currency&id=eq." + entryId);
  if (!entry) return "No se encontró el asiento.";
  if (entry.source_type !== "MANUAL" || entry.status === "posted" || entry.status === "reversed") return;
  const folio = reference.exec(String(entry.reference))?.[1];
  if (!folio) return;
  const entity = String(entry.entity_id);
  const scope = "&entity_id=eq." + entity;
  const docs = (await read("accounting_source_documents?select=id,source_type,document_type,counterpart_tax_id,folio,status,data_quality,currency,net_amount,tax_amount,total_amount,raw_payload" +
    scope + "&source_type=eq.FACTO&document_type=eq.purchase_invoice&folio=eq." + folio)).filter(bankInvoice);
  const doc = docs[0];
  if (docs.length !== 1 || doc.status !== "validated" || !isPostableFactoDocument(doc) || isRejectedFactoDocument(doc) ||
      doc.currency !== "CLP" || entry.currency !== "CLP" || !(Number(doc.tax_amount) > 0) ||
      Number(doc.net_amount) + Number(doc.tax_amount) !== Number(doc.total_amount)) {
    return "Se requiere una única factura válida de Scotiabank en CLP, pendiente de contabilizar.";
  }
  const reservations = await claims(read, entity, folio);
  if (reservations.length !== 1 || reservations[0].id !== entryId) {
    return "Verifica si existe otro ajuste de IVA para la misma factura.";
  }
  const linked = await read("accounting_journal_entries?select=id" + scope +
    "&or=(source_document_id.eq." + doc.id + ",idempotency_key.eq.facto-document:" + doc.id + ")&limit=1");
  if (linked.length) return "La factura ya tiene un asiento vinculado. Revisa su estado antes de aplicar el IVA.";
  const lines = await read("accounting_journal_lines?select=debit_clp,credit_clp,accounting_accounts(code,entity_id)&entry_id=eq." + entryId);
  const amount = Number(doc.tax_amount);
  const code = (line: Row) => {
    const account = line.accounting_accounts as Row | null;
    return account?.entity_id === entity ? account.code : null;
  };
  if (lines.length !== 2 || !lines.some(l => code(l) === "1.1.30" && Number(l.debit_clp) === amount && Number(l.credit_clp) === 0) ||
      !lines.some(l => (code(l) === "6.1.02" || code(l) === "1.1.99") && Number(l.credit_clp) === amount && Number(l.debit_clp) === 0)) {
    return "Revisa el importe del IVA y su contrapartida. El ajuste no debe generar un nuevo pago.";
  }
}
