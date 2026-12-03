import React, { useState } from "react";
import { Check, Lock } from "lucide-react";
import { BottomSheet } from "./BottomSheet.jsx";
import { useToast } from "./Toast.jsx";
import { api } from "../lib/api.js";
import { THEMES, themeById } from "../lib/themes.js";

/** Admin: toggle premium themes for a user and assign their theme. */
export function AdminUserTheme({ target, onClose, onChange }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!target) return null;
  const current = target.theme || "blue";

  const send = async body => {
    setBusy(true);
    try {
      const r = await api(`/api/admin/users/${target.id}/theme`, { method: "PATCH", body: JSON.stringify(body) });
      onChange({ ...target, premium_themes: r.premium_themes, premium_food_share: r.premium_food_share, theme: r.theme });
      toast(body.theme ? `${target.username}: motyw ${themeById(body.theme).label}` : body.premium_food_share != null ? `${target.username}: Udostępnianie posiłków ${r.premium_food_share ? "włączone" : "wyłączone"}` : `${target.username}: Motywy Premium ${r.premium_themes ? "włączone" : "wyłączone"}`);
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setBusy(false); }
  };

  return (
    <BottomSheet open onClose={onClose} title={`Premium i motyw: ${target.username}`}>
      <div className="admin-plans">
        <label className="switch-row">
          <input type="checkbox" checked={Boolean(target.premium_themes)} disabled={busy} onChange={e => send({ premium_themes: e.target.checked })} />
          <span className="grow"><b>Motywy Premium</b><br /><small className="muted">{target.role === "admin" ? "Admin ma zawsze dostęp" : "Odblokowuje wszystkie motywy"}</small></span>
        </label>
        <label className="switch-row">
          <input type="checkbox" checked={Boolean(target.premium_food_share)} disabled={busy} onChange={e => send({ premium_food_share: e.target.checked })} />
          <span className="grow"><b>Udostępnianie posiłków (Premium)</b><br /><small className="muted">{target.role === "admin" ? "Admin ma zawsze dostęp" : "Pozwala tworzyć kody posiłków w Diecie"}</small></span>
        </label>
        <h4>Przypisz motyw</h4>
        <div className="theme-swatches">
          {THEMES.map(t => (
            <button key={t.id} type="button" disabled={busy} className={"theme-option" + (current === t.id ? " active" : "")}
              style={current === t.id ? { borderColor: t.a1 } : undefined} onClick={() => send({ theme: t.id })}>
              <span className="theme-swatch" style={{ background: `linear-gradient(135deg, ${t.a1}, ${t.a2})` }} /> {t.label}
              {current === t.id ? <Check size={14} className="theme-check" /> : t.premium && !target.premium_themes && target.role !== "admin" && <Lock size={12} className="theme-check" />}
            </button>
          ))}
        </div>
        <small className="muted">Przypisany motyw działa od razu po odświeżeniu aplikacji u użytkownika, także motyw Premium bez odblokowania pakietu.</small>
      </div>
    </BottomSheet>
  );
}
