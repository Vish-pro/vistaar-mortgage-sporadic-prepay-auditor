// Shared helpers for Vistaar web tools. Builds DOM nodes directly (no innerHTML) so file
// contents can never run as code in the page.
const K = {};


K.el = function (tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
        else if (k === "dataset") Object.assign(n.dataset, v);
        else n.setAttribute(k, v === true ? "" : String(v));
      }
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      n.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return n;
  };
K.$ = (s, root) => (root || document).querySelector(s);
K.$$ = (s, root) => Array.from((root || document).querySelectorAll(s));
K.clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); return n; };

K.api = null; // set by app.js to the in-browser api
K.toast = function (msg, kind) {
    const box = K.$("#toast");
    const t = K.el("div", { class: "t " + (kind || ""), role: "status", text: msg });
    box.append(t);
    setTimeout(() => t.remove(), kind === "bad" ? 9000 : 4500);
  };

K.busy = async function (label, fn) {
    const b = K.el("div", { class: "busy", text: (label || "Working") + " …" });
    document.body.append(b);
    try { return await fn(); }
    catch (e) { K.toast(e.message || String(e), "bad"); return undefined; }
    finally { b.remove(); }
  };

K.download = function (blob, name) {
    const url = URL.createObjectURL(blob);
    const a = K.el("a", { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

K.money = function (v, cur) {
    if (v === null || v === undefined || v === "") return "";
    const n = Number(v);
    if (!isFinite(n)) return String(v);
    const s = n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return cur ? cur + " " + s : s;
  };

  // columns: [{key, label, num, mono, render(row) -> Node|string}]
K.table = function (columns, rows, emptyText) {
    if (!rows || !rows.length) return K.el("div", { class: "empty", text: emptyText || "Nothing here." });
    const thead = K.el("thead", null, K.el("tr", null, columns.map((c) => K.el("th", { class: c.num ? "num" : null, text: c.label }))));
    const tbody = K.el("tbody");
    for (const r of rows) {
      tbody.append(K.el("tr", null, columns.map((c) => {
        const v = c.render ? c.render(r) : r[c.key];
        return K.el("td", { class: c.num ? "num" : c.mono ? "mono" : null }, v === null || v === undefined ? "" : v);
      })));
    }
    return K.el("div", { class: "table-wrap" }, K.el("table", null, thead, tbody));
  };

K.pill = (text, kind) => K.el("span", { class: "pill " + (kind || "muted"), text });

K.copy = async function (text) {
    try { await navigator.clipboard.writeText(text); K.toast("Copied.", "ok"); }
    catch (e) {
      const ta = K.el("textarea", { class: "offscreen", "aria-hidden": "true" }); ta.value = text; document.body.append(ta); ta.select();
      try { document.execCommand("copy"); K.toast("Copied.", "ok"); } catch (e2) { K.toast("Couldn't copy. Select the text and copy it yourself.", "bad"); }
      ta.remove();
    }
  };

K.dropzone = function (zone, onFiles) {
    const input = K.$("input[type=file]", zone);
    const list = K.$(".files", zone);
    const show = (files) => { if (list) list.textContent = files.length ? Array.from(files).map((f) => f.name).join(", ") : ""; };
    input.addEventListener("change", () => { show(input.files); onFiles && onFiles(input.files); });
    ["dragenter", "dragover"].forEach((e) => zone.addEventListener(e, () => zone.classList.add("over")));
    ["dragleave", "drop"].forEach((e) => zone.addEventListener(e, () => zone.classList.remove("over")));
    return { files: () => input.files, reset: () => { input.value = ""; show([]); } };
  };

K.tabs = function (container, tabs, onSelect) {
    // tabs: [{id, label, count}]
    K.clear(container);
    let current = tabs[0] && tabs[0].id;
    const buttons = tabs.map((t) => {
      const b = K.el("button", { type: "button", role: "tab", "aria-selected": t.id === current ? "true" : "false" },
        t.label, t.count !== undefined ? K.el("span", { class: "count", text: "(" + t.count + ")" }) : null);
      b.addEventListener("click", () => {
        buttons.forEach((x) => x.setAttribute("aria-selected", "false"));
        b.setAttribute("aria-selected", "true"); current = t.id; onSelect(t.id);
      });
      return b;
    });
    container.append(...buttons);
    if (current) onSelect(current);
  };


export default K;
