import React, { useEffect, useState } from "react";
import { Bell, BellOff, CheckCircle2, Circle, Clock3, Pencil, Pill, Plus, Trash2, X } from "lucide-react";
import { useApp } from "../context.js";
import { useToast } from "../components/Toast.jsx";
import { Spinner } from "../components/Spinner.jsx";
import { BottomSheet } from "../components/BottomSheet.jsx";
import { api } from "../lib/api.js";
import { currentSubscription, enablePush, pushSupported } from "../lib/push.js";

const UNITS = ["g", "mg", "ml", "kaps", "IU"];
const PRESETS = [
  { name: "Kreatyna monohydrat", dose: "5", unit: "g" },
  { name: "Białko (WPC)", dose: "30", unit: "g" },
  { name: "BCAA", dose: "10", unit: "g" },
  { name: "Beta-alanina", dose: "3.2", unit: "g" },
  { name: "Kofeina", dose: "200", unit: "mg" },
  { name: "Wit. D3", dose: "2000", unit: "IU" },
  { name: "Wit. C", dose: "1", unit: "g" },
  { name: "Magnez", dose: "400", unit: "mg" },
  { name: "Cynk", dose: "15", unit: "mg" },
  { name: "Omega-3", dose: "3", unit: "g" },
  { name: "Testosteron", dose: "", unit: "mg", risky: true },
  { name: "Trenbolon", dose: "", unit: "mg", risky: true },
  { name: "Metanabol", dose: "", unit: "mg", risky: true }
];
const emptyForm = { name: "", dose: "", unit: "g", reminder_times: [], notes: "", active: true };

export function Supplements() {
  const { reportError } = useApp();
  const toast = useToast();
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [newTime, setNewTime] = useState("08:00");
  const [saving, setSaving] = useState(false);
  const [pushOn, setPushOn] = useState(true);

  useEffect(() => {
    api("/api/supplements").then(r => setList(r.supplements || [])).catch(err => reportError(err)).finally(() => setLoading(false));
    if (pushSupported()) currentSubscription().then(s => setPushOn(!!s)).catch(() => setPushOn(false));
    else setPushOn(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const set = patch => setForm(f => ({ ...f, ...patch }));
  const openNew = (preset = null) => {
    setEditId(null);
    setForm({ ...emptyForm, ...(preset ? { name: preset.name, dose: preset.dose, unit: preset.unit, notes: preset.risky ? "Na własną odpowiedzialność." : "" } : {}) });
    setOpen(true);
  };
  const openEdit = s => {
    setEditId(s.id);
    setForm({ name: s.name, dose: s.dose || "", unit: s.unit || "g", reminder_times: s.reminder_times || [], notes: s.notes || "", active: s.active !== false });
    setOpen(true);
  };
  const addTime = () => {
    if (!/^\d{2}:\d{2}$/.test(newTime)) return;
    set({ reminder_times: [...new Set([...form.reminder_times, newTime])].sort() });
  };
  const removeTime = t => set({ reminder_times: form.reminder_times.filter(x => x !== t) });

  const turnOnPush = async () => {
    try { await enablePush(); setPushOn(true); toast("Powiadomienia włączone", { type: "success" }); }
    catch (err) { toast(err.message || "Nie udało się włączyć powiadomień", { type: "error" }); }
  };

  const save = async e => {
    e.preventDefault();
    if (!form.name.trim()) { toast("Podaj nazwę suplementu.", { type: "error" }); return; }
    setSaving(true);
    try {
      const body = JSON.stringify({ ...form, name: form.name.trim(), dose: String(form.dose).trim().replace(",", ".") });
      if (editId) {
        const r = await api("/api/supplements/" + editId, { method: "PUT", body });
        setList(l => l.map(s => s.id === editId ? r.supplement : s));
      } else {
        const r = await api("/api/supplements", { method: "POST", body });
        setList(l => [...l, r.supplement]);
      }
      toast(`Zapisano: ${form.name.trim()}`, { type: "success" });
      setOpen(false);
      if (form.reminder_times.length && !pushOn && pushSupported()) {
        toast("Włącz powiadomienia, aby dostawać przypomnienia", { type: "info", action: { label: "Włącz", onClick: turnOnPush } });
      }
    } catch (err) { reportError(err); }
    finally { setSaving(false); }
  };

  const toggleActive = async s => {
    try {
      const r = await api("/api/supplements/" + s.id, { method: "PUT", body: JSON.stringify({ name: s.name, dose: s.dose, unit: s.unit, reminder_times: s.reminder_times || [], notes: s.notes, active: !s.active }) });
      setList(l => l.map(x => x.id === s.id ? r.supplement : x));
    } catch (err) { reportError(err); }
  };
  const toggleTake = async (s, time) => {
    const key = time || "";
    const isTaken = (s.taken_today || []).includes(key);
    try {
      await api(`/api/supplements/${s.id}/take`, { method: isTaken ? "DELETE" : "POST", body: JSON.stringify({ time: time || null }) });
      setList(l => l.map(x => x.id === s.id ? { ...x, taken_today: isTaken ? (x.taken_today || []).filter(t => t !== key) : [...(x.taken_today || []), key] } : x));
    } catch (err) { reportError(err); }
  };
  const remove = async s => {
    if (!window.confirm(`Usunąć „${s.name}”?`)) return;
    try { await api("/api/supplements/" + s.id, { method: "DELETE" }); setList(l => l.filter(x => x.id !== s.id)); toast(`Usunięto: ${s.name}`, { type: "info" }); }
    catch (err) { reportError(err); }
  };

  return (
    <div className="page">
      <div className="page-intro">
        <p className="eyebrow">SUPLEMENTACJA</p>
        <h1>Suplementy</h1>
      </div>

      {!pushOn && (
        <section className="card supp-push">
          <BellOff size={20} />
          <div className="grow"><b>Przypomnienia są wyłączone</b><small className="muted">{pushSupported() ? "Włącz powiadomienia push, żeby telefon przypominał o suplementach." : "Ta przeglądarka nie obsługuje powiadomień push (na iPhonie dodaj aplikację do ekranu głównego)."}</small></div>
          {pushSupported() && <button type="button" className="primary small" onClick={turnOnPush}><Bell size={15} /> Włącz</button>}
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <div><p className="eyebrow">TWOJA LISTA</p><h3>Moje suplementy</h3></div>
          <button type="button" className="primary small" onClick={() => openNew()}><Plus size={16} /> Dodaj suplement</button>
        </div>
        {loading ? <Spinner /> : list.length === 0 ? (
          <div className="empty"><span aria-hidden="true">💊</span><b>Brak suplementów</b><p className="muted">Wybierz coś z listy poniżej albo dodaj własny.</p></div>
        ) : (
          <div className="supp-list">
            {list.map(s => (
              <div className={"supp-item" + (s.active === false ? " inactive" : "")} key={s.id}>
                <span className="icon-chip"><Pill size={18} /></span>
                <div className="grow">
                  <b>{s.name}</b>
                  <small className="muted">{s.dose ? `${s.dose} ${s.unit || ""}` : "dawka własna"}</small>
                  {s.reminder_times?.length > 0 && (
                    <div className="supp-times">{s.reminder_times.map(t => {
                      const done = (s.taken_today || []).includes(t);
                      return <button key={t} type="button" className={"pill take-pill" + (done ? " taken" : "")} aria-pressed={done} aria-label={`${done ? "Odznacz" : "Zaznacz"} dawkę ${t} jako wziętą`} onClick={() => toggleTake(s, t)}>{done ? <CheckCircle2 size={12} /> : <Clock3 size={12} />} {t}</button>;
                    })}</div>
                  )}
                  {s.notes && <small className="muted supp-notes">{s.notes}</small>}
                </div>
                <div className="supp-actions">
                  {!(s.reminder_times?.length > 0) && (
                    <button type="button" className={"take-btn" + ((s.taken_today || []).includes("") ? " taken" : "")} aria-pressed={(s.taken_today || []).includes("")} aria-label="Wziąłem dziś" title="Wziąłem dziś" onClick={() => toggleTake(s, null)}>
                      {(s.taken_today || []).includes("") ? <CheckCircle2 size={22} /> : <Circle size={22} />}
                    </button>
                  )}
                  <button type="button" className="icon-btn" aria-label={s.active === false ? "Włącz przypomnienia" : "Wstrzymaj przypomnienia"} onClick={() => toggleActive(s)}>{s.active === false ? <BellOff size={17} /> : <Bell size={17} />}</button>
                  <button type="button" className="icon-btn" aria-label={`Edytuj ${s.name}`} onClick={() => openEdit(s)}><Pencil size={17} /></button>
                  <button type="button" className="icon-btn danger" aria-label={`Usuń ${s.name}`} onClick={() => remove(s)}><Trash2 size={17} /></button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="card-head"><div><p className="eyebrow">SZYBKIE DODAWANIE</p><h3>Popularne suplementy</h3></div></div>
        <div className="supp-presets">
          {PRESETS.map(p => (
            <button type="button" key={p.name} className="supp-preset" onClick={() => openNew(p)}>
              <b>{p.name}{p.risky && <sup className="risky">*</sup>}</b>
              <small>{p.dose ? `${p.dose} ${p.unit}` : "dawka własna"}</small>
              {p.risky && <small className="risky-note">na własną odpowiedzialność</small>}
            </button>
          ))}
          <button type="button" className="supp-preset custom" onClick={() => openNew()}><b><Plus size={14} /> Własny suplement</b><small>puste pola</small></button>
        </div>
      </section>

      <BottomSheet open={open} onClose={() => setOpen(false)} title={editId ? "Edytuj suplement" : "Dodaj suplement"}>
        <form onSubmit={save} className="supp-form">
          <label className="field"><span>Nazwa</span><input required value={form.name} onChange={e => set({ name: e.target.value })} placeholder="Np. Kreatyna" maxLength={120} /></label>
          <div className="row gap">
            <label className="field grow"><span>Dawka</span><input type="text" inputMode="decimal" value={form.dose} onChange={e => set({ dose: e.target.value })} placeholder="Np. 5" maxLength={60} /></label>
            <label className="field"><span>Jednostka</span>
              <select value={form.unit} onChange={e => set({ unit: e.target.value })}>{UNITS.map(u => <option key={u} value={u}>{u}</option>)}</select>
            </label>
          </div>
          <span className="field-label"><Clock3 size={14} /> Godziny przypomnień</span>
          <div className="supp-times">
            {form.reminder_times.length === 0 && <small className="muted">Brak — dodaj godzinę, np. 08:00 i 20:00.</small>}
            {form.reminder_times.map(t => <button type="button" className="chip active" key={t} onClick={() => removeTime(t)}>{t} <X size={12} /></button>)}
          </div>
          <div className="row gap">
            <input type="time" className="grow" value={newTime} onChange={e => setNewTime(e.target.value)} aria-label="Nowa godzina przypomnienia" />
            <button type="button" className="secondary" onClick={addTime}><Plus size={16} /> Dodaj godzinę</button>
          </div>
          <label className="field"><span>Notatki</span><textarea rows={2} value={form.notes} onChange={e => set({ notes: e.target.value })} placeholder="Np. po treningu, z posiłkiem" maxLength={1000} /></label>
          <label className="switch-row"><span>Przypomnienia aktywne</span><input type="checkbox" checked={form.active} onChange={e => set({ active: e.target.checked })} /></label>
          <button type="submit" className="primary full" disabled={saving}>{saving ? <Spinner /> : "Zapisz suplement"}</button>
        </form>
      </BottomSheet>
    </div>
  );
}
