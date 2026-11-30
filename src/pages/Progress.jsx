import React, { useState } from "react";
import { Check, Minus, Pencil, Scale, Trash2, TrendingDown, TrendingUp, X } from "lucide-react";
import { useApp } from "../context.js";
import { useToast } from "../components/Toast.jsx";
import { Spinner } from "../components/Spinner.jsx";
import { WeightChart } from "../components/WeightChart.jsx";
import { dayKey, formatLong } from "../lib/dates.js";
import { fmtKg, num } from "../lib/format.js";

/** Arrow that follows the direction of the change (up = increase, down = decrease), without judging it. */
export function TrendIcon({ change, size = 16 }) {
  if (change == null) return null;
  if (change > 0) return <TrendingUp size={size} aria-label="wzrost" className="trend up" />;
  if (change < 0) return <TrendingDown size={size} aria-label="spadek" className="trend down" />;
  return <Minus size={size} aria-label="bez zmian" className="trend" />;
}

export function Progress() {
  const { user, entries, settings, today, createEntry, updateEntry, deleteEntry, reportError } = useApp();
  const toast = useToast();
  const weights = entries.filter(e => e.kind === "weight");
  const latest = weights[0] ? num(weights[0].data?.kg) : null;
  const [kg, setKg] = useState(() => latest ? String(latest) : (user.username === "kieltyczka" ? "" : String(settings.startWeight || "")));
  const [waist, setWaist] = useState("");
  const [date, setDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [edit, setEdit] = useState(null); // { id, kg, waist, date }
  const [showAll, setShowAll] = useState(false);

  const add = async () => {
    if (!(num(kg) > 0)) return;
    setSaving(true);
    try {
      const created = await createEntry("weight", { kg: num(kg), waist: num(waist) || null }, date);
      toast(`Zapisano pomiar: ${fmtKg(kg)} kg`, { type: created?.pending ? "offline" : "success", action: { label: "Cofnij", onClick: () => deleteEntry(created.id).catch(reportError) } });
      setWaist("");
    } catch (err) { reportError(err); }
    finally { setSaving(false); }
  };

  const saveEdit = async () => {
    if (!(num(edit.kg) > 0)) { toast("Podaj prawidłową wagę.", { type: "error" }); return; }
    try {
      await updateEntry(edit.id, { date: edit.date, data: { kg: num(edit.kg), waist: num(edit.waist) || null } });
      setEdit(null);
      toast("Pomiar zaktualizowany");
    } catch (err) { reportError(err); }
  };

  const remove = async entry => {
    try {
      await deleteEntry(entry.id);
      toast(`Usunięto pomiar ${fmtKg(entry.data?.kg)} kg`, { type: "info", action: { label: "Cofnij", onClick: () => createEntry("weight", entry.data, dayKey(entry)).catch(reportError) } });
    } catch (err) { reportError(err); }
  };

  const start = settings.startWeight || (weights.length ? num(weights[weights.length - 1].data?.kg) : null);
  // Change = latest − start: an increase is shown with an UP arrow, a decrease with a DOWN arrow.
  const change = start && latest ? Math.round((latest - start) * 10) / 10 : null;
  const list = showAll ? weights : weights.slice(0, 10);

  return (
    <div className="page">
      <div className="page-intro"><p className="eyebrow">TWOJA TRANSFORMACJA</p><h1>Liczy się postęp.</h1></div>

      <section className="stats-grid">
        <article className="stat-card"><div className="stat-top"><span>Aktualnie</span><Scale size={16} /></div><b>{latest ? fmtKg(latest) : "—"} <small>kg</small></b></article>
        <article className="stat-card"><div className="stat-top"><span>Cel</span></div><b>{settings.targetWeight ? fmtKg(settings.targetWeight) : "—"} <small>kg</small></b></article>
        <article className="stat-card"><div className="stat-top"><span>Zmiana od startu</span><TrendIcon change={change} /></div><b className={change < 0 ? "good" : ""}>{change != null ? (change < 0 ? "−" : change > 0 ? "+" : "") + fmtKg(Math.abs(change)) : "—"} <small>kg</small></b></article>
        <article className="stat-card"><div className="stat-top"><span>Do celu</span></div><b>{latest && settings.targetWeight ? fmtKg(Math.max(0, latest - settings.targetWeight)) : "—"} <small>kg</small></b></article>
      </section>

      <section className="card">
        <h3>Dodaj pomiar</h3>
        <div className="form-grid three">
          <label className="field"><span>Waga <small>(kg)</small></span><input type="text" inputMode="decimal" pattern="[0-9]*[.,]?[0-9]*" value={kg} onChange={e => setKg(e.target.value)} /></label>
          <label className="field"><span>Brzuch <small>(cm)</small></span><input type="text" inputMode="decimal" pattern="[0-9]*[.,]?[0-9]*" value={waist} onChange={e => setWaist(e.target.value)} placeholder="opcjonalnie" /></label>
          <label className="field"><span>Data</span><input type="date" value={date} max={today} onChange={e => setDate(e.target.value || today)} /></label>
        </div>
        <button type="button" className="primary full" disabled={saving || !(num(kg) > 0)} onClick={add}>{saving ? <Spinner /> : <Check size={18} />} Zapisz pomiar</button>
      </section>

      <section className="card">
        <h3>Wykres wagi</h3>
        <WeightChart entries={weights} target={settings.targetWeight} today={today} />
      </section>

      <section className="card">
        <h3>Historia pomiarów</h3>
        {!weights.length && <p className="muted">Brak pomiarów.</p>}
        {list.map(e => edit?.id === e.id ? (
          <div className="weight-row editing" key={e.id}>
            <input type="date" aria-label="Data pomiaru" value={edit.date} onChange={ev => setEdit(v => ({ ...v, date: ev.target.value }))} />
            <input type="text" inputMode="decimal" pattern="[0-9]*[.,]?[0-9]*" aria-label="Waga" value={edit.kg} onChange={ev => setEdit(v => ({ ...v, kg: ev.target.value }))} />
            <input type="text" inputMode="decimal" pattern="[0-9]*[.,]?[0-9]*" aria-label="Obwód brzucha" placeholder="cm" value={edit.waist} onChange={ev => setEdit(v => ({ ...v, waist: ev.target.value }))} />
            <button type="button" className="icon-btn success" aria-label="Zapisz" onClick={saveEdit}><Check size={18} /></button>
            <button type="button" className="icon-btn" aria-label="Anuluj" onClick={() => setEdit(null)}><X size={18} /></button>
          </div>
        ) : (
          <div className={"weight-row" + (e.pending ? " pending" : "")} key={e.id}>
            <span className="capitalize">{formatLong(dayKey(e))}</span>
            <div className="grow right"><b>{fmtKg(e.data?.kg)} kg</b>{e.data?.waist ? <small className="muted"> · brzuch {e.data.waist} cm</small> : null}</div>
            {e.id > 0 && <button type="button" className="icon-btn" aria-label="Edytuj pomiar" onClick={() => setEdit({ id: e.id, kg: String(e.data?.kg ?? ""), waist: String(e.data?.waist ?? ""), date: dayKey(e) })}><Pencil size={16} /></button>}
            <button type="button" className="icon-btn danger" aria-label="Usuń pomiar" onClick={() => remove(e)}><Trash2 size={16} /></button>
          </div>
        ))}
        {weights.length > 10 && <button type="button" className="link-btn" onClick={() => setShowAll(v => !v)}>{showAll ? "Pokaż mniej" : `Pokaż wszystkie (${weights.length})`}</button>}
      </section>
    </div>
  );
}
