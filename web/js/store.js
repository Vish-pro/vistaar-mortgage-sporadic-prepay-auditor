// Loans kept in this browser (localStorage), several at once. Falls back to memory when storage is blocked.
export const KEY = "vistaar.home-loan-planner.v1";

export function openStorage(win) {
  try { const s = win.localStorage; const k = KEY + ".t"; s.setItem(k, "1"); s.removeItem(k); return { s, ok: true }; }
  catch { const m = new Map(); return { s: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }, ok: false }; }
}

export class LoanStore {
  constructor(storage) { this.s = storage; }
  data() {
    try {
      const v = JSON.parse(this.s.getItem(KEY) || "{}");
      if (!v || typeof v !== "object" || Array.isArray(v)) return { loans: {}, current: null };
      if (!v.loans || typeof v.loans !== "object" || Array.isArray(v.loans)) v.loans = {};
      return v;
    } catch { return { loans: {}, current: null }; }
  }
  write(d) {
    try { this.s.setItem(KEY, JSON.stringify(d)); }
    catch { throw new Error("This browser's storage is full. Download your loans as Excel files and delete old ones."); }
  }
  list() {
    return Object.entries(this.data().loans).map(([id, l]) => ({ id, name: String(l.name || "Loan"), saved: l.saved || "" }))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }
  get(id) {
    const l = this.data().loans[id];
    if (!l) return null;
    return { name: String(l.name || "Loan"), loan: { ...l.loan }, events: Array.isArray(l.events) ? l.events.map((e) => ({ ...e })) : [], refi: l.refi ? { ...l.refi } : null };
  }
  put(id, st) {
    const d = this.data();
    d.loans[id] = { name: st.name, loan: st.loan, events: st.events, refi: st.refi, saved: new Date().toISOString() };
    d.current = id;
    this.write(d);
  }
  remove(id) { const d = this.data(); delete d.loans[id]; if (d.current === id) d.current = null; this.write(d); }
  current() { const d = this.data(); return d.current && d.loans[d.current] ? d.current : null; }
  setCurrent(id) { const d = this.data(); d.current = id; this.write(d); }
  newId() { return "l" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
}
