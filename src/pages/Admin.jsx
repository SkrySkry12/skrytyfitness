import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle, ClipboardList, MailCheck, Palette, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useApp } from "../context.js";
import { useToast } from "../components/Toast.jsx";
import { Spinner } from "../components/Spinner.jsx";
import { api } from "../lib/api.js";
import { AdminUserPlans } from "../components/AdminUserPlans.jsx";
import { AdminUserTheme } from "../components/AdminUserTheme.jsx";

const fmtDate = v => (v ? new Date(String(v).length <= 10 ? v + "T12:00:00" : v).toLocaleDateString("pl-PL") : "—");

/** Admin panel (role "admin" only): users, roles, activity counters. */
export function Admin() {
  const { user, reportError } = useApp();
  const toast = useToast();
  const [users, setUsers] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [plansFor, setPlansFor] = useState(null);
  const [themeFor, setThemeFor] = useState(null);

  const load = useCallback(() => api("/api/admin/users").then(setUsers).catch(err => { reportError(err); setUsers([]); }), [reportError]);
  useEffect(() => { load(); }, [load]);

  const changeRole = async (u, role) => {
    setBusyId(u.id);
    try {
      const r = await api(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ role }) });
      setUsers(list => list.map(x => (x.id === u.id ? { ...x, ...r } : x)));
      toast(`${u.username}: rola ${role === "admin" ? "administrator" : "użytkownik"}`);
    } catch (err) { reportError(err); }
    finally { setBusyId(null); }
  };

  const resend = async u => {
    setBusyId(u.id);
    try {
      const r = await api(`/api/admin/users/${u.id}/resend-verification`, { method: "POST" });
      toast(r.noSmtp ? "Brak konfiguracji SMTP — nie wysłano." : `Wysłano link do ${u.username}`, { type: r.noSmtp ? "info" : "success" });
    } catch (err) { reportError(err); }
    finally { setBusyId(null); }
  };

  const markVerified = async u => {
    setBusyId(u.id);
    try {
      const r = await api(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ email_verified: true }) });
      setUsers(list => list.map(x => (x.id === u.id ? { ...x, ...r, email_verified: true } : x)));
      toast(`${u.username}: e-mail potwierdzony`);
    } catch (err) { reportError(err); }
    finally { setBusyId(null); }
  };

  const remove = async u => {
    if (!window.confirm(`Usunąć konto „${u.username}” razem ze wszystkimi wpisami (${u.entries})? Tej operacji nie można cofnąć.`)) return;
    setBusyId(u.id);
    try {
      await api(`/api/admin/users/${u.id}`, { method: "DELETE" });
      setUsers(list => list.filter(x => x.id !== u.id));
      toast(`Usunięto konto ${u.username}`, { type: "info" });
    } catch (err) { reportError(err); }
    finally { setBusyId(null); }
  };

  return (
    <div className="page">
      <div className="page-intro">
        <p className="eyebrow">PANEL ADMINISTRATORA</p>
        <h1>Użytkownicy</h1>
        <p className="muted">Konta w aplikacji, ich role i aktywność. Usunięcie konta kasuje też wszystkie jego wpisy.</p>
      </div>
      <section className="card">
        <div className="card-head">
          <h3><ShieldCheck size={18} /> {users ? `${users.length} kont` : "Ładowanie…"}</h3>
          <button type="button" className="icon-btn" aria-label="Odśwież" onClick={load}><RefreshCw size={16} /></button>
        </div>
        {!users ? <Spinner /> : (
          <div className="admin-user-list">
            {users.map(u => {
              const self = u.username === user.username;
              return (
                <article className="admin-user-card" key={u.id}>
                  <div className="admin-user-card-head">
                    <span className="avatar avatar-initials admin-avatar">{(u.username || "?").charAt(0).toUpperCase()}</span>
                    <div className="grow admin-user-name">
                      <b>{u.username}</b>{self && <small className="muted"> (Ty)</small>}
                      <small className="muted">od {fmtDate(u.created_at)}</small>
                    </div>
                    <select className="admin-role-select" aria-label={`Rola: ${u.username}`} value={u.role} disabled={self || busyId === u.id} onChange={e => changeRole(u, e.target.value)}>
                      <option value="user">użytkownik</option>
                      <option value="admin">admin</option>
                    </select>
                  </div>
                  <div className="admin-user-email">
                    {u.email ? <span>{u.email}</span> : <span className="muted">—</span>}
                    {u.email && <small className={u.email_verified ? "good" : "muted"}>{u.email_verified ? "✓ potwierdzony" : "niepotwierdzony"}</small>}
                    {u.pending_email && <small className="muted">oczekuje: {u.pending_email}</small>}
                  </div>
                  <small className="admin-user-stats muted">Treningi: {u.workouts} · Wpisy: {u.entries} · Ostatnio: {fmtDate(u.last_entry)}</small>
                  <div className="admin-card-actions">
                    <button type="button" className="icon-btn" aria-label={`Plany: ${u.username}`} title="Plany" onClick={() => setPlansFor(u)}><ClipboardList size={18} /></button>
                    <button type="button" className="icon-btn" aria-label={`Motyw: ${u.username}`} title={`Premium i motyw${u.premium_themes || u.premium_food_share ? " · Premium" : ""}`} onClick={() => setThemeFor(u)}><Palette size={18} /></button>
                    {(u.email || u.pending_email) && (!u.email_verified || u.pending_email) && <button type="button" className="icon-btn" aria-label={`Wyślij link weryfikacyjny: ${u.username}`} title="Wyślij link weryfikacyjny" disabled={busyId === u.id} onClick={() => resend(u)}><MailCheck size={18} /></button>}
                    {u.email && !u.email_verified && <button type="button" className="icon-btn" aria-label={`Oznacz e-mail jako potwierdzony: ${u.username}`} title="Oznacz jako potwierdzony" disabled={busyId === u.id} onClick={() => markVerified(u)}><CheckCircle size={18} /></button>}
                    {!self && <button type="button" className="icon-btn danger" aria-label={`Usuń ${u.username}`} title="Usuń konto" disabled={busyId === u.id} onClick={() => remove(u)}><Trash2 size={18} /></button>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
      <AdminUserPlans target={plansFor} onClose={() => setPlansFor(null)} />
      <AdminUserTheme target={themeFor} onClose={() => setThemeFor(null)}
        onChange={next => { setThemeFor(next); setUsers(list => list.map(x => (x.id === next.id ? { ...x, premium_themes: next.premium_themes, premium_food_share: next.premium_food_share, theme: next.theme } : x))); }} />
    </div>
  );
}
