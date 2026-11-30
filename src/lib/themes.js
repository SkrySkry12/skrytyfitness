/** Central theme list: id, label, background (meta theme-color), accent colours (swatch), premium flag. */
export const THEMES = [
  { id: "blue", label: "Niebieski", bg: "#0a0f1e", a1: "#3b82f6", a2: "#6366f1", premium: false },
  { id: "pink", label: "Różowy", bg: "#0f0a0d", a1: "#ec4899", a2: "#db2777", premium: false },
  { id: "green", label: "Czarno-zielony", bg: "#060d09", a1: "#22c55e", a2: "#16a34a", premium: true },
  { id: "red", label: "Czerwony", bg: "#100708", a1: "#ef4444", a2: "#dc2626", premium: true },
  { id: "purple", label: "Fioletowy", bg: "#0b0814", a1: "#a855f7", a2: "#7c3aed", premium: true },
  { id: "orange", label: "Pomarańczowy", bg: "#100a05", a1: "#f97316", a2: "#ea580c", premium: true },
  { id: "teal", label: "Morski", bg: "#051010", a1: "#14b8a6", a2: "#0891b2", premium: true },
  { id: "gold", label: "Złoty", bg: "#0e0c05", a1: "#eab308", a2: "#d97706", premium: true },
  { id: "graphite", label: "Grafitowy", bg: "#050505", a1: "#a1a1aa", a2: "#71717a", premium: true }
];
export const THEME_IDS = THEMES.map(t => t.id);
export const DEFAULT_THEME = "blue";
export const themeById = id => THEMES.find(t => t.id === id) || THEMES[0];
export const isKnownTheme = id => THEME_IDS.includes(id);
export const isPremiumTheme = id => Boolean(THEMES.find(t => t.id === id)?.premium);
export const canUseTheme = (user, id) => !isPremiumTheme(id) || user?.role === "admin" || Boolean(user?.premium_themes);
