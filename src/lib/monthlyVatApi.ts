import { supabase } from "./supabase";
import type { TaxMonth } from "./monthlyVat";

export async function readVat(entity: string, from: string, to: string): Promise<TaxMonth[]> {
  if (!supabase) throw Error("No hay conexión con Finanzas.");
  const {data,error}=await supabase.rpc("accounting_vat_review",{p_entity:entity,p_from:from,p_to:to});
  if (error || !Array.isArray(data)) throw Error("No se pudo consultar la conciliación tributaria. Verifica permisos y conexión.");
  return data;
}

export async function updateVat(entity: string, action:"import"|"evidence"|"draft", items:unknown[]) {
  if (!supabase) throw Error("No hay conexión con Finanzas.");
  const {data,error}=await supabase.rpc("accounting_vat_update",{p_entity:entity,p_action:action,p_items:items});
  if (error) {
    if(error.code==="23505") throw Error("Ya se registró este folio, cierre o cargo bancario. Actualiza la vista.");
    if(error.code==="P0001") throw Error(error.message);
    throw Error("No se pudo confirmar el resultado de la operación. Vuelve a consultar antes de repetir.");
  }
  return Number(data);
}
