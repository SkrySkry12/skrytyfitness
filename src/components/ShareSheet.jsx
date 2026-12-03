import React, { useEffect, useState } from "react";
import { Copy, Download, Share2 } from "lucide-react";
import { BottomSheet } from "./BottomSheet.jsx";
import { Spinner } from "./Spinner.jsx";
import { useToast } from "./Toast.jsx";
import { api } from "../lib/api.js";

export async function copyText(text, toast) {
  try { await navigator.clipboard.writeText(text); toast("Skopiowano kod"); }
  catch { window.prompt("Skopiuj kod:", text); }
}

/** Generates a share code for a workout or a plan. */
export function ShareCodeSheet({ open, onClose, type, payload, label, title }) {
  const toast = useToast();
  const [uses, setUses] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setUses(""); setCode(""); } }, [open]);

  const generate = async () => {
    const n = uses === "" ? 1 : Math.round(Number(uses));
    if (!(n >= 1 && n <= 999)) { toast("Podaj liczbę od 1 do 999.", { type: "error" }); return; }
    setBusy(true);
    try {
      const r = await api("/api/share", { method: "POST", body: JSON.stringify({ type, payload, uses_left: n, label }) });
      setCode(r.code);
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setBusy(false); }
  };

  return (
    <BottomSheet open={open} onClose={onClose} title={title || "Udostępnij"}>
      {code ? (
        <div className="share-result">
          <p className="muted">Podaj ten kod znajomemu</p>
          <div className="share-code">{code}</div>
          <button type="button" className="primary" onClick={() => copyText(code, toast)}><Copy size={16} /> Kopiuj kod</button>
        </div>
      ) : (
        <div className="share-form">
          <label className="field"><span>Ile razy można użyć tego kodu?</span>
            <input type="number" min="1" max="999" inputMode="numeric" placeholder="np. 5" value={uses} onChange={e => setUses(e.target.value)} />
          </label>
          <button type="button" className="primary" disabled={busy} onClick={generate}>{busy ? <Spinner /> : <Share2 size={16} />} Generuj kod</button>
        </div>
      )}
    </BottomSheet>
  );
}

/** Asks for a code, checks its type and redeems it; calls onRedeemed(payload). */
export function RedeemCodeSheet({ open, onClose, expectType, title, onRedeemed }) {
  const toast = useToast();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setCode(""); }, [open]);

  const redeem = async e => {
    e.preventDefault();
    const c = code.trim().toUpperCase();
    if (!/^[A-Z0-9]{6,8}$/.test(c)) { toast("Kod ma 6 znaków (litery i cyfry).", { type: "error" }); return; }
    setBusy(true);
    try {
      const info = await api(`/api/share/${c}`);
      if (info.type !== expectType) {
        const names = { plan: "planu", workout: "treningu", meal: "posiłku" };
        toast(info.type === "meal" ? "To kod posiłku — użyj go w Dieta → Dodaj → „Masz kod posiłku?”." : `To kod ${names[info.type] || "innego typu"}, nie ${names[expectType] || "tego typu"}.`, { type: "error" });
        return;
      }
      const r = await api(`/api/share/${c}/redeem`, { method: "POST" });
      await onRedeemed(r.payload);
      onClose();
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setBusy(false); }
  };

  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      <form className="share-form" onSubmit={redeem}>
        <label className="field"><span>Kod</span>
          <input className="share-code-input" value={code} maxLength={8} autoCapitalize="characters" autoComplete="off" placeholder="ABC123" onChange={e => setCode(e.target.value.toUpperCase())} />
        </label>
        <button type="submit" className="primary" disabled={busy}>{busy ? <Spinner /> : <Download size={16} />} Użyj kodu</button>
      </form>
    </BottomSheet>
  );
}
