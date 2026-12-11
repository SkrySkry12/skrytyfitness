import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, BookOpen, BookmarkPlus, CheckCircle2, ChevronLeft, ChevronRight, ChefHat, Clock3, History, Keyboard, ListChecks, Lock, Package, PenLine, Pencil, Share2, Ticket, Plus, ScanBarcode, Search, Sparkles, Star, Trash2, Utensils, X } from "lucide-react";
import { BottomSheet } from "../components/BottomSheet.jsx";
import { ShareCodeSheet } from "../components/ShareSheet.jsx";
import { useApp } from "../context.js";
import { useToast } from "../components/Toast.jsx";
import { Spinner } from "../components/Spinner.jsx";
import { Scanner, gtinValid } from "../components/Scanner.jsx";
import { searchLocalFoods } from "../lib/foods-pl.js";
import { WaterCard } from "../components/WaterCard.jsx";
import { foodTotals } from "./Dashboard.jsx";
import { api } from "../lib/api.js";
import { MealIdea } from "../components/MealIdea.jsx";
import { dayKey, minutesNowIn, relativeDayLabel, shiftDate, timeToMinutes } from "../lib/dates.js";
import { num, pl, round1 } from "../lib/format.js";
import { MEAL_CHOICES, defaultMealLabel } from "../lib/settings.js";

const emptyForm = { name: "", grams: "100", kcal: "", protein: "", carbs: "", fat: "" };
const emptyProduct = { name: "", kcal: "", protein: "", carbs: "", fat: "", portion: "100" };
const emptyRecipe = { name: "", description: "", servings: "1", kcal: "", protein: "", carbs: "", fat: "", ingredients: "" };
const TABS = [["log", "Dziennik", BookOpen], ["add", "Dodaj", Plus], ["products", "Produkty", Package], ["recipes", "Przepisy", ChefHat]];
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ł/g, "l");
const userFoodToProduct = f => ({
  id: "uf-" + f.id, userFoodId: f.id, name: f.name, kcal: Math.round(num(f.kcal_per_100g)), protein: num(f.protein_per_100g), carbs: num(f.carbs_per_100g), fat: num(f.fat_per_100g),
  servingGrams: num(f.default_portion) || 100, servingSize: "porcja", own: true
});
// Ingredients typed one per line: "200 g mąki" / "mąka 200 g" are kept as plain names (amount optional).
const parseIngredients = text => String(text || "").split("\n").map(l => l.trim()).filter(Boolean).slice(0, 60).map(line => {
  const m = line.match(/^([\d.,]+)\s*([a-ząćęłńóśźż.]{0,10})\s+(.+)$/i);
  return m ? { name: m[3].slice(0, 160), amount: m[1], unit: m[2] } : { name: line.slice(0, 160), amount: "", unit: "" };
});
const ingredientsText = list => (list || []).map(i => [i.amount, i.unit, i.name].filter(Boolean).join(" ")).join("\n");
const FAV_KEY = "skr-food-favorites";
const favKey = p => p.barcode || p.id || p.name;
const stripProduct = p => ({
  name: p.name, brand: p.brand || "", barcode: p.barcode || "", id: p.id || "", kcal: num(p.kcal), protein: num(p.protein), carbs: num(p.carbs), fat: num(p.fat),
  servingGrams: p.servingGrams || null, servingSize: p.servingSize || "", image: p.image || "", local: !!p.local
});
const loadFavorites = () => {
  try { const v = JSON.parse(localStorage.getItem(FAV_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
};

function useNow(ms = 30000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

export function Food() {
  const { user, entries, settings, today, createEntry, updateEntry, deleteEntry, reportError, navigate } = useApp();
  const toast = useToast();
  const clock = useNow();
  const [day, setDay] = useState(today);
  const [form, setForm] = useState(emptyForm);
  const [per100, setPer100] = useState(null); // product values per 100 g → rescaled with grams
  const [meal, setMeal] = useState(() => defaultMealLabel(settings));
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchMsg, setSearchMsg] = useState("");
  const [barcode, setBarcode] = useState("");
  const [barcodeBusy, setBarcodeBusy] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMsg, setAiMsg] = useState("");
  const [diagNeeded, setDiagNeeded] = useState(false);
  const [diag, setDiag] = useState(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const runDiagnostics = async () => {
    setDiagBusy(true); setDiag(null);
    try { setDiag(await api("/api/diagnostics")); }
    catch (err) { setDiag({ error: err.message }); }
    finally { setDiagBusy(false); }
  };
  const [saving, setSaving] = useState(false);
  const [localResults, setLocalResults] = useState([]);
  const [notFound, setNotFound] = useState(false);
  const [favorites, setFavorites] = useState(loadFavorites);
  const [picked, setPicked] = useState(null);
  const [aiResult, setAiResult] = useState(null);
  const [manualEan, setManualEan] = useState(false);
  const [aiText, setAiText] = useState("");
  const [tab, setTab] = useState("add");
  const [userFoods, setUserFoods] = useState([]);
  const [recipes, setRecipes] = useState([]);
  const [productSheet, setProductSheet] = useState(false);
  const [productForm, setProductForm] = useState(emptyProduct);
  const [recipeSheet, setRecipeSheet] = useState(false);
  const [recipeForm, setRecipeForm] = useState(emptyRecipe);
  const [recipeEdit, setRecipeEdit] = useState(null);
  const [libBusy, setLibBusy] = useState(false);
  const [mealShare, setMealShare] = useState(null);
  const [mealCode, setMealCode] = useState("");
  const [mealCodeBusy, setMealCodeBusy] = useState(false);
  const [mealPreview, setMealPreview] = useState(null); // { code, payload, creator }
  const [editing, setEditing] = useState(null); // { entry, form, base }
  const [editBusy, setEditBusy] = useState(false);
  const canShareMeal = user?.role === "admin" || Boolean(user?.premium_food_share);

  const loadLibrary = useCallback(() => {
    api("/api/user-foods").then(r => setUserFoods(r.foods || [])).catch(err => reportError(err, { silent: true }));
    api("/api/recipes").then(r => setRecipes(r.recipes || [])).catch(err => reportError(err, { silent: true }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadLibrary(); }, [loadLibrary]);

  const qn = norm(query.trim());
  const myMatches = useMemo(() => qn.length < 2 ? [] : userFoods.filter(f => norm(f.name).includes(qn)).slice(0, 8).map(userFoodToProduct), [qn, userFoods]);
  const recipeMatches = useMemo(() => qn.length < 2 ? [] : recipes.filter(r => norm(r.name).includes(qn)).slice(0, 6), [qn, recipes]);

  const dayFood = useMemo(() => entries.filter(e => e.kind === "food" && dayKey(e) === day), [entries, day]);
  const totals = useMemo(() => foodTotals(dayFood), [dayFood]);

  // "Ostatnio dodane": 5 most frequent products from loaded history (latest values win).
  const recent = useMemo(() => {
    const map = new Map();
    for (const e of entries) {
      if (e.kind !== "food" || !e.data?.name) continue;
      const key = e.data.name.trim().toLowerCase();
      const cur = map.get(key);
      if (cur) cur.count++; else map.set(key, { count: 1, data: e.data });
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 5).map(v => v.data);
  }, [entries]);

  // Next meal from the schedule, in the user's timezone.
  const nextMeal = useMemo(() => {
    const now = minutesNowIn(settings.timezone);
    return settings.meals.filter(m => m.enabled !== false).map(m => {
      let diff = timeToMinutes(m.time) - now;
      const tomorrow = diff <= 0;
      if (tomorrow) diff += 1440;
      return { ...m, diff, tomorrow };
    }).sort((a, b) => a.diff - b.diff)[0];
  }, [settings, clock]); // eslint-disable-line react-hooks/exhaustive-deps

  const setField = patch => setForm(f => ({ ...f, ...patch }));
  const applyPer100 = (product, grams) => {
    const factor = Math.max(0, num(grams)) / 100;
    setField({
      grams: String(grams), kcal: String(Math.round(num(product.kcal) * factor)),
      protein: String(round1(num(product.protein) * factor)), carbs: String(round1(num(product.carbs) * factor)), fat: String(round1(num(product.fat) * factor))
    });
  };
  const updateGrams = value => {
    if (per100) applyPer100(per100, value);
    else setField({ grams: value });
  };

  const chooseProduct = product => {
    setPer100(product);
    setField({ name: product.name });
    applyPer100(product, 100);
    setResults([]);
    setSearchMsg("Wczytano wartości na 100 g. Możesz zmienić gramaturę.");
  };
  const chooseRecent = data => {
    const g = num(data.grams);
    const base = g > 0 ? { name: data.name, kcal: num(data.kcal) * 100 / g, protein: num(data.protein) * 100 / g, carbs: num(data.carbs) * 100 / g, fat: num(data.fat) * 100 / g } : null;
    if (base) { setPer100(base); setField({ name: data.name }); applyPer100(base, g); }
    else { setPer100(null); setForm({ name: data.name, grams: String(data.grams || ""), kcal: String(data.kcal ?? ""), protein: String(data.protein ?? ""), carbs: String(data.carbs ?? ""), fat: String(data.fat ?? "") }); }
    toast(`Wczytano „${data.name}” — sprawdź ilość i dodaj`, { type: "info" });
  };

  // Live search: built-in base answers instantly, Open Food Facts is queried with a debounce.
  useEffect(() => {
    const q = query.trim();
    setNotFound(false);
    if (q.length < 2) { setResults([]); setSearching(false); setSearchMsg(""); return; }
    setLocalResults(searchLocalFoods(q));
    const ctrl = new AbortController();
    const id = setTimeout(async () => {
      setSearching(true); setSearchMsg("");
      try {
        const r = await api("/api/food/search?q=" + encodeURIComponent(q), { signal: ctrl.signal });
        setResults(r.products || []);
        if (r.warning) setSearchMsg(r.warning + " Pokazuję produkty z bazy podstawowej.");
        setNotFound(!(r.products || []).length && !searchLocalFoods(q).length);
      } catch (err) {
        if (err?.name === "AbortError") return;
        setSearchMsg(err.message);
        setNotFound(!searchLocalFoods(q).length);
      } finally { if (!ctrl.signal.aborted) setSearching(false); }
    }, 400);
    return () => { clearTimeout(id); ctrl.abort(); };
  }, [query]);
  useEffect(() => { if (query.trim().length < 2) setLocalResults([]); }, [query]);

  const toggleFav = product => {
    setFavorites(list => {
      const key = favKey(product);
      const next = list.some(f => favKey(f) === key) ? list.filter(f => favKey(f) !== key) : [stripProduct(product), ...list].slice(0, 30);
      try { localStorage.setItem(FAV_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
      return next;
    });
  };
  const isFav = product => favorites.some(f => favKey(f) === favKey(product));

  const pick = raw => {
    const product = { ...raw, name: raw.name || (raw.brand ? `${raw.brand} (${raw.barcode || "produkt"})` : `Produkt ${raw.barcode || ""}`.trim()) };
    setPicked(product);
    const grams = product.servingGrams && product.servingGrams <= 500 ? product.servingGrams : 100;
    chooseProduct(product);
    applyPer100(product, grams);
    setQuery(""); setResults([]); setLocalResults([]); setNotFound(false); setAiResult(null); setAiMsg("");
    setSearchMsg("");
  };
  const clearPicked = () => { setPicked(null); setPer100(null); setForm(emptyForm); };

  const lookupBarcode = async (value = barcode) => {
    const code = String(value).replace(/\D/g, "");
    if (![8, 12, 13, 14].includes(code.length)) { setSearchMsg("Kod kreskowy musi mieć 8, 12 lub 13 cyfr."); return; }
    if (code.length !== 8 && !gtinValid(code)) { setSearchMsg(`Kod ${code} ma błędną cyfrę kontrolną — sprawdź, czy dobrze go przepisano.`); return; }
    setBarcode(code); setBarcodeBusy(true); setSearchMsg(""); setNotFound(false);
    const own = userFoods.find(f => f.ean === code);
    if (own) { pick(userFoodToProduct(own)); toast(`Znaleziono w moich produktach: ${own.name}`, { type: "success" }); setManualEan(false); setBarcodeBusy(false); return; }
    try {
      const result = await api("/api/food/barcode/" + encodeURIComponent(code));
      if (!result.product) {
        setSearchMsg(result.message || `Nie znaleziono produktu o kodzie ${code}.`);
        setNotFound(true);
        toast("Brak produktu w bazie — opisz go i użyj AI albo wpisz wartości z etykiety", { type: "info" });
        return;
      }
      pick(result.product);
      if (!result.product.complete) setSearchMsg("Ten produkt ma niepełne wartości odżywcze w bazie — uzupełnij je z etykiety albo oszacuj przez AI.");
      else toast(`Znaleziono: ${result.product.name}`, { type: "success" });
      setManualEan(false);
    } catch (err) {
      setSearchMsg(err.message);
      // Product database unreachable: still offer AI / manual entry instead of a dead end.
      if (err.status >= 500) { setNotFound(true); setDiagNeeded(true); }
      reportError(err, { silent: true });
    }
    finally { setBarcodeBusy(false); }
  };

  const estimateWithAI = async (description = form.name) => {
    const text = String(description || "").trim();
    if (text.length < 2) { setAiMsg("Opisz, co jesz, np. „2 jajka sadzone i kromka chleba z masłem”."); return; }
    const grams = num(form.grams);
    setAiBusy(true); setAiMsg(""); setAiResult(null);
    try {
      const r = await api("/api/ai/food-estimate", { method: "POST", body: JSON.stringify({ name: text, grams: picked || form.name.trim() === text ? (grams > 0 ? grams : null) : null }) });
      setPicked(null); setPer100(r.grams > 0 ? { name: r.name, kcal: r.kcal * 100 / r.grams, protein: r.protein * 100 / r.grams, carbs: r.carbs * 100 / r.grams, fat: r.fat * 100 / r.grams } : null);
      setForm({ name: r.name || text, grams: String(r.grams), kcal: String(r.kcal), protein: String(r.protein), carbs: String(r.carbs), fat: String(r.fat) });
      setAiResult(r);
      setAiMsg(r.note);
      setQuery(""); setNotFound(false);
    } catch (err) {
      setAiMsg(err.message);
      if (err.status >= 500) setDiagNeeded(true);
      reportError(err, { silent: true });
    }
    finally { setAiBusy(false); }
  };

  const submit = async e => {
    e.preventDefault();
    if (!form.name.trim() || form.kcal === "") { toast("Wpisz nazwę produktu i liczbę kalorii.", { type: "error" }); return; }
    const data = { name: form.name.trim(), grams: num(form.grams), kcal: num(form.kcal), protein: num(form.protein), carbs: num(form.carbs), fat: num(form.fat), meal };
    setSaving(true);
    try {
      const created = await createEntry("food", data, day);
      toast(created?.pending ? `Zapisano offline: ${data.name}` : `Dodano: ${data.name} (${Math.round(data.kcal)} kcal)`, {
        type: created?.pending ? "offline" : "success",
        action: { label: "Cofnij", onClick: () => deleteEntry(created.id).catch(reportError) }
      });
      setForm(emptyForm); setPer100(null); setAiMsg(""); setSearchMsg(""); setPicked(null); setAiResult(null); setAiText("");
    } catch (err) { reportError(err); }
    finally { setSaving(false); }
  };

  const addRecipeToLog = async (recipe, servings = 1) => {
    const s = Math.max(0.25, num(servings) || 1);
    const data = {
      name: recipe.name + (s !== 1 ? ` (${s} porcje)` : ""), grams: 0, recipeId: recipe.id, servings: s,
      kcal: Math.round(num(recipe.kcal_per_serving) * s), protein: round1(num(recipe.protein_per_serving) * s),
      carbs: round1(num(recipe.carbs_per_serving) * s), fat: round1(num(recipe.fat_per_serving) * s), meal
    };
    try {
      const created = await createEntry("food", data, day);
      toast(created?.pending ? `Zapisano offline: ${data.name}` : `Dodano: ${data.name} (${data.kcal} kcal) → ${meal}`, {
        type: created?.pending ? "offline" : "success",
        action: { label: "Cofnij", onClick: () => deleteEntry(created.id).catch(reportError) }
      });
      setQuery("");
    } catch (err) { reportError(err); }
  };

  const openProductSheet = (name = "", ean = "") => { setProductForm({ ...emptyProduct, name, ean }); setProductSheet(true); };
  const saveProduct = async e => {
    e.preventDefault();
    if (!productForm.name.trim() || productForm.kcal === "") { toast("Podaj nazwę i kalorie na 100 g.", { type: "error" }); return; }
    setLibBusy(true);
    try {
      const r = await api("/api/user-foods", { method: "POST", body: JSON.stringify({
        name: productForm.name.trim(), kcal_per_100g: num(productForm.kcal), protein_per_100g: num(productForm.protein),
        carbs_per_100g: num(productForm.carbs), fat_per_100g: num(productForm.fat), default_portion: Math.max(1, Math.round(num(productForm.portion) || 100)),
        ...(productForm.ean ? { ean: productForm.ean } : {})
      }) });
      setUserFoods(l => [...l, r.food].sort((a, b) => a.name.localeCompare(b.name, "pl")));
      setProductSheet(false);
      toast(`Zapisano produkt: ${r.food.name}`, { type: "success" });
      pick(userFoodToProduct(r.food));
      setTab("add");
    } catch (err) { reportError(err); }
    finally { setLibBusy(false); }
  };
  const deleteProduct = async f => {
    if (!window.confirm(`Usunąć produkt „${f.name}”?`)) return;
    try { await api("/api/user-foods/" + f.id, { method: "DELETE" }); setUserFoods(l => l.filter(x => x.id !== f.id)); toast(`Usunięto: ${f.name}`, { type: "info" }); }
    catch (err) { reportError(err); }
  };

  const openRecipeSheet = (recipe = null) => {
    setRecipeEdit(recipe?.id || null);
    setRecipeForm(recipe ? {
      name: recipe.name, description: recipe.description || "", servings: String(recipe.servings || 1), kcal: String(num(recipe.kcal_per_serving)),
      protein: String(num(recipe.protein_per_serving)), carbs: String(num(recipe.carbs_per_serving)), fat: String(num(recipe.fat_per_serving)), ingredients: ingredientsText(recipe.ingredients)
    } : emptyRecipe);
    setRecipeSheet(true);
  };
  const saveRecipe = async e => {
    e.preventDefault();
    if (!recipeForm.name.trim() || recipeForm.kcal === "") { toast("Podaj nazwę i kalorie na porcję.", { type: "error" }); return; }
    setLibBusy(true);
    try {
      const body = JSON.stringify({
        name: recipeForm.name.trim(), description: recipeForm.description.trim(), servings: Math.max(1, Math.round(num(recipeForm.servings) || 1)),
        kcal_per_serving: num(recipeForm.kcal), protein_per_serving: num(recipeForm.protein), carbs_per_serving: num(recipeForm.carbs), fat_per_serving: num(recipeForm.fat),
        ingredients: parseIngredients(recipeForm.ingredients)
      });
      const r = await api("/api/recipes" + (recipeEdit ? "/" + recipeEdit : ""), { method: recipeEdit ? "PUT" : "POST", body });
      setRecipes(l => recipeEdit ? l.map(x => x.id === recipeEdit ? r.recipe : x) : [r.recipe, ...l]);
      setRecipeSheet(false);
      toast(`Zapisano przepis: ${r.recipe.name}`, { type: "success" });
    } catch (err) { reportError(err); }
    finally { setLibBusy(false); }
  };
  const deleteRecipe = async r => {
    if (!window.confirm(`Usunąć przepis „${r.name}”?`)) return;
    try { await api("/api/recipes/" + r.id, { method: "DELETE" }); setRecipes(l => l.filter(x => x.id !== r.id)); toast(`Usunięto: ${r.name}`, { type: "info" }); }
    catch (err) { reportError(err); }
  };

  const shareMeal = (mealName, list) => {
    if (!canShareMeal) { toast("Udostępnianie posiłków to funkcja Premium — poproś admina.", { type: "info" }); return; }
    const items = list.filter(e => !e.pending).slice(0, 50).map(e => ({
      name: String(e.data?.name || "Produkt").slice(0, 160), grams: num(e.data?.grams), kcal: num(e.data?.kcal),
      protein: num(e.data?.protein), carbs: num(e.data?.carbs), fat: num(e.data?.fat)
    }));
    if (!items.length) { toast("Poczekaj na synchronizację wpisów.", { type: "info" }); return; }
    setMealShare({ type: "meal", payload: { name: mealName, items }, label: `${mealName} · ${relativeDayLabel(day, today)}`, title: `Udostępnij: ${mealName}` });
  };

  const checkMealCode = async e => {
    e.preventDefault();
    const c = mealCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{6,8}$/.test(c)) { toast("Kod ma 6 znaków (litery i cyfry).", { type: "error" }); return; }
    setMealCodeBusy(true);
    try {
      const info = await api(`/api/share/${c}`);
      if (info.type !== "meal") { toast(info.type === "plan" ? "To kod planu — użyj go w zakładce Trening." : "To kod treningu — użyj go w zakładce Trening.", { type: "error" }); return; }
      setMealPreview({ code: c, payload: info.payload, creator: info.creator });
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setMealCodeBusy(false); }
  };
  const redeemMeal = async () => {
    if (!mealPreview) return;
    setMealCodeBusy(true);
    try {
      const r = await api(`/api/share/${mealPreview.code}/redeem`, { method: "POST" });
      const items = Array.isArray(r.payload?.items) ? r.payload.items : [];
      for (const it of items) {
        await createEntry("food", { name: it.name, grams: num(it.grams), kcal: num(it.kcal), protein: num(it.protein), carbs: num(it.carbs), fat: num(it.fat), meal }, day);
      }
      toast(`Dodano ${pl(items.length, "pozycję", "pozycje", "pozycji")} do: ${meal}`, { type: "success" });
      setMealPreview(null); setMealCode(""); setTab("log");
    } catch (err) { toast(err.message, { type: "error" }); }
    finally { setMealCodeBusy(false); }
  };

  const openEdit = entry => {
    const d = entry.data || {};
    const g = num(d.grams);
    setEditing({
      entry,
      base: g > 0 ? { grams: g, kcal: num(d.kcal), protein: num(d.protein), carbs: num(d.carbs), fat: num(d.fat) } : null,
      form: { name: d.name || "", grams: String(d.grams ?? ""), kcal: String(d.kcal ?? ""), protein: String(d.protein ?? ""), carbs: String(d.carbs ?? ""), fat: String(d.fat ?? ""), meal: d.meal || meal }
    });
  };
  const setEdit = patch => setEditing(ed => ed && ({ ...ed, form: { ...ed.form, ...patch } }));
  const editGrams = value => setEditing(ed => {
    if (!ed) return ed;
    const g = num(value);
    if (!ed.base || !(g > 0)) return { ...ed, form: { ...ed.form, grams: value } };
    const f = g / ed.base.grams;
    return { ...ed, form: { ...ed.form, grams: value, kcal: String(Math.round(ed.base.kcal * f)), protein: String(round1(ed.base.protein * f)), carbs: String(round1(ed.base.carbs * f)), fat: String(round1(ed.base.fat * f)) } };
  });
  const saveEdit = async e => {
    e.preventDefault();
    if (!editing) return;
    const { entry, form: f } = editing;
    if (entry.pending) { toast("Ten wpis czeka na synchronizację — edytuj go po powrocie online.", { type: "info" }); return; }
    if (!f.name.trim() || f.kcal === "") { toast("Podaj nazwę i kalorie.", { type: "error" }); return; }
    setEditBusy(true);
    try {
      await updateEntry(entry.id, {
        date: dayKey(entry),
        data: { ...entry.data, name: f.name.trim(), grams: num(f.grams), kcal: num(f.kcal), protein: num(f.protein), carbs: num(f.carbs), fat: num(f.fat), meal: f.meal }
      });
      toast(`Zapisano: ${f.name.trim()}`, { type: "success" });
      setEditing(null);
    } catch (err) { reportError(err); }
    finally { setEditBusy(false); }
  };

  const removeFood = async entry => {
    try {
      await deleteEntry(entry.id);
      toast(`Usunięto: ${entry.data?.name}`, {
        type: "info",
        action: { label: "Cofnij", onClick: () => createEntry("food", entry.data, dayKey(entry)).catch(reportError) }
      });
    } catch (err) { reportError(err); }
  };

  const saveToMyProducts = async entry => {
    const d = entry.data || {};
    if (!d.name) return;
    const g = num(d.grams) || 100;
    // Przelicz na 100 g
    const per100 = v => g > 0 ? Math.round((num(v) / g) * 100 * 10) / 10 : num(v);
    const body = {
      name: d.name.trim(),
      kcal_per_100g: Math.min(1000, per100(d.kcal)),
      protein_per_100g: per100(d.protein),
      carbs_per_100g: per100(d.carbs),
      fat_per_100g: per100(d.fat),
      default_portion: Math.min(5000, Math.max(1, Math.round(g))),
      ...(d.ean ? { ean: String(d.ean) } : {})
    };
    try {
      await api("/api/user-foods", { method: "POST", body: JSON.stringify(body) });
      toast(`Zapisano „${d.name}" do moich produktów`, { type: "success" });
      loadLibrary();
    } catch (err) { reportError(err); }
  };

  const kcalTarget = settings.kcalTarget;
  const remaining = kcalTarget - Math.round(totals.kcal);
  const mealLabels = MEAL_CHOICES.map(([m]) => m);
  const groups = [...mealLabels, ...new Set(dayFood.map(e => e.data?.meal).filter(m => m && !mealLabels.includes(m)))];
  const hours = Math.floor((nextMeal?.diff || 0) / 60), mins = (nextMeal?.diff || 0) % 60;

  return (
    <div className="page">
      <div className="page-intro">
        <p className="eyebrow">DZIENNIK ŻYWIENIOWY</p>
        <h1>Co dziś jesz?</h1>
      </div>

      <div className="day-switcher" role="group" aria-label="Wybór dnia">
        <button type="button" className="icon-btn" aria-label="Poprzedni dzień" onClick={() => setDay(d => shiftDate(d, -1))}><ChevronLeft size={20} /></button>
        <button type="button" className="day-label" onClick={() => setDay(today)} title="Wróć do dziś">{relativeDayLabel(day, today)}</button>
        <button type="button" className="icon-btn" aria-label="Następny dzień" onClick={() => setDay(d => shiftDate(d, 1))}><ChevronRight size={20} /></button>
      </div>

      <section className="card food-summary">
        <div className="card-head">
          <div><span className="eyebrow">SPOŻYCIE · {relativeDayLabel(day, today).toUpperCase()}</span><strong className="kcal-big">{Math.round(totals.kcal)} <small>/ {kcalTarget} kcal</small></strong></div>
          <div className={"kcal-left" + (remaining < 0 ? " over" : "")}><b>{Math.abs(remaining)}</b><small>{remaining < 0 ? "kcal ponad cel" : "kcal pozostało"}</small></div>
        </div>
        <div className="progress kcal"><span style={{ width: Math.min(100, (totals.kcal / kcalTarget) * 100) + "%" }} /></div>
        <div className="macro-grid">
          {[["protein", "Białko", totals.p, settings.proteinTarget], ["carbs", "Węglowodany", totals.c, settings.carbsTarget], ["fat", "Tłuszcze", totals.f, settings.fatTarget]].map(([id, label, v, t]) => (
            <div className={`macro macro-${id}`} key={id}>
              <span>{label}</span><b>{Math.round(v)}<small> / {t} g</small></b>
              <div className="progress"><span style={{ width: Math.min(100, (v / t) * 100) + "%" }} /></div>
            </div>
          ))}
        </div>
      </section>

      <div className="food-tabs" role="tablist" aria-label="Sekcje jedzenia">
        {TABS.map(([id, label, Icon]) => (
          <button type="button" role="tab" key={id} aria-selected={tab === id} className={"food-tab" + (tab === id ? " active" : "")} onClick={() => setTab(id)}>
            <Icon size={18} /><span>{label}</span>{id === "log" && dayFood.length > 0 && <em>{dayFood.length}</em>}
          </button>
        ))}
      </div>

      {tab === "log" && day === today && (
        <section className="card meal-schedule">
          <div className="card-head">
            <div><p className="eyebrow">TWÓJ RYTM DNIA</p><h3>Plan posiłków</h3></div>
            <span className="pill"><Bell size={13} /> {settings.remindersEnabled !== false ? "przypomnienia wł." : "przypomnienia wył."}</span>
          </div>
          <div className="next-meal">
            <span className="icon-chip"><Clock3 size={20} /></span>
            <div className="grow">
              <span className="eyebrow">{nextMeal?.tomorrow ? "NASTĘPNY POSIŁEK (JUTRO)" : "KOLEJNY POSIŁEK"}</span>
              <b>{nextMeal ? nextMeal.label : "Ustaw godziny posiłków"}</b>
              <small className="muted">{nextMeal ? `${nextMeal.time} · za ${hours ? hours + " h " : ""}${mins} min` : "Włącz posiłki w ustawieniach"}</small>
            </div>
            <button type="button" className="secondary small" onClick={() => navigate("settings")}>Edytuj</button>
          </div>
          <div className="meal-timeline">
            {settings.meals.filter(m => m.enabled !== false).map(m => {
              const logged = dayFood.some(e => e.data?.meal === m.label);
              return (
                <div className={"timeline-item" + (logged ? " logged" : "")} key={m.id}>
                  <span className="timeline-dot" />
                  <div><b>{m.label}</b><small>{m.time}</small></div>
                  <span className="timeline-status">{logged ? <><CheckCircle2 size={14} /> Zapisano</> : "Plan"}</span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {tab === "add" && <>
      <section className="card">
        <div className="card-head"><div><p className="eyebrow">NOWY WPIS</p><h3>Dodaj do dziennika</h3></div></div>

        <span className="field-label">Do którego posiłku?</span>
        <div className="meal-picker">
          {MEAL_CHOICES.map(([label, icon]) => (
            <button type="button" key={label} className={"meal-chip" + (meal === label ? " active" : "")} onClick={() => setMeal(label)}><span aria-hidden="true">{icon}</span> {label}</button>
          ))}
        </div>

        {recent.length > 0 && (
          <div className="recent-products">
            <span className="field-label"><History size={14} /> Ostatnio dodane</span>
            <div className="chip-scroll">
              {recent.map(r => <button type="button" key={r.name} className="chip" onClick={() => chooseRecent(r)}>{r.name} <small>{Math.round(num(r.kcal))} kcal</small></button>)}
            </div>
          </div>
        )}

        <div className="search-box">
          <div className="search-title"><b><Search size={15} /> Znajdź produkt</b><span>MOJE · PRZEPISY · BAZA · OFF</span></div>
          <div className="search-field">
            <Search size={17} />
            <input type="text" value={query} onChange={e => setQuery(e.target.value)} placeholder="Np. skyr, banan, pierś z kurczaka…" aria-label="Szukaj produktu" enterKeyHint="search" autoComplete="off" onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
            {searching ? <span className="clear-btn icon-btn" aria-hidden="true"><Spinner /></span>
              : query && <button type="button" className="clear-btn icon-btn" aria-label="Wyczyść wyszukiwanie" onClick={() => setQuery("")}><X size={16} /></button>}
          </div>
          <div className="search-tools">
            <button type="button" className="secondary" onClick={() => setScannerOpen(true)}><ScanBarcode size={18} /> Skanuj aparatem</button>
            <button type="button" className={"secondary" + (manualEan ? " active" : "")} onClick={() => setManualEan(v => !v)}><Keyboard size={18} /> Wpisz EAN</button>
          </div>
          <button type="button" className="ghost small add-own-btn" onClick={() => openProductSheet(query.trim())}><Plus size={15} /> Dodaj własny produkt</button>
          {manualEan && (
            <form className="input-row" onSubmit={e => { e.preventDefault(); lookupBarcode(); }}>
              <input inputMode="numeric" autoFocus value={barcode} onChange={e => setBarcode(e.target.value.replace(/\D/g, "").slice(0, 14))} placeholder="Cyfry spod kodu kreskowego (np. 590…)" aria-label="Kod kreskowy EAN" />
              <button className="primary" type="submit" disabled={barcodeBusy || barcode.length < 8}>{barcodeBusy ? <Spinner /> : "Szukaj"}</button>
            </form>
          )}
          {searchMsg && <p className="hint">{searchMsg}</p>}

          {(myMatches.length > 0 || recipeMatches.length > 0 || localResults.length > 0 || results.length > 0) && (
            <div className="results">
              {myMatches.map(p => (
                <div className="result" key={p.id}>
                  <button type="button" className="result-main" onClick={() => pick(p)}>
                    <span className="result-ph own"><Package size={17} /></span>
                    <span className="result-name"><b>{p.name} <span className="tag own">Mój produkt</span></b><small>porcja {p.servingGrams} g · B {round1(p.protein)} · W {round1(p.carbs)} · T {round1(p.fat)} /100 g</small></span>
                    <strong>{p.kcal}<small> kcal</small></strong>
                  </button>
                </div>
              ))}
              {recipeMatches.map(r => (
                <div className="result" key={"r" + r.id}>
                  <button type="button" className="result-main" onClick={() => addRecipeToLog(r)} title="Dodaj 1 porcję do dziennika">
                    <span className="result-ph recipe"><ChefHat size={17} /></span>
                    <span className="result-name"><b>{r.name} <span className="tag recipe">Przepis</span></b><small>1 porcja · B {round1(r.protein_per_serving)} · W {round1(r.carbs_per_serving)} · T {round1(r.fat_per_serving)} · kliknij, aby dodać</small></span>
                    <strong>{Math.round(num(r.kcal_per_serving))}<small> kcal</small></strong>
                  </button>
                </div>
              ))}
              {localResults.length > 0 && <span className="results-group">Baza podstawowa · wartości uśrednione</span>}
              {localResults.map(p => (
                <div className="result" key={p.id}>
                  <button type="button" className="result-main" onClick={() => pick(p)}>
                    <span className="result-ph"><Utensils size={17} /></span>
                    <span className="result-name"><b>{p.name} <span className="tag src">baza podstawowa</span></b><small>{p.servingSize} = {p.servingGrams} g · B {round1(p.protein)} · W {round1(p.carbs)} · T {round1(p.fat)} /100 g</small></span>
                    <strong>{p.kcal}<small> kcal</small></strong>
                  </button>
                  <button type="button" className={"icon-btn fav-btn" + (isFav(p) ? " on" : "")} aria-label={isFav(p) ? "Usuń z ulubionych" : "Dodaj do ulubionych"} onClick={() => toggleFav(p)}><Star size={17} fill={isFav(p) ? "currentColor" : "none"} /></button>
                </div>
              ))}
              {results.length > 0 && <span className="results-group">Z internetu · Open Food Facts i USDA</span>}
              {results.map((p, i) => (
                <div className="result" key={p.barcode || p.name + i}>
                  <button type="button" className="result-main" onClick={() => pick(p)}>
                    {p.image ? <img src={p.image} alt="" loading="lazy" /> : <span className="result-ph"><Utensils size={17} /></span>}
                    <span className="result-name"><b>{p.name} <span className={"tag src" + (p.source === "USDA" ? " usda" : "")}>{p.source === "USDA" ? "USDA" : "Open Food Facts"}</span></b><small>{[p.brand, p.quantity].filter(Boolean).join(" · ") || "na 100 g"} · B {round1(p.protein)} · W {round1(p.carbs)} · T {round1(p.fat)}</small></span>
                    <strong>{p.kcal}<small> kcal</small></strong>
                  </button>
                  <button type="button" className={"icon-btn fav-btn" + (isFav(p) ? " on" : "")} aria-label={isFav(p) ? "Usuń z ulubionych" : "Dodaj do ulubionych"} onClick={() => toggleFav(p)}><Star size={17} fill={isFav(p) ? "currentColor" : "none"} /></button>
                </div>
              ))}
            </div>
          )}

          {notFound && !searching && !myMatches.length && !recipeMatches.length && (
            <div className="not-found">
              <b>{query.trim() ? `Nie znaleziono „${query.trim()}”` : `Brak produktu o kodzie ${barcode} w bazie`}</b>
              <small className="muted">Możesz poprosić AI o oszacowanie wartości albo wpisać je z etykiety.</small>
              <div className="row wrap">
                <button type="button" className="secondary" onClick={() => openProductSheet(query.trim(), query.trim() ? "" : barcode)}><Package size={16} /> Zapisz jako mój produkt</button>
                <button type="button" className="primary" disabled={aiBusy} onClick={() => { if (query.trim()) { setAiText(query.trim()); estimateWithAI(query.trim()); } else { setNotFound(false); setAiMsg("Opisz produkt w polu AI poniżej (np. „baton proteinowy czekoladowy 60 g”) i kliknij „Oszacuj”."); } }}>{aiBusy ? <Spinner /> : <Sparkles size={16} />} Oszacuj przez AI</button>
                <button type="button" className="secondary" onClick={() => { setPicked(null); setPer100(null); setForm({ ...emptyForm, name: query.trim() }); setQuery(""); setNotFound(false); }}><PenLine size={16} /> Dodaj ręcznie</button>
              </div>
            </div>
          )}
          {query.trim().length >= 2 && (results.length > 0 || localResults.length > 0) && !searching && (
            <button type="button" className="ghost small" disabled={aiBusy} onClick={() => { setAiText(query.trim()); estimateWithAI(query.trim()); }}><Sparkles size={14} /> Nie ma tego? Oszacuj „{query.trim()}” przez AI</button>
          )}

          {!query && favorites.length > 0 && !picked && (
            <div className="results">
              <span className="results-group"><Star size={12} /> Ulubione</span>
              {favorites.map(p => (
                <div className="result" key={favKey(p)}>
                  <button type="button" className="result-main" onClick={() => pick(p)}>
                    {p.image ? <img src={p.image} alt="" loading="lazy" /> : <span className="result-ph"><Utensils size={17} /></span>}
                    <span className="result-name"><b>{p.name}</b><small>{p.brand ? p.brand + " · " : ""}B {round1(p.protein)} · W {round1(p.carbs)} · T {round1(p.fat)} /100 g</small></span>
                    <strong>{Math.round(num(p.kcal))}<small> kcal</small></strong>
                  </button>
                  <button type="button" className="icon-btn fav-btn on" aria-label="Usuń z ulubionych" onClick={() => toggleFav(p)}><Star size={17} fill="currentColor" /></button>
                </div>
              ))}
            </div>
          )}
        </div>

        {picked && (
          <div className="picked">
            <div className="picked-head">
              {picked.image ? <img src={picked.image} alt="" /> : <span className="result-ph"><Utensils size={20} /></span>}
              <div className="grow">
                <b>{picked.name}</b>
                <small>{[picked.brand, picked.own ? "mój produkt" : picked.local ? "baza podstawowa" : picked.source === "USDA" ? "USDA" + (picked.barcode ? " · EAN " + picked.barcode : "") : picked.barcode ? "EAN " + picked.barcode : null, `${picked.kcal ?? "?"} kcal / 100 g`].filter(Boolean).join(" · ")}</small>
              </div>
              <button type="button" className={"icon-btn fav-btn" + (isFav(picked) ? " on" : "")} aria-label="Ulubione" onClick={() => toggleFav(picked)}><Star size={17} fill={isFav(picked) ? "currentColor" : "none"} /></button>
              <button type="button" className="icon-btn" aria-label="Wyczyść wybór" onClick={clearPicked}><X size={16} /></button>
            </div>
            <div className="picked-macros">
              <div><b>{form.kcal || 0}</b><span>kcal</span></div>
              <div className="macro-protein"><b>{form.protein || 0}</b><span>białko g</span></div>
              <div className="macro-carbs"><b>{form.carbs || 0}</b><span>węgle g</span></div>
              <div className="macro-fat"><b>{form.fat || 0}</b><span>tłuszcz g</span></div>
            </div>
            <small className="muted">Dla {form.grams || 0} g — zmień ilość poniżej, wartości przeliczą się same.</small>
          </div>
        )}

        <form onSubmit={submit} className="food-form">
          <div className="form-grid">
            <label className="field span-2"><span>Nazwa produktu</span>
              <input required value={form.name} onChange={e => { setField({ name: e.target.value }); setPer100(null); setPicked(null); setAiMsg(""); }} placeholder="Np. owsianka, skyr, banan…" />
            </label>
            <label className="field span-2"><span>Ilość <small>(g / ml)</small></span>
              <input type="number" min="0" inputMode="decimal" value={form.grams} onChange={e => updateGrams(e.target.value)} />
            </label>
          </div>
          <div className="chip-row">
            {picked?.servingGrams > 0 && <button type="button" className={"chip" + (form.grams === String(picked.servingGrams) ? " active" : "")} onClick={() => updateGrams(String(picked.servingGrams))}>{picked.servingSize && !/^\s*[\d.,]+\s*(g|ml)\s*$/i.test(picked.servingSize) ? picked.servingSize : "porcja"} ({picked.servingGrams} g)</button>}
            {["50", "100", "150", "200", "250"].map(v => <button type="button" key={v} className={"chip" + (form.grams === v ? " active" : "")} onClick={() => updateGrams(v)}>{v} g</button>)}
          </div>
          <div className="ai-box">
            <label className="field"><span><Sparkles size={13} /> Opisz posiłek — AI policzy kalorie</span>
              <textarea rows={2} value={aiText} onChange={e => setAiText(e.target.value)} placeholder="Np. 2 jajka sadzone i kromka chleba z masłem" maxLength={300} />
            </label>
            <button type="button" className="secondary full" onClick={() => estimateWithAI(aiText.trim() || form.name)} disabled={aiBusy || !(aiText.trim() || form.name.trim())}>
              {aiBusy ? <Spinner /> : <Sparkles size={16} />} {aiBusy ? "Szacuję wartości…" : "Oszacuj kalorie i makro przez AI"}
            </button>
            {aiMsg && <p className="hint">{aiMsg}</p>}
            {(diagNeeded || diag) && (
              <div className="diag-box">
                <button type="button" className="ghost small" disabled={diagBusy} onClick={runDiagnostics}>{diagBusy ? <Spinner /> : "🔎"} Sprawdź, co nie działa</button>
                {diag?.error && <p className="hint">{diag.error}</p>}
                {diag?.ai && <p className={"diag-line " + (diag.ai.ok ? "ok" : "bad")}>{diag.ai.ok ? "✅" : "❌"} AI: {diag.ai.message}</p>}
                {diag?.food && <p className={"diag-line " + (diag.food.ok ? "ok" : "bad")}>{diag.food.ok ? "✅" : "❌"} Baza produktów: {diag.food.message}</p>}
              </div>
            )}
            {aiResult?.items?.length > 0 && (
              <div className="ai-items">
                {aiResult.items.map((it, i) => <div key={i}><span>{it.name}{it.grams ? ` · ${Math.round(num(it.grams))} g` : ""}</span><b>{Math.round(num(it.kcal))} kcal</b></div>)}
              </div>
            )}
            <small className="muted">Szacunek AI (Abacus.AI) — sprawdź wartości przed zapisaniem. Wyszukiwarka, baza podstawowa i skaner EAN działają bez AI.</small>
          </div>
          <div className="form-grid four">
            <label className="field"><span>Kalorie</span><input required type="number" min="0" inputMode="decimal" value={form.kcal} onChange={e => setField({ kcal: e.target.value })} placeholder="kcal" /></label>
            <label className="field macro-protein"><span>Białko</span><input type="number" min="0" step="0.1" inputMode="decimal" value={form.protein} onChange={e => setField({ protein: e.target.value })} placeholder="g" /></label>
            <label className="field macro-carbs"><span>Węgle</span><input type="number" min="0" step="0.1" inputMode="decimal" value={form.carbs} onChange={e => setField({ carbs: e.target.value })} placeholder="g" /></label>
            <label className="field macro-fat"><span>Tłuszcze</span><input type="number" min="0" step="0.1" inputMode="decimal" value={form.fat} onChange={e => setField({ fat: e.target.value })} placeholder="g" /></label>
          </div>
          <button className="primary full" type="submit" disabled={saving}>{saving ? <Spinner /> : "＋"} Dodaj do: {meal}</button>
        </form>
      </section>

      <section className="card meal-code-card">
        <form className="meal-code-row" onSubmit={checkMealCode}>
          <Ticket size={18} className="muted" />
          <input value={mealCode} maxLength={8} autoCapitalize="characters" autoComplete="off" placeholder="Masz kod posiłku?" aria-label="Kod posiłku" onChange={e => setMealCode(e.target.value.toUpperCase())} />
          <button type="submit" className="secondary small" disabled={mealCodeBusy || mealCode.trim().length < 6}>{mealCodeBusy && !mealPreview ? <Spinner /> : "Sprawdź"}</button>
        </form>
      </section>

      <MealIdea day={day} meal={meal} />
      </>}

      {tab === "log" && <>
      <section className="card">
        <div className="card-head"><div><p className="eyebrow">TWOJE WPISY</p><h3>Posiłki · {relativeDayLabel(day, today)}</h3></div><span className="pill">{pl(dayFood.length, "produkt", "produkty", "produktów")}</span></div>
        {dayFood.length === 0 ? (
          <div className="empty"><span aria-hidden="true">🥗</span><b>Jeszcze nic tu nie ma</b><p className="muted">Dodaj pierwszy produkt, a podsumowanie dnia zaktualizuje się automatycznie.</p><button type="button" className="primary" onClick={() => setTab("add")}><Plus size={16} /> Dodaj posiłek</button></div>
        ) : groups.filter(m => dayFood.some(e => e.data?.meal === m)).map(m => {
          const list = dayFood.filter(e => e.data?.meal === m);
          const sum = k => list.reduce((s, e) => s + num(e.data?.[k]), 0);
          return (
            <div className="meal-card" key={m}>
              <div className="meal-card-head">
                <div className="grow">
                  <b>{MEAL_CHOICES.find(([l]) => l === m)?.[1] || "🍽️"} {m}</b>
                  <small><strong>{Math.round(sum("kcal"))} kcal</strong> · B {Math.round(sum("protein"))} · W {Math.round(sum("carbs"))} · T {Math.round(sum("fat"))}</small>
                </div>
                <button type="button" className={"icon-btn meal-share-btn" + (canShareMeal ? "" : " locked")} aria-label={`Udostępnij ${m}`} title={canShareMeal ? "Udostępnij kodem" : "Funkcja Premium"} onClick={() => shareMeal(m, list)}>
                  {canShareMeal ? <Share2 size={17} /> : <Lock size={16} />}
                </button>
                <button type="button" className="icon-btn" aria-label={`Dodaj do: ${m}`} title="Dodaj produkt" onClick={() => { setMeal(m); setTab("add"); }}><Plus size={18} /></button>
              </div>
              <div className="meal-card-items">
                {list.map(e => (
                  <div className={"meal-row" + (e.pending ? " pending" : "")} key={e.id}>
                    <button type="button" className="meal-row-main" onClick={() => openEdit(e)} aria-label={`Edytuj ${e.data?.name}`}>
                      <span className="meal-row-top"><b>{e.data?.name}</b><strong>{Math.round(num(e.data?.kcal))}<small> kcal</small></strong></span>
                      <small className="meal-row-macros">{num(e.data?.grams) > 0 ? `${num(e.data?.grams)} g · ` : ""}B {round1(e.data?.protein)} · W {round1(e.data?.carbs)} · T {round1(e.data?.fat)}</small>
                    </button>
                    <button type="button" className="icon-btn" title="Zapisz do moich produktów" aria-label={`Zapisz ${e.data?.name} do moich produktów`} onClick={() => saveToMyProducts(e)}><BookmarkPlus size={15} /></button>
                    <button type="button" className="icon-btn" aria-label={`Edytuj ${e.data?.name}`} onClick={() => openEdit(e)}><Pencil size={15} /></button>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </section>

      {dayFood.length > 0 && <button type="button" className="primary full big-add" onClick={() => setTab("add")}><Plus size={18} /> Dodaj kolejny posiłek</button>}
      <WaterCard date={day} />
      </>}

      {tab === "products" && (
        <section className="card">
          <div className="card-head">
            <div><p className="eyebrow">WŁASNA BAZA</p><h3>Moje produkty</h3></div>
            <button type="button" className="primary small" onClick={() => openProductSheet()}><Plus size={16} /> Nowy</button>
          </div>
          {userFoods.length === 0 ? (
            <div className="empty"><span aria-hidden="true">📦</span><b>Brak własnych produktów</b><p className="muted">Zapisz produkty, których nie ma w bazie — pojawią się na górze wyszukiwarki.</p></div>
          ) : (
            <div className="results">
              {userFoods.map(f => (
                <div className="result" key={f.id}>
                  <button type="button" className="result-main" onClick={() => { pick(userFoodToProduct(f)); setTab("add"); }} title="Użyj w nowym wpisie">
                    <span className="result-ph own"><Package size={17} /></span>
                    <span className="result-name"><b>{f.name}</b><small>porcja {f.default_portion} g · B {round1(f.protein_per_100g)} · W {round1(f.carbs_per_100g)} · T {round1(f.fat_per_100g)} /100 g</small></span>
                    <strong>{Math.round(num(f.kcal_per_100g))}<small> kcal</small></strong>
                  </button>
                  <button type="button" className="icon-btn danger" aria-label={`Usuń ${f.name}`} onClick={() => deleteProduct(f)}><Trash2 size={16} /></button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === "recipes" && (
        <section className="card">
          <div className="card-head">
            <div><p className="eyebrow">KUCHNIA</p><h3>Moje przepisy</h3></div>
            <button type="button" className="primary small" onClick={() => openRecipeSheet()}><Plus size={16} /> Nowy</button>
          </div>
          <span className="field-label">Dodawaj do posiłku:</span>
          <div className="meal-picker">
            {MEAL_CHOICES.map(([label, icon]) => (
              <button type="button" key={label} className={"meal-chip" + (meal === label ? " active" : "")} onClick={() => setMeal(label)}><span aria-hidden="true">{icon}</span> {label}</button>
            ))}
          </div>
          {recipes.length === 0 ? (
            <div className="empty"><span aria-hidden="true">👨‍🍳</span><b>Brak przepisów</b><p className="muted">Zapisz ulubione dania z makro na porcję i dodawaj je jednym kliknięciem.</p></div>
          ) : (
            <div className="recipe-grid">
              {recipes.map(r => (
                <article className="recipe-card" key={r.id}>
                  <div className="recipe-head">
                    <div className="grow"><b>{r.name}</b><small className="muted">{pl(r.servings || 1, "porcja", "porcje", "porcji")} · {Math.round(num(r.kcal_per_serving))} kcal / porcję</small></div>
                    <button type="button" className="icon-btn" aria-label={`Edytuj ${r.name}`} onClick={() => openRecipeSheet(r)}><Pencil size={16} /></button>
                    <button type="button" className="icon-btn danger" aria-label={`Usuń ${r.name}`} onClick={() => deleteRecipe(r)}><Trash2 size={16} /></button>
                  </div>
                  <div className="recipe-macros"><span className="macro-protein">B {round1(r.protein_per_serving)} g</span><span className="macro-carbs">W {round1(r.carbs_per_serving)} g</span><span className="macro-fat">T {round1(r.fat_per_serving)} g</span></div>
                  {r.description && <p className="muted recipe-desc">{r.description}</p>}
                  {r.ingredients?.length > 0 && (
                    <details className="recipe-ingr"><summary><ListChecks size={14} /> Składniki ({r.ingredients.length})</summary>
                      <ul>{r.ingredients.map((i, k) => <li key={k}>{[i.amount, i.unit, i.name].filter(Boolean).join(" ")}</li>)}</ul>
                    </details>
                  )}
                  <button type="button" className="primary full" onClick={() => addRecipeToLog(r)}><Plus size={16} /> Dodaj do dziennika · {meal}</button>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <ShareCodeSheet open={Boolean(mealShare)} onClose={() => setMealShare(null)} {...(mealShare || {})} />

      <BottomSheet open={Boolean(mealPreview)} onClose={() => setMealPreview(null)} title="Posiłek z kodu">
        {mealPreview && (() => {
          const items = Array.isArray(mealPreview.payload?.items) ? mealPreview.payload.items : [];
          const total = items.reduce((s, i) => s + num(i.kcal), 0);
          return (
            <div className="lib-form">
              <div className="meal-card-head"><div className="grow"><b>{mealPreview.payload?.name || "Posiłek"}</b><small className="muted">{mealPreview.creator ? `od ${mealPreview.creator} · ` : ""}{pl(items.length, "pozycja", "pozycje", "pozycji")} · <strong>{Math.round(total)} kcal</strong></small></div></div>
              <div className="meal-card-items">
                {items.map((i, k) => (
                  <div className="meal-row" key={k}><div className="meal-row-main"><span className="meal-row-top"><b>{i.name}</b><strong>{Math.round(num(i.kcal))}<small> kcal</small></strong></span><small className="meal-row-macros">{num(i.grams) > 0 ? `${num(i.grams)} g · ` : ""}B {round1(i.protein)} · W {round1(i.carbs)} · T {round1(i.fat)}</small></div></div>
                ))}
              </div>
              <span className="field-label">Dodaj do posiłku ({relativeDayLabel(day, today)}):</span>
              <div className="meal-picker">
                {MEAL_CHOICES.map(([label, icon]) => (
                  <button type="button" key={label} className={"meal-chip" + (meal === label ? " active" : "")} onClick={() => setMeal(label)}><span aria-hidden="true">{icon}</span> {label}</button>
                ))}
              </div>
              <button type="button" className="primary full" disabled={mealCodeBusy || !items.length} onClick={redeemMeal}>{mealCodeBusy ? <Spinner /> : <Plus size={16} />} Dodaj do dziennika · {meal}</button>
            </div>
          );
        })()}
      </BottomSheet>

      <BottomSheet open={Boolean(editing)} onClose={() => setEditing(null)} title="Edytuj wpis">
        {editing && (
          <form className="lib-form" onSubmit={saveEdit}>
            <label className="field"><span>Nazwa</span><input required value={editing.form.name} onChange={e => setEdit({ name: e.target.value })} maxLength={160} /></label>
            <label className="field"><span>Ilość <small>(g / ml){editing.base ? " — makro przeliczy się samo" : ""}</small></span><input type="text" inputMode="decimal" value={editing.form.grams} onChange={e => editGrams(e.target.value)} /></label>
            <div className="form-grid four">
              {[["kcal", "Kcal", ""], ["protein", "Białko", "macro-protein"], ["carbs", "Węgle", "macro-carbs"], ["fat", "Tłuszcz", "macro-fat"]].map(([k, label, cls]) => (
                <label className={"field " + cls} key={k}><span>{label}</span><input type="text" inputMode="decimal" required={k === "kcal"} value={editing.form[k]} onChange={e => setEdit({ [k]: e.target.value })} /></label>
              ))}
            </div>
            <span className="field-label">Posiłek</span>
            <div className="meal-picker">
              {[...new Set([...MEAL_CHOICES.map(([l]) => l), editing.form.meal].filter(Boolean))].map(label => (
                <button type="button" key={label} className={"meal-chip" + (editing.form.meal === label ? " active" : "")} onClick={() => setEdit({ meal: label })}><span aria-hidden="true">{MEAL_CHOICES.find(([l]) => l === label)?.[1] || "🍽️"}</span> {label}</button>
              ))}
            </div>
            <button type="submit" className="primary full" disabled={editBusy}>{editBusy ? <Spinner /> : "Zapisz zmiany"}</button>
            <button type="button" className="secondary full danger-text" disabled={editBusy} onClick={() => { const en = editing.entry; setEditing(null); removeFood(en); }}><Trash2 size={16} /> Usuń wpis</button>
          </form>
        )}
      </BottomSheet>

      <BottomSheet open={productSheet} onClose={() => setProductSheet(false)} title="Nowy własny produkt">
        <form onSubmit={saveProduct} className="lib-form">
          <label className="field"><span>Nazwa</span><input required value={productForm.name} onChange={e => setProductForm(f => ({ ...f, name: e.target.value }))} placeholder="Np. Owsianka mamy" maxLength={160} /></label>
          <div className="form-grid four">
            {[["kcal", "Kcal / 100 g", ""], ["protein", "Białko", "macro-protein"], ["carbs", "Węgle", "macro-carbs"], ["fat", "Tłuszcz", "macro-fat"]].map(([k, label, cls]) => (
              <label className={"field " + cls} key={k}><span>{label}</span><input type="text" inputMode="decimal" required={k === "kcal"} value={productForm[k]} onChange={e => setProductForm(f => ({ ...f, [k]: e.target.value }))} placeholder={k === "kcal" ? "kcal" : "g"} /></label>
            ))}
          </div>
          <label className="field"><span>Domyślna porcja <small>(g)</small></span><input type="text" inputMode="numeric" value={productForm.portion} onChange={e => setProductForm(f => ({ ...f, portion: e.target.value }))} /></label>
          <small className="muted">Wartości podaj na 100 g (jak na etykiecie).</small>
          <button type="submit" className="primary full" disabled={libBusy}>{libBusy ? <Spinner /> : "Zapisz produkt"}</button>
        </form>
      </BottomSheet>

      <BottomSheet open={recipeSheet} onClose={() => setRecipeSheet(false)} title={recipeEdit ? "Edytuj przepis" : "Nowy przepis"}>
        <form onSubmit={saveRecipe} className="lib-form">
          <label className="field"><span>Nazwa</span><input required value={recipeForm.name} onChange={e => setRecipeForm(f => ({ ...f, name: e.target.value }))} placeholder="Np. Domowa pizza Margherita" maxLength={160} /></label>
          <label className="field"><span>Opis</span><textarea rows={2} value={recipeForm.description} onChange={e => setRecipeForm(f => ({ ...f, description: e.target.value }))} maxLength={2000} placeholder="Opcjonalnie" /></label>
          <label className="field"><span>Liczba porcji</span><input type="text" inputMode="numeric" value={recipeForm.servings} onChange={e => setRecipeForm(f => ({ ...f, servings: e.target.value }))} /></label>
          <span className="field-label">Makro na 1 porcję</span>
          <div className="form-grid four">
            {[["kcal", "Kcal", ""], ["protein", "Białko", "macro-protein"], ["carbs", "Węgle", "macro-carbs"], ["fat", "Tłuszcz", "macro-fat"]].map(([k, label, cls]) => (
              <label className={"field " + cls} key={k}><span>{label}</span><input type="text" inputMode="decimal" required={k === "kcal"} value={recipeForm[k]} onChange={e => setRecipeForm(f => ({ ...f, [k]: e.target.value }))} placeholder={k === "kcal" ? "kcal" : "g"} /></label>
            ))}
          </div>
          <label className="field"><span>Składniki <small>(jeden w linii, opcjonalnie)</small></span><textarea rows={4} value={recipeForm.ingredients} onChange={e => setRecipeForm(f => ({ ...f, ingredients: e.target.value }))} placeholder={"250 g mąki\n200 ml passaty\n125 g mozzarelli"} /></label>
          <button type="submit" className="primary full" disabled={libBusy}>{libBusy ? <Spinner /> : "Zapisz przepis"}</button>
        </form>
      </BottomSheet>

      {scannerOpen && (
        <Scanner
          onDetected={code => { setScannerOpen(false); lookupBarcode(code); }}
          onError={msg => { setScannerOpen(false); setSearchMsg(msg); toast(msg, { type: "error" }); }}
          onClose={() => setScannerOpen(false)}
          onManual={() => { setScannerOpen(false); setManualEan(true); }}
        />
      )}
    </div>
  );
}
