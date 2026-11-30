import React, { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { BottomSheet } from "./BottomSheet.jsx";
import { PlanBuilder } from "./PlanBuilder.jsx";
import { Spinner } from "./Spinner.jsx";
import { useToast } from "./Toast.jsx";
import { useApp } from "../context.js";
import { api } from "../lib/api.js";
import { PLANS, builtinPlanPayload } from "../lib/exercises.js";

const strip = p => ({ name: p.name, short: p.short, items: p.items });

/** Admin: manage workout plans of one user (list, rename, edit exercises, delete, add). */
export function AdminUserPlans({ target, onClose }) {
  const { reportError } = useApp();
  const toast = useToast();
  const [plans, setPlans] = useState(null);
  const [myPlans, setMyPlans] = useState([]);
  const [source, setSource] = useState("A");
  const [editing, setEditing] = useState(null); // plan object | "new" | null
  const [busy, setBusy] = useState(false);
  const base = target ? `/api/admin/users/${target.id}/plans` : "";

  const load = useCallback(() => {
    if (!target) return;
    setPlans(null); setEditing(null);
    api(base).then(setPlans).catch(err => { reportError(err); setPlans([]); });
  }, [target, base, reportError]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (target) api("/api/plans").then(setMyPlans).catch(() => {}); }, [target]);

  const add = async data => {
    setBusy(true);
    try {
      const created = await api(base, { method: "POST", body: JSON.stringify(strip(data)) });
      setPlans(list => [...(list || []), created]);
      setEditing(null);
      toast(`Dodano plan „${created.name}” dla ${target.username}`);
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setBusy(false); }
  };

  const copyFrom = () => {
    const payload = source.startsWith("M") ? myPlans.find(p => "M" + p.id === source) : builtinPlanPayload(source);
    if (payload) add(payload);
  };

  const update = async (plan, data) => {
    try {
      const saved = await api(`${base}/${plan.id}`, { method: "PUT", body: JSON.stringify(strip(data)) });
      setPlans(list => list.map(p => (p.id === plan.id ? saved : p)));
      setEditing(null);
      toast("Plan zapisany");
    } catch (err) { toast(err.message, { type: "error" }); }
  };

  const remove = async plan => {
    if (!window.confirm(`Usunąć plan „${plan.name}” użytkownika ${target.username}?`)) return;
    try {
      await api(`${base}/${plan.id}`, { method: "DELETE" });
      setPlans(list => list.filter(p => p.id !== plan.id));
      toast("Usunięto plan", { type: "info" });
    } catch (err) { toast(err.message, { type: "error" }); }
  };

  return (
    <BottomSheet open={Boolean(target)} onClose={onClose} title={target ? `Plany: ${target.username}` : "Plany"}>
      {editing ? (
        <PlanBuilder
          key={editing === "new" ? "new" : editing.id}
          initial={editing === "new" ? null : editing}
          saveLabel={editing === "new" ? "Dodaj plan" : "Zapisz zmiany"}
          onCancel={() => setEditing(null)}
          onSave={data => (editing === "new" ? add(data) : update(editing, data))}
        />
      ) : !plans ? <Spinner /> : (
        <div className="admin-plans">
          {!plans.length && <p className="muted">Ten użytkownik nie ma jeszcze własnych planów.</p>}
          {plans.map(p => (
            <article className="share-item" key={p.id}>
              <div className="grow">
                <b>{p.short} · {p.name}</b>
                <small className="muted">{p.items.length} ćwiczeń: {p.items.map(i => i.name).join(", ")}</small>
              </div>
              <button type="button" className="icon-btn" aria-label={`Edytuj plan ${p.name}`} title="Edytuj (nazwa, skrót, ćwiczenia)" onClick={() => setEditing(p)}><Pencil size={16} /></button>
              <button type="button" className="icon-btn danger" aria-label={`Usuń plan ${p.name}`} onClick={() => remove(p)}><Trash2 size={16} /></button>
            </article>
          ))}
          <h4>Dodaj plan użytkownikowi</h4>
          <div className="row gap">
            <select className="grow" aria-label="Plan do skopiowania" value={source} onChange={e => setSource(e.target.value)}>
              <optgroup label="Plany wbudowane">
                {Object.entries(PLANS).map(([k, p]) => <option key={k} value={k}>{p.short} · {p.name}</option>)}
              </optgroup>
              {myPlans.length > 0 && (
                <optgroup label="Moje plany">
                  {myPlans.map(p => <option key={p.id} value={"M" + p.id}>{p.short} · {p.name}</option>)}
                </optgroup>
              )}
            </select>
            <button type="button" className="secondary small" disabled={busy} onClick={copyFrom}>{busy ? <Spinner /> : "Kopiuj"}</button>
          </div>
          <button type="button" className="secondary" onClick={() => setEditing("new")}><Plus size={16} /> Nowy plan</button>
        </div>
      )}
    </BottomSheet>
  );
}
