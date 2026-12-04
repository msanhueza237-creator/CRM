import { useCallback, useEffect, useRef, useState } from "react";
import { supabase, isSupabaseConfigured } from "../../lib/supabase";
import { getAccountingOverview } from "../../lib/accountingApi";
import type { ForeignTradeDashboardSummary } from "../../types/foreignTrade";
import type { AppRole } from "../auth/AuthContext";
import { type FinanceSnapshot, usableFinanceSnapshot, FINANCE_STALE_LIMIT_MS } from "./financeSnapshot";
import { FinancialReadError } from "../../lib/financialRead";

export type Overview = {
  finance: Awaited<ReturnType<typeof getAccountingOverview>> | null;
  financeReadAt: string | null;
  financeStale: boolean;
  trade: ForeignTradeDashboardSummary | null;
  counts: Record<string, number | null>;
  connections: Array<{ provider: string; status: string; last_success_at: string | null }>;
  publications: Array<{ id: string; scheduled_at: string }>;
  publicationsFrom?: string;
  warnings: string[];
  readAt: string | null;
};
const empty = (): Overview => ({ finance: null, financeReadAt: null, financeStale: false, trade: null, counts: {}, connections: [], publications: [], warnings: [], readAt: null });
export const stages = ["prospecto", "contactado", "interesado", "cotizado", "cliente"];

export function useDashboardOverview(role: AppRole | undefined, userId: string | undefined) {
  const [data, setData] = useState<Overview>(empty);
  const [dataOwner, setDataOwner] = useState("");
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const running = useRef(false);
  const lastRead = useRef(0);
  const financeSnapshot = useRef<FinanceSnapshot<NonNullable<Overview["finance"]>> | null>(null);
  const financeRequest = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (running.current || !role || !userId) return;
    if (!isSupabaseConfigured || !supabase) {
      setData({ ...empty(), warnings: ["Sin conexión: no se muestran cifras de demostración."] });
      setDataOwner(`${userId}:${role}`);
      setLoading(false); return;
    }
    const db = supabase, current = ++generation.current;
    const owner = `${userId}:${role}`;
    running.current = true; setLoading(true);
    const next = empty();
    async function count(key: string, query: PromiseLike<{ count: number | null; error: unknown }>, label: string) {
      try { const result = await query; if (result.error || result.count === null) throw new Error(); next.counts[key] = result.count; }
      catch { next.counts[key] = null; next.warnings.push(`No disponible: ${label}.`); }
    }
    const from = new Date(Date.now() - 7 * 86400000).toISOString();
    next.publicationsFrom = from;
    const jobs: Promise<unknown>[] = [
      count("companies", db.from("companies").select("id", { count: "exact", head: true }), "empresas"),
      ...stages.map(stage => count(stage, db.from("companies").select("id", { count: "exact", head: true }).eq("status", stage), `etapa ${stage}`)),
      count("scheduled", db.from("content_publications").select("id", { count: "exact", head: true }).eq("status", "scheduled"), "publicaciones programadas"),
      count("approval", db.from("content_publications").select("id", { count: "exact", head: true }).eq("status", "pending_approval"), "contenido por aprobar"),
      count("published", db.from("content_publications").select("id", { count: "exact", head: true }).eq("status", "published").gte("published_at", from), "contenido publicado"),
      count("contentErrors", db.from("content_publications").select("id", { count: "exact", head: true }).eq("status", "failed"), "errores de publicación"),
      (async () => { try { const r = await db.from("content_publications").select("id,scheduled_at").eq("status", "scheduled").not("scheduled_at", "is", null).order("scheduled_at").limit(3); if (r.error) throw r.error; next.publications = r.data || []; } catch { next.warnings.push("Agenda editorial no disponible."); } })(),
    ];
    if (role === "administrador" || role === "finanzas") jobs.push((async () => {
      const controller = new AbortController();
      financeRequest.current = controller;
      try {
        const value = await getAccountingOverview(controller.signal);
        if (current !== generation.current) return;
        const readAt = new Date().toISOString();
        financeSnapshot.current = { value, readAt, owner };
        next.finance = value;
        next.financeReadAt = readAt;
      } catch (error) {
        if (current !== generation.current) return;
        const previous = usableFinanceSnapshot(financeSnapshot.current, owner, error);
        if (previous) {
          next.finance = previous.value;
          next.financeReadAt = previous.readAt;
          next.financeStale = true;
          next.warnings.push("Finanzas no pudo actualizarse. Se conserva temporalmente la última lectura correcta; los saldos no son una lectura nueva.");
        } else {
          financeSnapshot.current = null;
          next.warnings.push(error instanceof FinancialReadError && error.status === 401
            ? "Tu sesión requiere validación. Vuelve a iniciar sesión para consultar Finanzas."
            : error instanceof FinancialReadError && error.status === 403
            ? "Tu usuario no tiene acceso a Finanzas."
            : "Finanzas no disponible; no se sustituyen sus saldos por cero.");
        }
      }
    })());
    if (role === "administrador") jobs.push(
      count("inventory", db.from("inventory_risk_alerts").select("id", { count: "exact", head: true }).eq("status", "open"), "alertas de inventario"),
      count("proposals", db.from("action_proposals").select("id", { count: "exact", head: true }).eq("status", "pending"), "propuestas de agentes"),
      (async () => { try { const r = await db.rpc("foreign_trade_dashboard_summary"); if (r.error || !r.data || typeof r.data !== "object" || Array.isArray(r.data)) throw new Error(); next.trade = r.data as ForeignTradeDashboardSummary; } catch { next.warnings.push("Comercio exterior no disponible."); } })(),
      (async () => { try { const r = await db.from("integration_connections").select("provider,status,last_success_at").in("provider", ["facto", "tiendanube", "gmail", "meta_social", "meta_whatsapp"]); if (r.error) throw r.error; next.connections = r.data || []; } catch { next.warnings.push("Estado de conexiones no disponible."); } })(),
    );
    await Promise.all(jobs);
    if (current === generation.current) { next.readAt = new Date().toISOString(); lastRead.current = Date.now(); setData(next); setDataOwner(owner); setLoading(false); running.current = false; }
  }, [role, userId]);
  useEffect(() => {
    running.current = false; financeSnapshot.current = null; setData(empty()); void refresh();
    const onVisible = () => { if (!document.hidden && Date.now() - lastRead.current > 30000) void refresh(); };
    const timer = window.setInterval(onVisible, 60000);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => { generation.current += 1; financeRequest.current?.abort(); financeSnapshot.current = null; running.current = false; clearInterval(timer); window.removeEventListener("focus", onVisible); document.removeEventListener("visibilitychange", onVisible); };
  }, [refresh]);
  useEffect(() => {
    if (!data.financeReadAt) return;
    const expire = () => setData(current => current.financeReadAt === data.financeReadAt
      ? { ...current, finance: null, financeReadAt: null, financeStale: false,
        warnings: [...current.warnings.filter(warning => !warning.startsWith("Finanzas")), "Finanzas requiere una lectura nueva; la lectura anterior venció."] }
      : current);
    const timer = window.setTimeout(expire, Math.max(0, FINANCE_STALE_LIMIT_MS - (Date.now() - Date.parse(data.financeReadAt))));
    return () => clearTimeout(timer);
  }, [data.financeReadAt]);
  return { data: dataOwner === `${userId}:${role}` ? data : empty(), loading, refresh };
}
