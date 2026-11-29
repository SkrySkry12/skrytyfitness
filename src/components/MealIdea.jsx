import React, { useMemo, useState } from "react";
import { ChefHat, Plus, Search, Sparkles } from "lucide-react";
import { useApp } from "../context.js";
import { useToast } from "./Toast.jsx";
import { Spinner } from "./Spinner.jsx";
import { api } from "../lib/api.js";
import { FRIDGE_ITEMS, FRIDGE_CATEGORIES } from "../lib/fridge-items.js";

const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");

export function MealIdea({ day, meal }) {
  const { createEntry, deleteEntry, reportError } = useApp();
  const toast = useToast();
  const [kcal, setKcal] = useState(500);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [meals, setMeals] = useState([]);

  const groups = useMemo(() => {
    const q = norm(query.trim());
    const items = q ? FRIDGE_ITEMS.filter(i => norm(i.name).includes(q)) : FRIDGE_ITEMS;
    const cats = FRIDGE_CATEGORIES || [...new Set(FRIDGE_ITEMS.map(i => i.category))];
    return cats.map(c => [c, items.filter(i => i.category === c)]).filter(([, l]) => l.length);
  }, [query]);

  const toggle = id => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const propose = async () => {
    if (selected.size < 2) { setMsg("Zaznacz co najmniej 2 produkty z lodówki."); return; }
    setBusy(true); setMsg(""); setMeals([]);
    try {
      const ingredients = FRIDGE_ITEMS.filter(i => selected.has(i.id)).map(i => i.name);
      const r = await api("/api/food/meal-idea", { method: "POST", body: JSON.stringify({ kcal, ingredients }) });
      setMeals(r.meals || []);
      if (!r.meals?.length) setMsg("AI nie zaproponowało posiłku — spróbuj z innymi produktami.");
    } catch (err) { setMsg(err.message); reportError(err, { silent: true }); }
    finally { setBusy(false); }
  };

  const save = async m => {
    const note = (m.ingredients || []).map(i => i.amount || `${i.name} (${i.grams} g)`).join(", ");
    const data = { name: m.name, grams: Math.round(m.grams || 0), kcal: Math.round(m.kcal || 0), protein: Math.round(m.protein || 0), carbs: Math.round(m.carbs || 0), fat: Math.round(m.fat || 0), meal, note };
    try {
      const created = await createEntry("food", data, day);
      toast(created?.pending ? `Zapisano offline: ${data.name}` : `Dodano: ${data.name} (${data.kcal} kcal)`, {
        type: created?.pending ? "offline" : "success",
        action: { label: "Cofnij", onClick: () => deleteEntry(created.id).catch(reportError) }
      });
    } catch (err) { reportError(err); }
  };

  return (
    <section className="card meal-idea">
      <div className="card-head"><div><p className="eyebrow">LODÓWKA + AI</p><h3>Stwórz posiłek</h3></div><ChefHat size={22} /></div>
      <label className="field">
        <span>Ile kcal chcesz zjeść? <b>{kcal} kcal</b></span>
        <div className="kcal-range">
          <input type="range" min="300" max="1000" step="50" value={kcal} onChange={e => setKcal(Number(e.target.value))} />
          <input type="number" min="300" max="1000" step="10" value={kcal} onChange={e => setKcal(Math.min(1000, Math.max(0, Number(e.target.value) || 0)))} onBlur={() => setKcal(k => Math.min(1000, Math.max(300, k)))} />
        </div>
      </label>
      <div className="search-field"><Search size={16} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Szukaj w lodówce…" /></div>
      <div className="fridge-bar">
        <span className="muted">Zaznaczono: <b>{selected.size}</b></span>
        {selected.size > 0 && <button type="button" className="link-btn" onClick={() => setSelected(new Set())}>Wyczyść</button>}
      </div>
      <div className="fridge-list">
        {groups.map(([cat, list]) => (
          <div key={cat} className="fridge-group">
            <p className="eyebrow">{cat}</p>
            <div className="fridge-grid">
              {list.map(i => (
                <label key={i.id} className={"fridge-item" + (selected.has(i.id) ? " on" : "")}>
                  <input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} />
                  <span>{i.name}<small>{Math.round(i.kcal_per_100g)} kcal/100{i.unit === "ml" ? "ml" : "g"}</small></span>
                </label>
              ))}
            </div>
          </div>
        ))}
        {!groups.length && <p className="muted">Brak produktów dla „{query}”.</p>}
      </div>
      <button type="button" className="primary" disabled={busy} onClick={propose}>{busy ? <Spinner /> : <Sparkles size={18} />} {busy ? "AI układa posiłek…" : "Zaproponuj posiłek"}</button>
      {msg && <p className="muted ai-note">{msg}</p>}
      {meals.map((m, idx) => (
        <div className="meal-result" key={idx}>
          <h4>{m.name}</h4>
          {m.description && <p className="muted">{m.description}</p>}
          <ul>
            {(m.ingredients || []).map((i, k) => <li key={k}><span>{i.amount || i.name}</span><small>{i.grams ? `${Math.round(i.grams)} g · ` : ""}{Math.round(i.kcal || 0)} kcal</small></li>)}
          </ul>
          <div className="meal-macros">
            <span><b>{Math.round(m.kcal || 0)}</b> kcal</span>
            <span>B <b>{Math.round(m.protein || 0)}</b> g</span>
            <span>W <b>{Math.round(m.carbs || 0)}</b> g</span>
            <span>T <b>{Math.round(m.fat || 0)}</b> g</span>
          </div>
          <button type="button" className="secondary" onClick={() => save(m)}><Plus size={16} /> Zapisz jako posiłek</button>
        </div>
      ))}
    </section>
  );
}
