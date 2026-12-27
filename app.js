(function () {
  "use strict";

  const STORAGE_KEY_TABLE = "dominion_seged_table_v1";
  const STORAGE_KEY_PREFS = "dominion_seged_prefs_v1";

  const CAT_LABELS = {
    CARD: "Királyságkártya (CARD)",
    BASE: "Alap piactér (BASE)",
    EVT: "Esemény (EVT)",
    LND: "Mérföldkő (LND)",
    WAY: "Út (WAY)",
    PRO: "Projekt (PRO)",
    ALY: "Szövetséges (ALY)",
    TRT: "Vonás (TRT)",
    PPH: "Jóslat (PPH)",
    NON: "Különleges / nem piactéri (NON)",
  };

  const TABLE_GROUP_ORDER = [
    "CARD",
    "EVT",
    "LND",
    "WAY",
    "PRO",
    "ALY",
    "TRT",
    "PPH",
    "NON",
    "BASE",
  ];

  const TABLE_GROUP_TITLES = {
    CARD: "Királyságkártyák",
    EVT: "Események (Events)",
    LND: "Mérföldkövek (Landmarks)",
    WAY: "Utak (Ways)",
    PRO: "Projektek (Projects)",
    ALY: "Szövetségesek (Allies)",
    TRT: "Vonások (Traits)",
    PPH: "Jóslatok (Prophecies)",
    NON: "Kapcsolódó / nem piactéri lapok",
    BASE: "Hozzáadott alap lapok",
  };

  let allCards = [];
  let cardMap = new Map();
  let selectedIds = [];
  let activeView = "table";
  let currentModalId = null;
  let deferredInstallPrompt = null;
  let toastTimer = null;

  let prefs = {
    theme: "auto",
    showEn: false,
    showStatus: false,
  };

  const $ = (id) => document.getElementById(id);

  function loadStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* ignore private-mode storage limits */
    }
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeText(str) {
    return String(str ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function formatCost(cost) {
    const raw = String(cost ?? "").trim();
    if (!raw) return "–";
    return /^\d+$/.test(raw) ? `$${raw}` : raw;
  }

  function costSortValue(cost) {
    const raw = String(cost ?? "").trim();
    const m = raw.match(/\d+/);
    return m ? parseInt(m[0], 10) : 99;
  }

  function getCardTone(card) {
    const t = `${card.types_en || ""} ${card.cat_id || ""}`.toLowerCase();
    if (card.cat_id && card.cat_id !== "CARD" && card.cat_id !== "BASE") return "event";
    if (t.includes("attack")) return "attack";
    if (t.includes("reaction")) return "reaction";
    if (t.includes("curse")) return "curse";
    if (t.includes("victory")) return "victory";
    if (t.includes("treasure")) return "treasure";
    return "action";
  }

  function formatDescriptionHtml(text) {
    const lines = String(text ?? "").split("\n");
    return lines
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return "";
        if (/^-{3,}$/.test(trimmed)) return "<hr />";
        return `<p>${escapeHtml(trimmed)}</p>`;
      })
      .join("");
  }

  // Rekurzív kapcsolódólánc-gyűjtés (mélységi bejárással és körhivatkozás-védelemmel)
  function collectRelatedChain(startId) {
    const visited = new Set([String(startId).toUpperCase()]);
    const result = [];

    function walk(parentCard, depth) {
      if (!parentCard || !Array.isArray(parentCard.related_ids)) return;
      for (const rawRef of parentCard.related_ids) {
        const refId = String(rawRef).trim().toUpperCase();
        if (!refId || visited.has(refId)) continue;
        visited.add(refId);
        const refCard = cardMap.get(refId) || null;
        result.push({
          id: refId,
          depth,
          parentName: parentCard.name_en,
          card: refCard,
        });
        if (refCard) {
          walk(refCard, depth + 1);
        }
      }
    }

    walk(cardMap.get(String(startId).toUpperCase()), 1);
    return result;
  }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  function applyTheme() {
    if (prefs.theme === "light" || prefs.theme === "dark") {
      document.documentElement.setAttribute("data-theme", prefs.theme);
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      const prefersDark =
        prefs.theme === "dark" ||
        (prefs.theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      meta.setAttribute("content", prefersDark ? "#0f172a" : "#1e3a5f");
    }
  }

  function updateNetworkIndicator() {
    const dot = $("net-dot");
    const online = navigator.onLine;
    dot.classList.toggle("offline", !online);
    dot.title = online ? "Online" : "Offline – gyorsítótárból fut";
    dot.setAttribute("aria-label", online ? "Online" : "Offline");
  }

  function getShareUrl() {
    const base = window.location.origin + window.location.pathname;
    if (selectedIds.length === 0) return base;
    return `${base}?k=${selectedIds.map((id) => encodeURIComponent(id)).join(",")}`;
  }

  function syncUrlAndStorage() {
    saveStorage(STORAGE_KEY_TABLE, selectedIds);
    try {
      const url = getShareUrl();
      window.history.replaceState(null, "", url);
    } catch {
      /* ignore restricted history contexts */
    }
  }

  function switchView(view) {
    activeView = view;
    $("view-table").classList.toggle("active", view === "table");
    $("view-catalog").classList.toggle("active", view === "catalog");
    $("nav-table").classList.toggle("active", view === "table");
    $("nav-catalog").classList.toggle("active", view === "catalog");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function toggleCardSelection(id) {
    const idx = selectedIds.indexOf(id);
    const card = cardMap.get(id);
    if (idx >= 0) {
      selectedIds.splice(idx, 1);
      if (card) showToast(`Eltávolítva: ${card.name_en}`);
    } else {
      selectedIds.push(id);
      if (card) showToast(`Hozzáadva: ${card.name_en}`);
    }
    syncUrlAndStorage();
    renderTable();
    renderCatalog();
    if (currentModalId === id) updateModalToggleBtn(card);
  }

  function sortCards(list) {
    return [...list].sort((a, b) => {
      const cd = costSortValue(a.cost) - costSortValue(b.cost);
      if (cd !== 0) return cd;
      return a.name_en.localeCompare(b.name_en, "en");
    });
  }

  function statusTagHtml(card) {
    if (!prefs.showStatus || !card.status) return "";
    const low = card.status.toLowerCase();
    let cls = "mini-tag";
    if (low === "ellenőrizve") cls += " status-ok";
    else if (low === "javítandó") cls += " status-fix";
    else cls += " status-draft";
    return `<span class="${cls}">${escapeHtml(card.status)}</span>`;
  }

  function createCardRowElement(card, mode) {
    const row = document.createElement("div");
    row.className = "card-row";
    row.dataset.tone = getCardTone(card);

    const isSelected = selectedIds.includes(card.id);
    const typeText = card.types_hu || card.types_en || card.cat_id;
    const chainCount = collectRelatedChain(card.id).length;
    const relatedTag =
      chainCount > 0
        ? `<span class="mini-tag related-tag">🔗 +${chainCount} kapcs.</span>`
        : "";

    row.innerHTML = `
      <button type="button" class="card-main-btn">
        <span class="cost-pill">${escapeHtml(formatCost(card.cost))}</span>
        <span class="card-titles">
          <div class="card-title-en">${escapeHtml(card.name_en)}</div>
          <div class="card-title-hu">${escapeHtml(card.name_hu)}</div>
          <div class="card-sub-meta">
            <span class="mini-tag">${escapeHtml(card.exp_id)}</span>
            <span class="mini-tag">${escapeHtml(typeText)}</span>
            ${relatedTag}
            ${statusTagHtml(card)}
          </div>
        </span>
      </button>
      <button type="button" class="card-toggle-btn ${mode === "table" ? "remove" : isSelected ? "selected" : ""}"
        aria-label="${mode === "table" || isSelected ? "Eltávolítás" : "Hozzáadás"}">
        ${mode === "table" ? "✕" : isSelected ? "✓" : "+"}
      </button>
    `;

    row.querySelector(".card-main-btn").addEventListener("click", () => openCardModal(card.id));
    row.querySelector(".card-toggle-btn").addEventListener("click", () => toggleCardSelection(card.id));
    return row;
  }

  function renderTable() {
    const listEl = $("table-list");
    const emptyEl = $("table-empty");
    const badgeEl = $("nav-badge");
    const summaryEl = $("table-summary");

    const cards = sortCards(selectedIds.map((id) => cardMap.get(id)).filter(Boolean));
    listEl.innerHTML = "";

    badgeEl.textContent = String(cards.length);
    badgeEl.classList.toggle("hidden", cards.length === 0);

    const hasCards = cards.length > 0;
    emptyEl.classList.toggle("hidden", hasCards);
    $("btn-share-qr").disabled = !hasCards;
    $("btn-copy-link").disabled = !hasCards;
    $("btn-clear-table").disabled = !hasCards;

    if (hasCards) {
      const exps = [...new Set(cards.map((c) => c.exp_id))].join(", ");
      summaryEl.textContent = `${cards.length} lap az asztalon · ${exps}`;

      // Csoportosítás típusazonosító (cat_id) alapján
      const grouped = new Map();
      for (const c of cards) {
        const key = String(c.cat_id || "CARD").toUpperCase();
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(c);
      }

      const presentCats = [...grouped.keys()].sort((a, b) => {
        const ia = TABLE_GROUP_ORDER.indexOf(a);
        const ib = TABLE_GROUP_ORDER.indexOf(b);
        const ra = ia === -1 ? TABLE_GROUP_ORDER.indexOf("BASE") - 0.5 : ia;
        const rb = ib === -1 ? TABLE_GROUP_ORDER.indexOf("BASE") - 0.5 : ib;
        return ra - rb || a.localeCompare(b);
      });

      const showHeaders = presentCats.length > 1 || presentCats[0] !== "CARD";

      for (const cat of presentCats) {
        const groupCards = grouped.get(cat);
        const groupEl = document.createElement("div");
        groupEl.className = "table-group";

        if (showHeaders) {
          const title = document.createElement("h3");
          title.className = "table-group-title";
          title.textContent = `${TABLE_GROUP_TITLES[cat] || CAT_LABELS[cat] || cat} (${groupCards.length})`;
          groupEl.appendChild(title);
        }

        const innerList = document.createElement("div");
        innerList.className = "card-list";
        for (const c of groupCards) innerList.appendChild(createCardRowElement(c, "table"));
        groupEl.appendChild(innerList);
        listEl.appendChild(groupEl);
      }
    } else {
      summaryEl.textContent = "";
    }

    // Alap piactér (BASE) gyorsgombok
    const baseCards = sortCards(allCards.filter((c) => c.cat_id === "BASE"));
    const basePanel = $("base-supply-panel");
    const baseList = $("base-list");
    baseList.innerHTML = "";
    basePanel.classList.toggle("hidden", baseCards.length === 0);
    $("base-count").textContent = String(baseCards.length);
    for (const bc of baseCards) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip-btn";
      btn.textContent = `${bc.name_en} (${bc.name_hu})`;
      btn.addEventListener("click", () => openCardModal(bc.id));
      baseList.appendChild(btn);
    }
  }

  function populateFilters() {
    const expSel = $("filter-exp");
    const catSel = $("filter-cat");
    const costSel = $("filter-cost");

    const prevExp = expSel.value;
    const prevCat = catSel.value;
    const prevCost = costSel.value;

    const exps = [...new Set(allCards.map((c) => c.exp_id))].sort();
    const cats = [...new Set(allCards.map((c) => c.cat_id))].sort();
    const costs = [...new Set(allCards.map((c) => String(c.cost ?? "").trim()).filter(Boolean))].sort(
      (a, b) => costSortValue(a) - costSortValue(b) || a.localeCompare(b)
    );

    expSel.innerHTML = `<option value="">Minden kiegészítő</option>` +
      exps.map((e) => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join("");
    catSel.innerHTML = `<option value="">Minden típus</option>` +
      cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(CAT_LABELS[c] || c)}</option>`).join("");
    costSel.innerHTML = `<option value="">Minden költség</option>` +
      costs.map((co) => `<option value="${escapeHtml(co)}">${escapeHtml(formatCost(co))}</option>`).join("");

    if (exps.includes(prevExp)) expSel.value = prevExp;
    if (cats.includes(prevCat)) catSel.value = prevCat;
    if (costs.includes(prevCost)) costSel.value = prevCost;
  }

  function getFilteredCatalogCards() {
    const q = normalizeText($("search-input").value.trim());
    const exp = $("filter-exp").value;
    const cat = $("filter-cat").value;
    const cost = $("filter-cost").value;

    return sortCards(
      allCards.filter((c) => {
        if (exp && c.exp_id !== exp) return false;
        if (cat && c.cat_id !== cat) return false;
        if (cost && String(c.cost ?? "").trim() !== cost) return false;
        if (q) {
          const haystack = normalizeText(
            `${c.name_en} ${c.name_hu} ${c.desc_en} ${c.desc_hu} ${c.types_en} ${c.types_hu} ${c.id}`
          );
          if (!haystack.includes(q)) return false;
        }
        return true;
      })
    );
  }

  function renderCatalog() {
    const listEl = $("catalog-list");
    const emptyEl = $("catalog-empty");
    const metaEl = $("catalog-meta");
    const q = $("search-input").value.trim();

    $("btn-clear-search").classList.toggle("hidden", !q);
    const filtered = getFilteredCatalogCards();
    metaEl.textContent = `${filtered.length} / ${allCards.length} lap`;
    listEl.innerHTML = "";
    emptyEl.classList.toggle("hidden", filtered.length > 0);
    for (const c of filtered) listEl.appendChild(createCardRowElement(c, "catalog"));
  }

  function updateModalToggleBtn(card) {
    const btn = $("btn-modal-toggle");
    if (!card) return;
    const isSel = selectedIds.includes(card.id);
    btn.textContent = isSel ? "Eltávolítás az asztalról" : "Hozzáadás az asztalhoz";
    btn.classList.toggle("btn-primary", !isSel);
  }

  function renderRelatedCardElement(entry) {
    const { id: refId, depth, parentName, card: refCard } = entry;
    const wrapper = document.createElement("div");
    const indentPx = Math.min(depth - 1, 4) * 14;
    wrapper.className = `related-card${depth > 1 ? " is-nested" : ""}`;
    wrapper.style.marginLeft = `${indentPx}px`;

    const relationLabel =
      depth === 1 ? "Közvetlenül kapcsolódik" : `↳ ${parentName} után`;

    if (!refCard) {
      wrapper.classList.add("is-missing");
      wrapper.innerHTML = `
        <div class="related-card-relation">${escapeHtml(relationLabel)}</div>
        <div class="related-card-missing">${escapeHtml(refId)} (még nincs az adatbázisban)</div>
      `;
      return wrapper;
    }

    wrapper.dataset.tone = getCardTone(refCard);
    const inList = selectedIds.includes(refCard.id);
    const typeText = refCard.types_hu || refCard.types_en || refCard.cat_id;

    wrapper.innerHTML = `
      <div class="related-card-relation">${escapeHtml(relationLabel)}</div>
      <div class="related-card-head">
        <span class="cost-pill cost-pill-sm">${escapeHtml(formatCost(refCard.cost))}</span>
        <div class="related-card-titles">
          <div class="related-card-name-en">${escapeHtml(refCard.name_en)}</div>
          <div class="related-card-name-hu">${escapeHtml(refCard.name_hu)}</div>
        </div>
        <span class="mini-tag">${escapeHtml(typeText)}</span>
      </div>
      <div class="related-card-desc">${formatDescriptionHtml(refCard.desc_hu)}</div>
      <details class="related-en-details"${prefs.showEn ? " open" : ""}>
        <summary>Angol eredeti</summary>
        <div class="card-desc card-desc-en">${formatDescriptionHtml(refCard.desc_en)}</div>
      </details>
      <div class="related-card-actions">
        <button type="button" class="btn btn-sm btn-open-ref">Megnyitás</button>
        <button type="button" class="btn btn-sm btn-toggle-ref">${inList ? "✓ Asztalon" : "+ Asztalra"}</button>
      </div>
    `;

    wrapper.querySelector(".btn-open-ref").addEventListener("click", () => openCardModal(refCard.id));
    const toggleBtn = wrapper.querySelector(".btn-toggle-ref");
    toggleBtn.addEventListener("click", () => {
      toggleCardSelection(refCard.id);
      const nowIn = selectedIds.includes(refCard.id);
      toggleBtn.textContent = nowIn ? "✓ Asztalon" : "+ Asztalra";
    });
    return wrapper;
  }

  function openCardModal(id) {
    const card = cardMap.get(id);
    if (!card) return;
    currentModalId = id;

    $("modal-cost").textContent = formatCost(card.cost);
    $("modal-name-en").textContent = card.name_en;
    $("modal-name-hu").textContent = card.name_hu;
    $("modal-types-hu").textContent = card.types_hu || card.types_en || card.cat_id;
    $("modal-desc-hu").innerHTML = formatDescriptionHtml(card.desc_hu);
    $("modal-types-en").textContent = card.types_en || "";
    $("modal-desc-en").innerHTML = formatDescriptionHtml(card.desc_en);
    $("modal-en-details").open = !!prefs.showEn;
    $("modal-id").textContent = card.id;

    const badges = [
      `<span class="mini-tag">${escapeHtml(card.exp_id)}</span>`,
      `<span class="mini-tag">${escapeHtml(card.edition)}</span>`,
      `<span class="mini-tag">${escapeHtml(card.cat_id)}</span>`,
    ];
    if (prefs.showStatus && card.status) badges.push(statusTagHtml(card));
    $("modal-badges").innerHTML = badges.join("");

    // Kapcsolódó lapok + teljes al-lánc inline leírással
    const relWrap = $("modal-related-wrap");
    const relEl = $("modal-related");
    relEl.innerHTML = "";
    const chain = collectRelatedChain(card.id);

    if (chain.length > 0) {
      relWrap.classList.remove("hidden");
      const heading = relWrap.querySelector("h3");
      if (heading) heading.textContent = `Kapcsolódó lapok (${chain.length})`;
      for (const entry of chain) {
        relEl.appendChild(renderRelatedCardElement(entry));
      }
    } else {
      relWrap.classList.add("hidden");
    }

    updateModalToggleBtn(card);
    const dlg = $("card-modal");
    if (!dlg.open) dlg.showModal();
    const modalBody = dlg.querySelector(".modal-body");
    if (modalBody) modalBody.scrollTop = 0;
  }

  function openQrModal() {
    if (selectedIds.length === 0) return;
    const url = getShareUrl();
    const canvas = $("qr-canvas");
    const errEl = $("qr-error");
    const infoEl = $("qr-info");
    $("qr-url-input").value = url;

    $("btn-qr-native").classList.toggle("hidden", !navigator.share);
    errEl.classList.add("hidden");
    canvas.classList.remove("hidden");

    try {
      const meta = window.DominionQR.drawToCanvas(url, canvas, { quietZone: 4 });
      infoEl.textContent = `${selectedIds.length} lap · QR v${meta.version} (${meta.byteLength} bájt)`;
    } catch (err) {
      canvas.classList.add("hidden");
      infoEl.textContent = `${selectedIds.length} lap`;
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    }

    $("qr-modal").showModal();
  }

  async function copyShareLink() {
    const url = getShareUrl();
    try {
      await navigator.clipboard.writeText(url);
      showToast("Link vágólapra másolva!");
    } catch {
      const input = $("qr-url-input");
      if (input) {
        input.value = url;
        input.select();
      }
      showToast("Másold ki a linket manuálisan.");
    }
  }

  function pickRandom10() {
    const pool = allCards.filter((c) => c.cat_id === "CARD");
    const filteredPool = getFilteredCatalogCards().filter((c) => c.cat_id === "CARD");
    const source = activeView === "catalog" && filteredPool.length >= 10 ? filteredPool : pool;

    if (source.length === 0) {
      showToast("Nincs elérhető királyságkártya.");
      return;
    }
    const shuffled = [...source];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    selectedIds = shuffled.slice(0, Math.min(10, shuffled.length)).map((c) => c.id);
    syncUrlAndStorage();
    renderTable();
    renderCatalog();
    switchView("table");
    showToast(`Véletlen leosztás: ${selectedIds.length} lap`);
  }

  function updateInstallUI() {
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;
    const isIOS =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

    $("pwa-installed-hint").classList.toggle("hidden", !isStandalone);
    $("btn-install-pwa").classList.toggle("hidden", isStandalone || !deferredInstallPrompt);
    $("ios-install-hint").classList.toggle("hidden", isStandalone || !isIOS);
    $("pwa-generic-hint").classList.toggle(
      "hidden",
      isStandalone || isIOS || !!deferredInstallPrompt
    );
  }

  function updateDbInfo() {
    const counts = {};
    for (const c of allCards) counts[c.exp_id] = (counts[c.exp_id] || 0) + 1;
    const summary = Object.entries(counts)
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
    $("db-info").textContent = `${allCards.length} lap betöltve${summary ? ` (${summary})` : ""}`;
    $("status-subtitle").textContent = `${allCards.length} lap · offline kész`;
  }

  function applyUrlSelectionOrSaved() {
    const params = new URLSearchParams(window.location.search);
    const kParam = params.get("k");
    if (kParam !== null && kParam.trim() !== "") {
      const requested = [...new Set(kParam.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean))];
      const valid = requested.filter((id) => cardMap.has(id));
      const missing = requested.filter((id) => !cardMap.has(id));
      selectedIds = valid;
      saveStorage(STORAGE_KEY_TABLE, selectedIds);
      switchView("table");
      if (missing.length > 0) {
        showToast(`${valid.length} lap betöltve (${missing.length} ismeretlen ID – frissítsd az adatbázist!)`);
      } else {
        showToast(`Leosztás betöltve: ${valid.length} lap`);
      }
      return;
    }

    const saved = loadStorage(STORAGE_KEY_TABLE, []);
    if (Array.isArray(saved)) {
      selectedIds = saved.filter((id) => cardMap.has(id));
    }
  }

  async function loadCards(forceFresh) {
    if (window.location.protocol === "file:") {
      $("error-box").classList.remove("hidden");
      $("error-box").innerHTML =
        "<strong>Helyi fájlként (file://) megnyitva</strong> a böngésző biztonsági okból letiltja a <code>cards.json</code> beolvasását. " +
        "Töltsd fel GitHub Pagesre, vagy teszteléshez futtasd a mappában: <code>python -m http.server 8000</code>, majd nyisd meg a <code>http://localhost:8000</code> címet.";
      $("status-subtitle").textContent = "Szerver szükséges";
      return;
    }

    try {
      const url = forceFresh ? `./cards.json?t=${Date.now()}` : "./cards.json";
      const res = await fetch(url, forceFresh ? { cache: "no-store" } : {});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const cards = Array.isArray(json) ? json : json.cards;
      if (!Array.isArray(cards)) throw new Error("Érvénytelen JSON szerkezet.");

      allCards = cards.map((c) => ({ ...c, id: String(c.id).toUpperCase() }));
      cardMap = new Map(allCards.map((c) => [c.id, c]));

      $("error-box").classList.add("hidden");
      populateFilters();
      if (!forceFresh) {
        applyUrlSelectionOrSaved();
      } else {
        selectedIds = selectedIds.filter((id) => cardMap.has(id));
        saveStorage(STORAGE_KEY_TABLE, selectedIds);
        showToast(`Adatbázis frissítve: ${allCards.length} lap`);
      }
      updateDbInfo();
      renderTable();
      renderCatalog();
    } catch (err) {
      $("error-box").classList.remove("hidden");
      $("error-box").textContent = `Nem sikerült betölteni a cards.json fájlt (${err.message}). Ellenőrizd, hogy létezik-e a fájl az index.html mellett.`;
      $("status-subtitle").textContent = "Betöltési hiba";
    }
  }

  function bindEvents() {
    $("nav-table").addEventListener("click", () => switchView("table"));
    $("nav-catalog").addEventListener("click", () => switchView("catalog"));
    $("btn-go-catalog").addEventListener("click", () => switchView("catalog"));

    $("btn-share-qr").addEventListener("click", openQrModal);
    $("btn-copy-link").addEventListener("click", copyShareLink);
    $("btn-qr-copy").addEventListener("click", copyShareLink);
    $("btn-qr-native").addEventListener("click", async () => {
      try {
        await navigator.share({ title: "Dominion leosztás", url: getShareUrl() });
      } catch {
        /* cancelled */
      }
    });

    $("btn-random-10").addEventListener("click", pickRandom10);
    $("btn-empty-random").addEventListener("click", pickRandom10);
    $("btn-clear-table").addEventListener("click", () => {
      if (selectedIds.length === 0) return;
      if (window.confirm("Biztosan törlöd az összes lapot az asztalról?")) {
        selectedIds = [];
        syncUrlAndStorage();
        renderTable();
        renderCatalog();
        showToast("Asztal kiürítve");
      }
    });

    $("search-input").addEventListener("input", renderCatalog);
    $("btn-clear-search").addEventListener("click", () => {
      $("search-input").value = "";
      renderCatalog();
      $("search-input").focus();
    });
    $("filter-exp").addEventListener("change", renderCatalog);
    $("filter-cat").addEventListener("change", renderCatalog);
    $("filter-cost").addEventListener("change", renderCatalog);

    $("btn-modal-toggle").addEventListener("click", () => {
      if (currentModalId) toggleCardSelection(currentModalId);
    });

    $("btn-settings").addEventListener("click", () => {
      updateInstallUI();
      $("settings-modal").showModal();
    });

    $("setting-theme").addEventListener("change", (e) => {
      prefs.theme = e.target.value;
      saveStorage(STORAGE_KEY_PREFS, prefs);
      applyTheme();
    });

    $("setting-show-en").addEventListener("change", (e) => {
      prefs.showEn = e.target.checked;
      saveStorage(STORAGE_KEY_PREFS, prefs);
    });

    $("setting-show-status").addEventListener("change", (e) => {
      prefs.showStatus = e.target.checked;
      saveStorage(STORAGE_KEY_PREFS, prefs);
      renderTable();
      renderCatalog();
    });

    $("btn-refresh-db").addEventListener("click", () => loadCards(true));

    $("btn-install-pwa").addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      updateInstallUI();
    });

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dlg = $(btn.dataset.close);
        if (dlg && dlg.open) dlg.close();
      });
    });

    document.querySelectorAll("dialog.modal").forEach((dlg) => {
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg) dlg.close();
      });
    });

    window.addEventListener("online", updateNetworkIndicator);
    window.addEventListener("offline", updateNetworkIndicator);
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallUI();
    });
    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      updateInstallUI();
      showToast("App telepítve!");
    });
  }

  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    const isLocalhost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
    if (window.location.protocol !== "https:" && !isLocalhost) return;
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  function init() {
    prefs = { ...prefs, ...loadStorage(STORAGE_KEY_PREFS, {}) };
    $("setting-theme").value = prefs.theme;
    $("setting-show-en").checked = !!prefs.showEn;
    $("setting-show-status").checked = !!prefs.showStatus;
    applyTheme();
    updateNetworkIndicator();
    bindEvents();
    loadCards(false);
    registerSW();
  }

  init();
})();