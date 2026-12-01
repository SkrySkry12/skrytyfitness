import React, { useEffect, useState } from "react";
import { Bell, Camera, Check, Globe, KeyRound, Lock, LogOut, Mail, Palette, Target, User, UserCircle } from "lucide-react";
import { useApp } from "../context.js";
import { useToast } from "../components/Toast.jsx";
import { Spinner } from "../components/Spinner.jsx";
import { GoalFields, TdeeCalculator } from "../components/GoalsForm.jsx";
import { api } from "../lib/api.js";
import { THEMES, canUseTheme } from "../lib/themes.js";
import { COMMON_TIMEZONES } from "../lib/dates.js";
import { disablePush, enablePush } from "../lib/push.js";

function SaveButton({ busy, onClick, children }) {
  return <button type="button" className="primary full" disabled={busy} onClick={onClick}>{busy ? <Spinner /> : <Check size={17} />} {children}</button>;
}

/** Image file → JPEG data URL, max 150×150 px and ~60 KB. */
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, 150 / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      let q = 0.7, out = canvas.toDataURL("image/jpeg", q);
      while (out.length * 0.75 > 60 * 1024 && q > 0.3) { q -= 0.1; out = canvas.toDataURL("image/jpeg", q); }
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Nie udało się wczytać zdjęcia.")); };
    img.src = url;
  });
}

export function Avatar({ user, size = 72 }) {
  const initial = (user.display_name || user.username || "?").trim().charAt(0).toUpperCase();
  return user.avatar?.startsWith("data:image")
    ? <img className="avatar" src={user.avatar} alt="Zdjęcie profilowe" style={{ width: size, height: size }} />
    : <span className="avatar avatar-initials" style={{ width: size, height: size, fontSize: size * 0.42 }}>{initial}</span>;
}

export function Settings() {
  const { user, refreshUser, settings, saveSettings, logout, entries, reportError } = useApp();
  const [email, setEmail] = useState(user.email || "");
  useEffect(() => { setEmail(user.email || ""); }, [user.email]);
  const emailStatus = user.pending_email ? `czeka na potwierdzenie: ${user.pending_email}`
    : user.email ? (user.email_verified ? "potwierdzony" : "niepotwierdzony") : "nie dodano jeszcze e-maila";
  const saveEmail = async () => {
    const value = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(value)) { toast("Podaj prawidłowy adres e-mail.", { type: "error" }); return; }
    setBusy("email");
    try {
      const r = await api("/api/change-email", { method: "POST", body: JSON.stringify({ email: value }) });
      toast(r.verified ? (r.message || "E-mail zapisany.") : `Wysłaliśmy link potwierdzający na ${value}`, { type: "success" });
      await refreshUser?.();
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setBusy(""); }
  };
  const [displayName, setDisplayName] = useState(user.display_name || "");
  const [avatar, setAvatar] = useState(user.avatar || null);
  useEffect(() => { setDisplayName(user.display_name || ""); setAvatar(user.avatar || null); }, [user.display_name, user.avatar]);
  const pickAvatar = async e => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try { setAvatar(await resizeImage(file)); } catch (err) { toast(err.message, { type: "error" }); }
  };
  const saveProfile = async () => {
    setBusy("profile");
    try {
      await api("/api/profile", { method: "PATCH", body: JSON.stringify({ display_name: displayName.trim(), avatar: avatar || "" }) });
      toast("Profil zapisany");
      await refreshUser?.();
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setBusy(""); }
  };
  const toast = useToast();
  const [draft, setDraft] = useState(settings);
  const [busy, setBusy] = useState("");
  const [pw, setPw] = useState({ current: "", next: "" });
  const [pushEnabled, setPushEnabled] = useState(false);

  useEffect(() => { setDraft(settings); }, [settings]);
  useEffect(() => {
    api("/api/push/status").then(r => setPushEnabled(Boolean(r.enabled))).catch(() => {});
  }, []);

  const patch = p => setDraft(d => ({ ...d, ...p }));
  const updateMeal = (id, p) => setDraft(d => ({ ...d, meals: d.meals.map(m => (m.id === id ? { ...m, ...p } : m)) }));

  const save = async (section, overrides = {}) => {
    setBusy(section);
    try { await saveSettings({ ...draft, ...overrides }); toast("Ustawienia zapisane"); }
    catch (err) { reportError(err); }
    finally { setBusy(""); }
  };

  const changePassword = async () => {
    if (pw.next.length < 12) { toast("Nowe hasło musi mieć co najmniej 12 znaków.", { type: "error" }); return; }
    setBusy("password");
    try {
      await api("/api/change-password", { method: "POST", body: JSON.stringify({ currentPassword: pw.current, newPassword: pw.next }) });
      setPw({ current: "", next: "" });
      toast("Hasło zostało zmienione");
    } catch (err) { reportError(err); }
    finally { setBusy(""); }
  };

  const togglePush = async () => {
    setBusy("push");
    try {
      if (pushEnabled) {
        await disablePush();
        setPushEnabled(false);
        toast("Powiadomienia zostały wyłączone", { type: "info" });
      } else {
        await saveSettings(draft);
        await enablePush();
        setPushEnabled(true);
        toast("Powiadomienia o posiłkach są aktywne");
      }
    } catch (err) { reportError(err); }
    finally { setBusy(""); }
  };

  const latestWeight = entries.find(e => e.kind === "weight")?.data?.kg;
  const tzList = COMMON_TIMEZONES.includes(draft.timezone) ? COMMON_TIMEZONES : [draft.timezone, ...COMMON_TIMEZONES];

  return (
    <div className="page">
      <div className="page-intro"><p className="eyebrow">KONTO I PREFERENCJE</p><h1>Ustawienia</h1></div>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><UserCircle size={18} /></span><div><h3>Twój profil</h3><small className="muted">Zdjęcie i nazwa widoczne dla znajomych</small></div></div>
        <div className="profile-row">
          <Avatar user={{ ...user, avatar, display_name: displayName }} />
          <div className="profile-photo-actions">
            <label className="secondary small file-btn"><Camera size={14} /> Zmień zdjęcie
              <input type="file" accept="image/*" onChange={pickAvatar} hidden />
            </label>
            {avatar && <button type="button" className="link-btn" onClick={() => setAvatar(null)}>Usuń zdjęcie</button>}
          </div>
        </div>
        <label className="field"><span>Wyświetlana nazwa</span>
          <input value={displayName} maxLength={50} onChange={e => setDisplayName(e.target.value)} placeholder={user.username} />
        </label>
        <SaveButton busy={busy === "profile"} onClick={saveProfile}>Zapisz profil</SaveButton>
      </section>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><User size={18} /></span><div><h3>Twoje konto</h3><small className="muted">Zalogowano jako {user.username}</small></div></div>
        <label className="field"><span><Mail size={14} /> E-mail</span>
          <input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" placeholder="twoj@email.pl" />
        </label>
        <small className={"muted" + (user.email_verified && !user.pending_email ? " email-ok" : "")}>Status: {emailStatus}</small>
        <SaveButton busy={busy === "email"} onClick={saveEmail}>Zapisz e-mail</SaveButton>
        <button type="button" className="secondary full" onClick={logout}><LogOut size={16} /> Wyloguj się</button>
      </section>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><Target size={18} /></span><div><h3>Moje cele</h3><small className="muted">Używane na pulpicie, w dzienniku i raportach</small></div></div>
        <GoalFields value={draft} onChange={patch} />
        <TdeeCalculator weight={latestWeight || draft.startWeight} onApply={kcal => { patch({ kcalTarget: kcal }); toast(`Ustawiono ${kcal} kcal — pamiętaj o zapisaniu`, { type: "info" }); }} />
        <SaveButton busy={busy === "goals"} onClick={() => save("goals")}>Zapisz cele</SaveButton>
      </section>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><Palette size={18} /></span><div><h3>Wygląd i strefa czasowa</h3></div></div>
        <div className="theme-picker">
          {THEMES.map(t => {
            const allowed = canUseTheme(user, t.id) || settings.theme === t.id;
            return (
              <button key={t.id} type="button" aria-pressed={draft.theme === t.id}
                className={"theme-option" + (draft.theme === t.id ? " active" : "") + (allowed ? "" : " locked")}
                style={draft.theme === t.id ? { borderColor: t.a1 } : undefined}
                onClick={() => allowed ? patch({ theme: t.id }) : toast("Ten motyw jest w pakiecie Premium — poproś administratora o odblokowanie.", { type: "info" })}>
                <span className="theme-swatch" style={{ background: `linear-gradient(135deg, ${t.a1}, ${t.a2})` }} />
                <span className="theme-option-label">{t.label}</span>
                {draft.theme === t.id ? <Check size={15} className="theme-check" /> : t.premium && <span className="premium-tag">{!allowed && <Lock size={11} />}P</span>}
              </button>
            );
          })}
        </div>
        <label className="field"><span><Globe size={13} /> Strefa czasowa</span>
          <select value={draft.timezone} onChange={e => patch({ timezone: e.target.value })}>{tzList.map(tz => <option key={tz} value={tz}>{tz}</option>)}</select>
        </label>
        <SaveButton busy={busy === "look"} onClick={() => save("look")}>Zapisz wygląd</SaveButton>
      </section>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><Bell size={18} /></span><div><h3>Przypomnienia o posiłkach</h3><small className="muted">Mają pomagać, a nie zmuszać do jedzenia o konkretnej porze.</small></div></div>
        <label className="switch-row">
          <input type="checkbox" checked={draft.remindersEnabled !== false} onChange={e => patch({ remindersEnabled: e.target.checked })} />
          <span>Włącz przypomnienia z harmonogramu</span>
        </label>
        <div className="meal-settings">
          {draft.meals.map(m => (
            <div className="meal-setting" key={m.id}>
              <label className="switch-row compact"><input type="checkbox" checked={m.enabled !== false} onChange={e => updateMeal(m.id, { enabled: e.target.checked })} /><span>{m.label}</span></label>
              <input type="time" aria-label={`Godzina: ${m.label}`} value={m.time} onChange={e => updateMeal(m.id, { time: e.target.value })} />
            </div>
          ))}
        </div>
        <SaveButton busy={busy === "meals"} onClick={() => save("meals")}>Zapisz harmonogram</SaveButton>
      </section>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><Bell size={18} /></span><div><h3>Powiadomienia na telefonie</h3><small className="muted">iPhone / web push</small></div></div>
        <p className="muted small-text">Przypomnienia przyjdą również gdy aplikacja jest zamknięta — pod warunkiem instalacji PWA na ekranie początkowym i zgody systemu.</p>
        <div className="push-status"><span className={"status-dot" + (pushEnabled ? " on" : "")} />{pushEnabled ? "Powiadomienia są aktywne" : "Powiadomienia nie są jeszcze aktywne"}</div>
        <button type="button" className={pushEnabled ? "secondary full" : "primary full"} disabled={busy === "push"} onClick={togglePush}>
          {busy === "push" ? <Spinner /> : <Bell size={16} />} {pushEnabled ? "Wyłącz powiadomienia" : "Włącz powiadomienia"}
        </button>
        <small className="muted">Na iPhonie: dodaj aplikację do ekranu początkowego, otwórz ją z ikony i zaakceptuj zgodę na powiadomienia.</small>
      </section>

      <section className="card">
        <div className="card-title"><span className="icon-chip"><KeyRound size={18} /></span><div><h3>Zmiana hasła</h3></div></div>
        <div className="form-grid">
          <label className="field span-2"><span>Obecne hasło</span><input type="password" autoComplete="current-password" value={pw.current} onChange={e => setPw(v => ({ ...v, current: e.target.value }))} /></label>
          <label className="field span-2"><span>Nowe hasło <small>(min. 12 znaków)</small></span><input type="password" autoComplete="new-password" value={pw.next} onChange={e => setPw(v => ({ ...v, next: e.target.value }))} /></label>
        </div>
        <SaveButton busy={busy === "password"} onClick={changePassword}>Zmień hasło</SaveButton>
      </section>

      <section className="card">
        <h3>Ważne informacje</h3>
        <p className="muted">Plan treningowy jest ogólny i nie zastępuje zaleceń fizjoterapeuty. Przy bólu przerwij ćwiczenie. Kaloryczność to punkt startowy do obserwacji.</p>
      </section>
    </div>
  );
}

