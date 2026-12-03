import React, { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw, Share2, Trash2 } from "lucide-react";
import { useApp } from "../context.js";
import { useToast } from "../components/Toast.jsx";
import { Spinner } from "../components/Spinner.jsx";
import { copyText } from "../components/ShareSheet.jsx";
import { api } from "../lib/api.js";

/** "Moje kody": share codes created by the logged-in user. */
export function ShareCodes() {
  const { reportError } = useApp();
  const toast = useToast();
  const [codes, setCodes] = useState(null);

  const load = useCallback(() => api("/api/share").then(setCodes).catch(err => { reportError(err); setCodes([]); }), [reportError]);
  useEffect(() => { load(); }, [load]);

  const remove = async c => {
    if (!window.confirm(`Usunąć kod ${c.code}? Nikt już go nie użyje.`)) return;
    try {
      await api(`/api/share/${c.id}`, { method: "DELETE" });
      setCodes(list => list.filter(x => x.id !== c.id));
      toast("Usunięto kod", { type: "info" });
    } catch (err) { reportError(err); }
  };

  return (
    <div className="page">
      <div className="page-intro">
        <p className="eyebrow">UDOSTĘPNIANIE</p>
        <h1>Moje kody</h1>
        <p className="muted">Kody treningów, planów i posiłków, które udostępniasz znajomym.</p>
      </div>
      <section className="card">
        <div className="card-head">
          <h3><Share2 size={18} /> {codes ? `${codes.length} kodów` : "Ładowanie..."}</h3>
          <button type="button" className="icon-btn" aria-label="Odśwież" onClick={load}><RefreshCw size={16} /></button>
        </div>
        {!codes ? <Spinner /> : !codes.length ? (
          <p className="muted">Nie masz jeszcze kodów. Udostępnij trening lub plan w zakładce Trening.</p>
        ) : (
          <div className="share-list">
            {codes.map(c => {
              const limit = c.uses_left === null ? "∞" : c.uses_left + c.uses_total;
              return (
                <article className={"share-item" + (c.uses_left === 0 ? " used-up" : "")} key={c.id}>
                  <div className="grow">
                    <span className="pill">{c.type === "plan" ? "Plan" : c.type === "meal" ? "Posiłek" : "Trening"}</span>
                    <b className="share-item-code">{c.code}</b>
                    <small className="muted">{c.label || "—"} · użycia {c.uses_total} / {limit} · {new Date(c.created_at).toLocaleDateString("pl-PL")}{c.uses_left === 0 ? " · wyczerpany" : ""}</small>
                  </div>
                  <button type="button" className="icon-btn" aria-label={`Kopiuj kod ${c.code}`} onClick={() => copyText(c.code, toast)}><Copy size={16} /></button>
                  <button type="button" className="icon-btn danger" aria-label={`Usuń kod ${c.code}`} onClick={() => remove(c)}><Trash2 size={16} /></button>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
