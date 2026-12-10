import type { ForeignTradeDocumentType } from "../../types/foreignTrade";

export const documentTypes: Array<{ value: ForeignTradeDocumentType; label: string }> = [
  { value: "proforma", label: "Cotización / Proforma" },
  { value: "purchase_order", label: "Orden de compra" },
  { value: "commercial_invoice", label: "Commercial invoice" },
  { value: "packing_list", label: "Packing list" },
  { value: "freight_quote", label: "Factura / cotización de transporte" },
  { value: "bill_of_lading", label: "Bill of lading" },
  { value: "certificate_of_origin", label: "Certificado de origen" },
  { value: "customs_document", label: "Documento aduanero" },
  { value: "payment_receipt", label: "Comprobante de pago" },
  { value: "fund_request", label: "Solicitud / provisión de fondos" },
  { value: "agency_settlement", label: "Rendición final de agencia" },
  { value: "other", label: "Otro (solo respaldo)" },
];

export function isSpreadsheetFile(fileName: string) {
  return /\.(xlsx?|csv)$/i.test(fileName);
}

export function canAnalyzeSpreadsheetQuotation(document: { original_file_name: string; document_type: ForeignTradeDocumentType; parse_status: string }) {
  return document.document_type === "other" && isSpreadsheetFile(document.original_file_name)
    && ["uploaded", "failed", "review_required"].includes(document.parse_status);
}

export function inferDocumentType(fileName: string, fallback: ForeignTradeDocumentType): ForeignTradeDocumentType {
  const normalized = fileName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/rendicion|liquidacion.*agencia|cuenta.*gasto/.test(normalized)) return "agency_settlement";
  if (/solc|solicitud.*fond|provision.*fond/.test(normalized)) return "fund_request";
  if (/packing|lista.*empaque/.test(normalized)) return "packing_list";
  if (/(^|\W)(bill of lading|b\/l|bl)(\W|$)|conocimiento.*embarque/.test(normalized)) return "bill_of_lading";
  if (/purchase.*order|orden.*compra/.test(normalized)) return "purchase_order";
  if (/commercial.*invoice|factura.*comercial/.test(normalized)) return "commercial_invoice";
  if (/flete|freight|maritim|naviera|transport|forwarder/.test(normalized)) return "freight_quote";
  if (/proforma|pro-forma|cotizacion|quotation/.test(normalized)) return "proforma";
  if (fallback === "other" && isSpreadsheetFile(fileName) && /\bpedido\b/.test(normalized)) return "proforma";
  return fallback;
}
