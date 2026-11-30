import React, { useMemo, useState } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { EXERCISES, MUSCLES } from "../lib/exercises.js";
import { Spinner } from "./Spinner.jsx";

const defaultScheme = ex => (ex.timed ? "3 × 30 s" : "3 × 10");
const shortFrom = name => (name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 3) || "MÓJ").toUpperCase();
const cleanShort = v => v.replace(/[^\p{L}\p{N}]/gu, "").toUpperCase().slice(0, 3);

/** Custom workout plan builder: name + exercises from the library (grouped by muscle) + own exercises. */
export function PlanBuilder({ onSave, onCancel, initial = null, saveLabel = "Zapisz plan" }) {
  const [name, setName] = useState(initial?.name || "");
  const [short, setShort] = useState(initial?.short || ""); // ręczna literka; "" = auto z nazwy
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(() => Object.fromEntries((initial?.items || []).filter(i => i.exId && EXERCISES[i.exId]).map(i => [i.exId, i.scheme]))); // exId -> scheme
  const [own, setOwn] = useState(() => (initial?.items || []).filter(i => !(i.exId && EXERCISES[i.exId])).map(i => ({ name: i.name, scheme: i.scheme }))); // [{ name, scheme }]
  const [ownName, setOwnName] = useState("");
  const [ownScheme, setOwnScheme] = useState("3 × 10");
  const [saving, setSaving] = useState(false);

  const groups = useMemo(() => {
    const q = query.trim().toLocaleLowerCase("pl-PL");
    const list = Object.values(EXERCISES).filter(ex => !ex.cardio)
      .filter(ex => !q || `${ex.name} ${ex.original} ${ex.muscle}`.toLocaleLowerCase("pl-PL").includes(q));
    const order = [...MUSCLES, ...new Set(list.map(ex => ex.muscle))];
    const byMuscle = {};
    for (const ex of list) (byMuscle[ex.muscle] ??= []).push(ex);
    return [...new Set(order)].filter(m => byMuscle[m]).map(m => [m, byMuscle[m]]);
  }, [query]);

  const toggle = ex => setPicked(cur => {
    const next = { ...cur };
    if (next[ex.id]) delete next[ex.id]; else next[ex.id] = defaultScheme(ex);
    return next;
  });
  const addOwn = () => {
    const n = ownName.trim();
    if (!n) return;
    setOwn(cur => [...cur, { name: n.slice(0, 120), scheme: ownScheme.trim() || "3 × 10" }]);
    setOwnName("");
  };
  const count = Object.keys(picked).length + own.length;

  const save = async () => {
    const n = name.trim();
    const items = [
      ...Object.entries(picked).map(([exId, scheme]) => ({ exId, name: EXERCISES[exId].name, muscle: EXERCISES[exId].muscle, scheme: scheme.trim() || "3 × 10" })),
      ...own.map(o => ({ name: o.name, muscle: "Inne", scheme: o.scheme }))
    ];
    const resolvedShort = (short.trim() ? cleanShort(short) : shortFrom(n)) || "MÓJ";
    setSaving(true);
    try { await onSave({ name: n, short: resolvedShort, items }); }
    finally { setSaving(false); }
  };

  return (
    <div className="plan-builder">
      <label className="field"><span>Nazwa planu <small>(max 20 znaków)</small></span>
        <input value={name} maxLength={20} onChange={e => setName(e.target.value)} placeholder="np. Góra ciała" />
      </label>
      <label className="field">
        <span>Skrót na przycisku <small>(1–3 znaki, opcjonalne)</small></span>
        <input value={short} maxLength={3} onChange={e => setShort(e.target.value)} placeholder={name.trim() ? shortFrom(name.trim()) : "np. GC"} style={{ width: "5rem" }} />
      </label>
      {name.trim() && <small className="muted">Na przycisku pojawi się: <b>{short.trim() ? cleanShort(short) || shortFrom(name.trim()) : shortFrom(name.trim())}</b></small>}

      <label className="field search-field"><span><Search size={14} /> Szukaj ćwiczenia</span>
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="np. przysiad, biceps, plecy…" />
      </label>

      <div className="plan-builder-list">
        {groups.map(([muscle, list]) => (
          <div key={muscle} className="plan-group">
            <p className="eyebrow">{muscle}</p>
            {list.map(ex => {
              const on = Boolean(picked[ex.id]);
              return (
                <div key={ex.id} className={"plan-ex" + (on ? " on" : "")}>
                  <label className="plan-ex-check">
                    <input type="checkbox" checked={on} onChange={() => toggle(ex)} />
                    <span>{ex.name}<small className="muted"> ({ex.original})</small></span>
                  </label>
                  {on && <input className="plan-scheme" aria-label={`Serie × powtórzenia: ${ex.name}`} value={picked[ex.id]} maxLength={30}
                    onChange={e => setPicked(cur => ({ ...cur, [ex.id]: e.target.value }))} />}
                </div>
              );
            })}
          </div>
        ))}
        {!groups.length && <p className="muted">Brak ćwiczeń dla „{query}”. Dodaj je niżej jako własne.</p>}
      </div>

      <div className="plan-group">
        <p className="eyebrow">Własne ćwiczenie</p>
        {own.map((o, i) => (
          <div key={i} className="plan-ex on">
            <span className="grow">{o.name} <small className="muted">· {o.scheme}</small></span>
            <button type="button" className="icon-btn" aria-label={`Usuń ${o.name}`} onClick={() => setOwn(cur => cur.filter((_, j) => j !== i))}><X size={16} /></button>
          </div>
        ))}
        <div className="row gap">
          <input className="grow" value={ownName} onChange={e => setOwnName(e.target.value)} placeholder="Nazwa ćwiczenia" maxLength={120}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addOwn(); } }} />
          <input className="plan-scheme" value={ownScheme} onChange={e => setOwnScheme(e.target.value)} aria-label="Serie × powtórzenia" maxLength={30} />
          <button type="button" className="icon-btn" aria-label="Dodaj własne ćwiczenie" disabled={!ownName.trim()} onClick={addOwn}><Plus size={18} /></button>
        </div>
        <small className="muted">Format: „3 × 10” (serie × powtórzenia) albo „3 × 30 s” (na czas).</small>
      </div>

      <div className="plan-builder-actions">
        <button type="button" className="ghost" onClick={onCancel}>Anuluj</button>
        <button type="button" className="primary" disabled={saving || !name.trim() || !count} onClick={save}>
          {saving ? <Spinner /> : <Check size={18} />} {saveLabel} ({count})
        </button>
      </div>
    </div>
  );
}
