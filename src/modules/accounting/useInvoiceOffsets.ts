import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import type { ActionViewProps } from "./AccountingCenterPage";

type Offset = { payable_id: string; receivable_id: string; amount_clp: number; effective_on: string };
const money = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });

export function useInvoiceOffsets({ entity, receivables, payables }: ActionViewProps["data"]) {
  const [rows, setRows] = useState<Offset[]>([]);
  useEffect(() => {
    let current = true;
    setRows([]);
    if (supabase) void supabase.from("accounting_invoice_offsets")
      .select("payable_id,receivable_id,amount_clp,effective_on")
      .eq("entity_id", entity.id).eq("reversed", false)
      .then(({ data }) => { if (current && data) setRows(data); });
    return () => { current = false; };
  }, [entity.id, receivables, payables]);
  return new Map(rows.flatMap(row => {
    const text = "Compensado en CRM: " + money.format(row.amount_clp) + " · " + row.effective_on;
    return [[row.payable_id, text], [row.receivable_id, text]] as const;
  }));
}
