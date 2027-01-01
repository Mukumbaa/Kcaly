import { icon, hydrateIcons } from "./icons.js";
import {
  getLocalDateStr,
  shiftDateStr,
  parseNum,
  round1,
  escapeHtml,
  showToast,
  beepSuccess,
  formatTimeShort,
  genId
} from "./utils.js";
import {
  getFoodsDb,
  getLogsDb,
  getGoals,
  findFoodByBarcode,
  saveFood,
  deleteFood,
  saveLogEntry,
  deleteLogEntry,
  saveGoals,
  getStats,
  setOnChangeListener
} from "./storage.js";
import {
  setSyncCallbacks,
  getSyncState,
  initPersistentStorage,
  initFolderSync,
  checkRepoSeedDb,
  connectFolder,
  resumeFolderPermission,
  disconnectFolder,
  setAutoSyncEnabled,
  syncNow,
  scheduleAutoSync,
  downloadManualBackup,
  importManualBackup
} from "./sync.js";
import {
  startCameraScanner,
  stopCameraScanner,
  scanBarcodeFromImage,
  fetchOpenFoodFacts
} from "./scanner.js";

const WEEKDAYS_IT = ["D", "L", "M", "M", "G", "V", "S"];

let editorMode = "log"; // "log" | "quick-log" | "db-only"
let editorUnit = "100g"; // "100g" | "portion"
let editorSourceType = "new";
let storagePersisted = null;

// Stato selezione rapida nel Diario
let isComposeMode = false;
const selectedLogIds = new Set();

// Stato del Compositore di Piatti
let composerEditFoodId = "";
let composerItems = [];

// Stato Service Worker & versione letta da CACHE_NAME
let swReg = null;
let appVersion = "—";
let pendingReload = false;
let isReloading = false;

const expandedDbIds = new Set();
const expandedDiaryIds = new Set();

const $ = (id) => document.getElementById(id);

function isAnySheetOpen() {
  return (
    !$("editor-backdrop").classList.contains("hidden") ||
    !$("composer-backdrop").classList.contains("hidden")
  );
}

function syncBodyScrollLock() {
  const open = isAnySheetOpen();
  document.body.classList.toggle("sheet-open", open);
  if (!open && pendingReload && !isReloading) {
    isReloading = true;
    window.location.reload();
  }
}

function setAppVersion(version) {
  if (!version) return;
  appVersion = String(version);
  const el = $("app-version");
  if (el) el.textContent = appVersion;
}

async function querySwVersion() {
  const controller = navigator.serviceWorker?.controller;
  if (controller) {
    controller.postMessage({ type: "GET_VERSION" });
    return;
  }
  // Fallback diretto da Cache Storage se il controller non è ancora attivo
  try {
    if ("caches" in window) {
      const keys = await caches.keys();
      const found = keys.find((k) => k.startsWith("kcaly-"));
      if (found) setAppVersion(found);
    }
  } catch (_) {}
}

function triggerReloadForUpdate() {
  if (isReloading) return;
  if (isAnySheetOpen()) {
    pendingReload = true;
    showToast("Aggiornamento pronto: chiudi il pannello");
    return;
  }
  isReloading = true;
  window.location.reload();
}

function setupServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  const hadController = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener("message", (event) => {
    const data = event.data;
    if (!data) return;

    if (data.type === "VERSION") {
      setAppVersion(data.version);
    } else if (data.type === "FORCE_UPDATE_DONE") {
      if (data.version) setAppVersion(data.version);
      if (data.ok) {
        showToast("File aggiornati, riavvio...");
        setTimeout(() => {
          isReloading = true;
          window.location.reload();
        }, 350);
      } else {
        showToast("Impossibile aggiornare (sei offline?)");
      }
    }
  });

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    querySwVersion();
    // Al primo avvio non serve ricaricare; agli aggiornamenti successivi ricarica coi file nuovi
    if (hadController) {
      triggerReloadForUpdate();
    }
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js", { updateViaCache: "none" })
      .then((reg) => {
        swReg = reg;
        querySwVersion();

        if (reg.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }

        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              worker.postMessage({ type: "SKIP_WAITING" });
            }
          });
        });

        reg.update().catch(() => {});
      })
      .catch(() => {});
  });
}

async function handleManualUpdate() {
  if (!navigator.onLine) {
    showToast("Sei offline: impossibile aggiornare");
    return;
  }
  showToast("Controllo aggiornamenti...");
  try {
    if (swReg) {
      await swReg.update();
    }
    const controller = navigator.serviceWorker?.controller;
    if (controller) {
      controller.postMessage({ type: "FORCE_UPDATE" });
    } else {
      window.location.reload();
    }
  } catch (_) {
    showToast("Errore durante l'aggiornamento");
  }
}

// --- NAVIGAZIONE ---
function switchTab(tab) {
  if (tab !== "diary") {
    closeScanner();
    exitComposeMode();
  }
  document.querySelectorAll(".tab-view").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach((el) => el.classList.remove("active"));
  $(`tab-${tab}`).classList.add("active");
  document.querySelector(`.nav-btn[data-tab="${tab}"]`).classList.add("active");

  if (tab === "db") renderDbList();
  if (tab === "settings") renderSettings();
  window.scrollTo({ top: 0, behavior: "instant" });
}

// --- DATE ---
function getActiveDate() {
  const val = $("current-date").value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return val;
  const today = getLocalDateStr();
  $("current-date").value = today;
  return today;
}

function goToDate(dateStr) {
  exitComposeMode();
  expandedDiaryIds.clear();
  $("current-date").value = dateStr;
  renderDiary();
}

function goToday() {
  goToDate(getLocalDateStr());
}

function stepDate(delta) {
  goToDate(shiftDateStr(getActiveDate(), delta));
}

// --- SELEZIONE RAPIDA DA DIARIO -> APRE IL COMPOSITORE ---
function enterComposeMode() {
  isComposeMode = true;
  selectedLogIds.clear();
  renderDiary();
}

function exitComposeMode() {
  if (!isComposeMode && selectedLogIds.size === 0) return;
  isComposeMode = false;
  selectedLogIds.clear();
}

function updateComposeBar(entries) {
  const toggleBtn = $("btn-toggle-compose");
  const bar = $("compose-bar");

  if (entries.length < 2) {
    if (isComposeMode) {
      isComposeMode = false;
      selectedLogIds.clear();
    }
    toggleBtn.classList.add("hidden");
    bar.classList.add("hidden");
    return;
  }

  toggleBtn.classList.remove("hidden");
  toggleBtn.classList.toggle("is-active", isComposeMode);

  if (!isComposeMode) {
    bar.classList.add("hidden");
    return;
  }

  const validIds = new Set(entries.map((e) => e.entryId));
  for (const id of selectedLogIds) {
    if (!validIds.has(id)) selectedLogIds.delete(id);
  }

  const chosen = entries.filter((e) => selectedLogIds.has(e.entryId));
  const count = chosen.length;

  let sumKcal = 0, sumProt = 0, sumCarb = 0, sumFat = 0;
  for (const e of chosen) {
    sumKcal += Number(e.kcal) || 0;
    sumProt += Number(e.prot) || 0;
    sumCarb += Number(e.carb) || 0;
    sumFat += Number(e.fat) || 0;
  }

  $("compose-count").textContent = `${count} ${count === 1 ? "selezionata" : "selezionate"}`;
  $("compose-totals").textContent =
    count > 0
      ? `${Math.round(sumKcal)} kcal · P ${round1(sumProt)} · C ${round1(sumCarb)} · G ${round1(sumFat)}`
      : "Tocca le voci da unire";
  $("btn-compose-save").disabled = count === 0;
  bar.classList.remove("hidden");
}

function openComposerFromDiary() {
  const entries = getLogsDb()[getActiveDate()] || [];
  const chosen = entries.filter((e) => selectedLogIds.has(e.entryId));
  if (chosen.length === 0) return;

  const prefilled = chosen.map((e) => ({
    uid: genId("ing"),
    foodId: e.foodId || "",
    name: e.name,
    brand: e.brand || "",
    unit: e.unit === "portion" ? "portion" : "100g",
    qty: round1(e.qty ?? e.grams ?? (e.unit === "portion" ? 1 : 100)),
    kcal100: round1(e.kcal100),
    prot100: round1(e.prot100),
    carb100: round1(e.carb100),
    fat100: round1(e.fat100)
  }));

  exitComposeMode();
  renderDiary();

  openComposer({ items: prefilled, name: "", editFoodId: "" });
}

// --- COMPOSITORE DI PIATTI ---
function computeIngredientTotals(item) {
  const qty = parseNum(item.qty);
  const factor = item.unit === "portion" ? qty : qty / 100;
  return {
    kcal: (Number(item.kcal100) || 0) * factor,
    prot: (Number(item.prot100) || 0) * factor,
    carb: (Number(item.carb100) || 0) * factor,
    fat: (Number(item.fat100) || 0) * factor
  };
}

function computeComposerTotals() {
  let kcal = 0, prot = 0, carb = 0, fat = 0;
  for (const item of composerItems) {
    const t = computeIngredientTotals(item);
    kcal += t.kcal;
    prot += t.prot;
    carb += t.carb;
    fat += t.fat;
  }
  return {
    kcal: round1(kcal),
    prot: round1(prot),
    carb: round1(carb),
    fat: round1(fat)
  };
}

function updateComposerTotalsUI() {
  const totals = computeComposerTotals();
  $("composer-selected-count").textContent = composerItems.length;
  $("composer-totals").textContent =
    `${Math.round(totals.kcal)} kcal · P ${totals.prot}g · C ${totals.carb}g · G ${totals.fat}g`;
  $("btn-composer-save").disabled = composerItems.length === 0;
}

function renderComposerSelected() {
  const listEl = $("composer-selected-list");
  if (composerItems.length === 0) {
    listEl.innerHTML = `<div class="composer-empty">Nessun ingrediente scelto. Aggiungili dalla lista qui sotto.</div>`;
    updateComposerTotalsUI();
    return;
  }

  listEl.innerHTML = composerItems
    .map((item) => {
      const t = computeIngredientTotals(item);
      const isPortion = item.unit === "portion";
      return `
      <div class="composer-ing-row" data-uid="${escapeHtml(item.uid)}">
        <div class="composer-ing-info">
          <div class="composer-ing-name">${escapeHtml(item.name)}</div>
          <div class="composer-ing-sub" data-ing-sub="${escapeHtml(item.uid)}">
            ${Math.round(t.kcal)} kcal · P ${round1(t.prot)} · C ${round1(t.carb)} · G ${round1(t.fat)}
          </div>
        </div>
        <div class="composer-qty-wrap">
          <input
            type="text"
            class="composer-qty-input"
            inputmode="decimal"
            value="${escapeHtml(item.qty)}"
            data-qty-uid="${escapeHtml(item.uid)}"
            aria-label="Quantità di ${escapeHtml(item.name)}"
          />
          <span class="composer-unit-lbl">${isPortion ? "porz." : "g"}</span>
        </div>
        <button type="button" class="icon-btn subtle danger" data-remove-uid="${escapeHtml(item.uid)}" aria-label="Rimuovi">
          ${icon("x", 15)}
        </button>
      </div>`;
    })
    .join("");

  updateComposerTotalsUI();
}

function renderComposerCatalog() {
  const allFoods = Object.values(getFoodsDb())
    .filter((f) => f && f.id !== composerEditFoodId)
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

  const q = $("composer-search").value.trim().toLowerCase();
  const filtered = q
    ? allFoods.filter(
        (f) =>
          (f.name || "").toLowerCase().includes(q) ||
          (f.brand || "").toLowerCase().includes(q) ||
          (f.barcode || "").toLowerCase().includes(q)
      )
    : allFoods;

  const listEl = $("composer-catalog-list");
  if (allFoods.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Aggiungi prima qualche alimento nell'archivio.</div>`;
    return;
  }
  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Nessun alimento trovato.</div>`;
    return;
  }

  const usedIds = new Set(composerItems.map((i) => i.foodId).filter(Boolean));

  listEl.innerHTML = filtered
    .map((f) => {
      const isPortion = f.unit === "portion";
      const inUse = usedIds.has(f.id);
      return `
      <div class="composer-cat-row">
        <div class="item-main">
          <div class="item-title">
            <span>${escapeHtml(f.name)}</span>
            ${isPortion ? `<span class="mini-pill">Porzione</span>` : ""}
            ${f.brand ? `<span class="item-brand">${escapeHtml(f.brand)}</span>` : ""}
          </div>
          <div class="item-sub">
            <span class="item-sub-kcal">${f.kcal100} kcal</span>
            <span>${isPortion ? "/porz." : "/100g"}</span>
            <span>P ${f.prot100} · C ${f.carb100} · G ${f.fat100}</span>
          </div>
        </div>
        <button
          type="button"
          class="icon-btn ${inUse ? "subtle" : "accent"}"
          data-add-food-id="${escapeHtml(f.id)}"
          aria-label="${inUse ? "Già aggiunto" : "Aggiungi"} ${escapeHtml(f.name)}"
          ${inUse ? "disabled" : ""}
        >
          ${icon(inUse ? "check" : "plus", 16)}
        </button>
      </div>`;
    })
    .join("");
}

function openComposer({ items = [], name = "", editFoodId = "" } = {}) {
  closeScanner();
  closeEditor();

  composerEditFoodId = editFoodId;
  composerItems = items.map((i) => ({ ...i }));

  $("composer-title").innerHTML = editFoodId
    ? `${icon("layers", 13)}<span>Modifica piatto composto</span>`
    : `${icon("layers", 13)}<span>Componi piatto</span>`;
  $("composer-name").value = name;
  $("composer-search").value = "";
  $("composer-log-today").checked = false;
  $("composer-save-text").textContent = editFoodId ? "Aggiorna piatto" : "Salva in Alimenti";
  $("btn-composer-manual").classList.toggle("hidden", !editFoodId);

  renderComposerSelected();
  renderComposerCatalog();

  $("composer-backdrop").classList.remove("hidden");
  syncBodyScrollLock();
  $("meal-composer").querySelector(".composer-scroll").scrollTop = 0;
}

function closeComposer() {
  $("composer-backdrop").classList.add("hidden");
  syncBodyScrollLock();
}

function handleSaveComposer() {
  const name = $("composer-name").value.trim();
  if (!name) {
    showToast("Inserisci il nome del piatto");
    $("composer-name").focus();
    return;
  }
  if (composerItems.length === 0) {
    showToast("Aggiungi almeno un ingrediente");
    return;
  }

  for (const item of composerItems) {
    const qty = parseNum(item.qty);
    if (qty <= 0) {
      showToast(`Inserisci la quantità per "${item.name}"`);
      return;
    }
    item.qty = round1(qty);
  }

  const totals = computeComposerTotals();
  const saved = saveFood(
    {
      unit: "portion",
      name,
      brand: "",
      barcode: "",
      kcal100: totals.kcal,
      prot100: totals.prot,
      carb100: totals.carb,
      fat100: totals.fat,
      ingredients: composerItems
    },
    composerEditFoodId
  );

  const alsoLogToday = $("composer-log-today").checked;
  if (alsoLogToday) {
    saveLogEntry(getActiveDate(), {
      foodId: saved.id,
      unit: "portion",
      barcode: "",
      name: saved.name,
      brand: "",
      qty: 1,
      kcal100: saved.kcal100,
      prot100: saved.prot100,
      carb100: saved.carb100,
      fat100: saved.fat100,
      ingredients: saved.ingredients
    });
  }

  closeComposer();
  renderDiary();
  if ($("tab-db").classList.contains("active")) renderDbList();
  renderSettingsStats();

  showToast(
    alsoLogToday
      ? "Piatto salvato e aggiunto al diario"
      : composerEditFoodId
        ? "Piatto aggiornato"
        : "Piatto salvato in Alimenti"
  );
}

// --- SCANNER ---
async function openScanner() {
  closeEditor();
  closeComposer();
  $("scanner-box").classList.remove("hidden");
  $("scanner-box").scrollIntoView({ behavior: "smooth", block: "nearest" });
  await startCameraScanner(
    "reader",
    async (decodedText) => {
      beepSuccess();
      $("scanner-box").classList.add("hidden");
      await lookupBarcode(decodedText);
    },
    (msg) => showToast(msg)
  );
}

async function closeScanner() {
  await stopCameraScanner();
  $("scanner-box").classList.add("hidden");
}

async function handleManualBarcode() {
  const code = $("manual-barcode").value.trim();
  if (!code) {
    showToast("Inserisci un codice a barre");
    return;
  }
  await closeScanner();
  $("manual-barcode").value = "";
  await lookupBarcode(code);
}

async function handleScanFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  try {
    await stopCameraScanner();
    const code = await scanBarcodeFromImage(file);
    beepSuccess();
    $("scanner-box").classList.add("hidden");
    await lookupBarcode(code);
  } catch (_) {
    showToast("Nessun barcode rilevato nella foto");
  }
}

// --- LOOKUP: LOCALE -> OPEN FOOD FACTS -> CUSTOM ---
async function lookupBarcode(rawBarcode) {
  const barcode = String(rawBarcode || "").trim();
  if (!barcode) return;

  const localMatch = findFoodByBarcode(barcode);
  if (localMatch) {
    openEditor(localMatch, "local", "log");
    showToast("Trovato nel tuo archivio");
    return;
  }

  if (navigator.onLine) {
    showToast("Ricerca su Open Food Facts...");
    const offFood = await fetchOpenFoodFacts(barcode);
    if (offFood) {
      openEditor(offFood, "off", "log");
      return;
    }
  }

  openEditor(
    { id: barcode, barcode, unit: "100g", name: "", brand: "", kcal100: "", prot100: "", carb100: "", fat100: "" },
    "new",
    "log"
  );
  showToast(navigator.onLine ? "Non trovato: crea il cibo" : "Offline: crea il cibo");
}

async function handleRefetchOff() {
  const barcode = $("edit-barcode").value.trim();
  if (!barcode) return;
  if (!navigator.onLine) {
    showToast("Connessione assente");
    return;
  }
  showToast("Aggiornamento da Open Food Facts...");
  const offFood = await fetchOpenFoodFacts(barcode);
  if (!offFood) {
    showToast("Prodotto non disponibile su OFF");
    return;
  }
  $("edit-name").value = offFood.name;
  $("edit-brand").value = offFood.brand;
  $("edit-kcal100").value = offFood.kcal100;
  $("edit-prot100").value = offFood.prot100;
  $("edit-carb100").value = offFood.carb100;
  $("edit-fat100").value = offFood.fat100;
  updateLivePreview();
  showToast("Dati caricati da Open Food Facts");
}

// --- EDITOR (BOTTOM SHEET) ---
function applyUnitUI(unit, resetQty = false) {
  editorUnit = unit === "portion" ? "portion" : "100g";

  document.querySelectorAll("#unit-toggle .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.unit === editorUnit);
  });

  const isPortion = editorUnit === "portion";
  const hasBarcode = Boolean($("edit-barcode").value.trim());

  $("values-section-label").textContent = isPortion
    ? "Valori per 1 porzione"
    : "Valori per 100g";
  $("edit-name").placeholder = isPortion
    ? "Es. Colazione, Pranzo fuori"
    : "Es. Pasta integrale";

  $("edit-brand-wrap").classList.toggle("hidden", isPortion);
  $("name-brand-row").className = isPortion ? "form-grid-1" : "form-grid-2";
  $("edit-barcode-wrap").classList.toggle("hidden", isPortion && !hasBarcode);
  $("refetch-off-wrap").classList.toggle(
    "hidden",
    !(editorSourceType === "local" && hasBarcode && !isPortion)
  );

  $("edit-qty-label").textContent = isPortion ? "Porzioni *" : "Quantità (g) *";

  const chips = isPortion
    ? [
        { val: "0.5", label: "0.5" },
        { val: "1", label: "1" },
        { val: "1.5", label: "1.5" },
        { val: "2", label: "2" },
        { val: "3", label: "3" }
      ]
    : [
        { val: "30", label: "30g" },
        { val: "50", label: "50g" },
        { val: "80", label: "80g" },
        { val: "100", label: "100g" },
        { val: "150", label: "150g" },
        { val: "200", label: "200g" }
      ];

  $("quick-grams").innerHTML = chips
    .map((c) => `<button type="button" class="chip" data-qty="${c.val}">${c.label}</button>`)
    .join("");

  if (resetQty) {
    $("edit-grams").value = isPortion ? "1" : "100";
  }

  if (editorMode !== "db-only") {
    updateLivePreview();
  }
}

function openNewCustomFood(mode = "log") {
  closeScanner();
  openEditor(
    { id: "", barcode: "", unit: "100g", name: "", brand: "", kcal100: "", prot100: "", carb100: "", fat100: "" },
    "new",
    mode
  );
}

function openQuickEntry() {
  closeScanner();
  openEditor(
    { id: "", barcode: "", unit: "portion", name: "", brand: "", kcal100: "", prot100: "", carb100: "", fat100: "" },
    "quick",
    "quick-log"
  );
}

function openEditor(food, sourceType, mode = "log", existingLog = null) {
  editorMode = mode;
  editorSourceType = sourceType;

  const tag = $("editor-source-tag");
  tag.className = "source-tag";

  if (mode === "db-only") {
    tag.classList.add(sourceType === "local" ? "tag-local" : "tag-new");
    tag.innerHTML =
      sourceType === "local"
        ? `${icon("database", 13)}<span>Modifica in Alimenti</span>`
        : `${icon("plus", 13)}<span>Nuovo in Alimenti</span>`;
  } else if (sourceType === "quick") {
    tag.classList.add("tag-new");
    tag.innerHTML = `${icon("zap", 13)}<span>Aggiunta rapida</span>`;
  } else if (sourceType === "local") {
    tag.classList.add("tag-local");
    tag.innerHTML = `${icon("database", 13)}<span>Database locale</span>`;
  } else if (sourceType === "off") {
    tag.classList.add("tag-off");
    tag.innerHTML = `${icon("globe", 13)}<span>Open Food Facts</span>`;
  } else {
    tag.classList.add("tag-new");
    tag.innerHTML = `${icon("plus", 13)}<span>Nuovo alimento</span>`;
  }

  $("edit-food-id").value = food.id ?? "";
  $("edit-log-id").value = existingLog ? existingLog.entryId : "";
  $("edit-name").value = food.name ?? "";
  $("edit-brand").value = food.brand ?? "";
  $("edit-barcode").value = food.barcode ?? "";
  $("edit-kcal100").value = food.kcal100 ?? "";
  $("edit-prot100").value = food.prot100 ?? "";
  $("edit-carb100").value = food.carb100 ?? "";
  $("edit-fat100").value = food.fat100 ?? "";

  const unit = food.unit === "portion" ? "portion" : "100g";

  if (mode === "db-only") {
    $("grams-section").classList.add("hidden");
    $("preview-box").classList.add("hidden");
    $("save-db-wrap").classList.add("hidden");
    $("btn-save-food-text").textContent =
      sourceType === "local" ? "Aggiorna alimento" : "Salva in Alimenti";
  } else {
    $("grams-section").classList.remove("hidden");
    $("preview-box").classList.remove("hidden");
    $("save-db-wrap").classList.remove("hidden");

    const defaultQty = unit === "portion" ? 1 : 100;
    $("edit-grams").value = existingLog
      ? (existingLog.qty ?? existingLog.grams ?? defaultQty)
      : defaultQty;

    const saveDbCheckbox = $("edit-save-db");
    const saveDbLabel = $("edit-save-db-label");
    const alreadyInDb = Boolean(food.id && getFoodsDb()[food.id]);

    if (alreadyInDb) {
      saveDbCheckbox.checked = false;
      saveDbLabel.textContent = "Aggiorna anche in Alimenti";
    } else if (mode === "quick-log") {
      saveDbCheckbox.checked = false;
      saveDbLabel.textContent = "Salva anche in Alimenti per riutilizzarlo";
    } else {
      saveDbCheckbox.checked = true;
      saveDbLabel.textContent = "Salva anche in Alimenti";
    }

    $("btn-save-food-text").textContent = existingLog
      ? "Aggiorna voce"
      : "Aggiungi al diario";
  }

  applyUnitUI(unit, false);

  $("editor-backdrop").classList.remove("hidden");
  syncBodyScrollLock();
  $("food-editor").scrollTop = 0;
}

function closeEditor() {
  $("editor-backdrop").classList.add("hidden");
  syncBodyScrollLock();
}

function updateLivePreview() {
  const qty = parseNum($("edit-grams").value);
  const factor = editorUnit === "portion" ? qty : qty / 100;
  const kcal = Math.round(parseNum($("edit-kcal100").value) * factor);
  const prot = round1(parseNum($("edit-prot100").value) * factor);
  const carb = round1(parseNum($("edit-carb100").value) * factor);
  const fat = round1(parseNum($("edit-fat100").value) * factor);
  $("preview-text").textContent = `${kcal} kcal · P ${prot}g · C ${carb}g · G ${fat}g`;
}

function handleSaveFood() {
  const name = $("edit-name").value.trim();
  if (!name) {
    showToast("Inserisci un nome");
    $("edit-name").focus();
    return;
  }

  const prevFoodId = $("edit-food-id").value.trim();
  const existingLogId = $("edit-log-id").value.trim();
  const kcal100 = parseNum($("edit-kcal100").value);
  const prot100 = parseNum($("edit-prot100").value);
  const carb100 = parseNum($("edit-carb100").value);
  const fat100 = parseNum($("edit-fat100").value);
  const brand = editorUnit === "portion" ? "" : $("edit-brand").value.trim();
  const barcode = $("edit-barcode").value.trim();

  if (editorMode === "db-only") {
    saveFood(
      { unit: editorUnit, name, brand, barcode, kcal100, prot100, carb100, fat100 },
      prevFoodId
    );
    closeEditor();
    renderDbList();
    renderSettingsStats();
    showToast(prevFoodId ? "Alimento aggiornato" : "Salvato in Alimenti");
    return;
  }

  const qty = parseNum($("edit-grams").value);
  if (qty <= 0) {
    showToast(editorUnit === "portion" ? "Inserisci almeno una porzione" : "Inserisci grammi > 0");
    $("edit-grams").focus();
    return;
  }

  let linkedFoodId = prevFoodId;
  if ($("edit-save-db").checked) {
    const savedFood = saveFood(
      { unit: editorUnit, name, brand, barcode, kcal100, prot100, carb100, fat100 },
      prevFoodId
    );
    linkedFoodId = savedFood.id;
  }

  const existingEntry = existingLogId
    ? (getLogsDb()[getActiveDate()] || []).find((i) => i.entryId === existingLogId)
    : null;
  const linkedFood = linkedFoodId ? getFoodsDb()[linkedFoodId] : null;
  const logIngredients = existingEntry?.ingredients?.length
    ? existingEntry.ingredients
    : linkedFood?.ingredients?.length
      ? linkedFood.ingredients
      : undefined;

  saveLogEntry(
    getActiveDate(),
    {
      foodId: linkedFoodId,
      unit: editorUnit,
      barcode,
      name,
      brand,
      qty,
      kcal100,
      prot100,
      carb100,
      fat100,
      ingredients: logIngredients
    },
    existingLogId
  );

  closeEditor();
  renderDiary();
  if ($("tab-db").classList.contains("active")) renderDbList();
  renderSettingsStats();
  showToast(
    existingLogId
      ? "Voce aggiornata"
      : $("edit-save-db").checked
        ? "Salvato e aggiunto al diario"
        : "Aggiunto al diario"
  );
}

// --- MEDIA & GRAFICO 7 GIORNI ---
function renderWeekChart(activeDate, logs, goalKcal) {
  const safeGoal = Math.max(1, Number(goalKcal) || 2000);
  const days = [];
  let sumLogged = 0;
  let loggedCount = 0;
  let maxVal = safeGoal;

  for (let i = -6; i <= 0; i++) {
    const dStr = shiftDateStr(activeDate, i);
    const list = Array.isArray(logs[dStr]) ? logs[dStr] : [];
    const total = list.reduce((acc, e) => acc + (Number(e.kcal) || 0), 0);
    const [y, m, d] = dStr.split("-").map(Number);
    const dow = new Date(y, m - 1, d).getDay();

    if (list.length > 0 && total > 0) {
      sumLogged += total;
      loggedCount += 1;
    }
    if (total > maxVal) maxVal = total;

    days.push({
      dateStr: dStr,
      dayNum: d,
      monthNum: m,
      label: WEEKDAYS_IT[dow],
      kcal: total,
      hasData: list.length > 0 && total > 0
    });
  }

  const avgEl = $("week-avg-val");
  const countEl = $("week-days-count");
  const diffEl = $("week-diff-badge");

  if (loggedCount > 0) {
    const avg = Math.round(sumLogged / loggedCount);
    const diff = avg - Math.round(safeGoal);
    avgEl.textContent = `${avg} kcal`;
    countEl.textContent = `(${loggedCount} ${loggedCount === 1 ? "g" : "gg"})`;
    diffEl.textContent = `${diff > 0 ? "+" : ""}${diff} vs ob.`;
    diffEl.className = `week-diff ${diff > safeGoal * 0.02 ? "is-over" : "is-ok"}`;
  } else {
    avgEl.textContent = "—";
    countEl.textContent = "";
    diffEl.textContent = "Nessun dato";
    diffEl.className = "week-diff";
  }

  const BAR_MAX_PX = 44;
  const scaleMax = Math.max(maxVal * 1.06, safeGoal * 1.08);
  const goalPx = Math.round((safeGoal / scaleMax) * BAR_MAX_PX);
  const goalLineBottom = 18 + goalPx;

  const barsHtml = days
    .map((day) => {
      const h = day.hasData ? Math.max(5, Math.round((day.kcal / scaleMax) * BAR_MAX_PX)) : 3;
      const isOver = day.hasData && day.kcal > safeGoal * 1.02;
      const isActive = day.dateStr === activeDate;
      const dLabel = `${String(day.dayNum).padStart(2, "0")}/${String(day.monthNum).padStart(2, "0")}`;
      const aria = `${dLabel}: ${Math.round(day.kcal)} kcal`;
      return `
        <button
          type="button"
          class="week-day-btn ${isActive ? "is-active" : ""}"
          data-week-date="${day.dateStr}"
          aria-label="${aria}"
          title="${aria}"
        >
          <span class="week-bar-slot">
            <span class="week-bar ${day.hasData ? (isOver ? "is-over" : "") : "is-empty"}" style="height:${h}px"></span>
          </span>
          <span class="week-lbl">${day.label}</span>
        </button>`;
    })
    .join("");

  $("week-chart").innerHTML = `
    <div class="week-goal-line" style="bottom:${goalLineBottom}px" aria-hidden="true"></div>
    ${barsHtml}
  `;
}

// --- RENDERING DIARIO ---
function setBar(elId, val, goal, baseClass) {
  const safeGoal = goal > 0 ? goal : 1;
  const pct = Math.min(100, (val / safeGoal) * 100);
  const el = $(elId);
  el.style.width = `${pct}%`;
  el.className = `progress-fill ${val > safeGoal * 1.02 && elId === "bar-kcal" ? "fill-over" : baseClass}`;
}

function getEntryIngredients(entry) {
  if (Array.isArray(entry.ingredients) && entry.ingredients.length > 0) {
    return entry.ingredients;
  }
  if (entry.foodId) {
    const dbFood = getFoodsDb()[entry.foodId];
    if (dbFood && Array.isArray(dbFood.ingredients) && dbFood.ingredients.length > 0) {
      return dbFood.ingredients;
    }
  }
  return null;
}

function renderIngredientsBreakdown(ingredients, scale = 1) {
  return `
    <div class="ing-breakdown">
      ${ingredients
        .map((ing) => {
          const isPortion = ing.unit === "portion";
          const scaledQty = round1((Number(ing.qty) || 0) * scale);
          const factor = isPortion ? scaledQty : scaledQty / 100;
          const kcal = Math.round((Number(ing.kcal100) || 0) * factor);
          const prot = round1((Number(ing.prot100) || 0) * factor);
          const carb = round1((Number(ing.carb100) || 0) * factor);
          const fat = round1((Number(ing.fat100) || 0) * factor);
          return `
            <div class="ing-line">
              <div class="ing-line-top">
                <span class="ing-line-name">${escapeHtml(ing.name)}</span>
                <span class="ing-line-qty">${scaledQty}${isPortion ? " porz." : "g"}</span>
              </div>
              <div class="ing-line-macros">
                <strong>${kcal} kcal</strong> · P ${prot} · C ${carb} · G ${fat}
              </div>
            </div>`;
        })
        .join("")}
    </div>`;
}

function renderDiary() {
  const dateStr = getActiveDate();
  const logs = getLogsDb();
  const entries = logs[dateStr] || [];
  const goals = getGoals();

  let totKcal = 0, totProt = 0, totCarb = 0, totFat = 0;
  for (const e of entries) {
    totKcal += Number(e.kcal) || 0;
    totProt += Number(e.prot) || 0;
    totCarb += Number(e.carb) || 0;
    totFat += Number(e.fat) || 0;
  }

  const kcalRounded = Math.round(totKcal);
  const rem = Math.round((goals.kcal || 0) - totKcal);

  $("tot-kcal").textContent = kcalRounded;
  $("tot-prot").textContent = round1(totProt);
  $("tot-carb").textContent = round1(totCarb);
  $("tot-fat").textContent = round1(totFat);

  $("goal-kcal-label").textContent = goals.kcal;
  $("goal-prot-label").textContent = goals.prot;
  $("goal-carb-label").textContent = goals.carb;
  $("goal-fat-label").textContent = goals.fat;

  const remValEl = $("kcal-rem-val");
  remValEl.textContent = Math.abs(rem);
  remValEl.classList.toggle("is-over", rem < 0);
  $("kcal-rem-lbl").textContent = rem < 0 ? "oltre" : "rimaste";

  setBar("bar-kcal", totKcal, goals.kcal, "fill-primary");
  setBar("bar-prot", totProt, goals.prot, "fill-blue");
  setBar("bar-carb", totCarb, goals.carb, "fill-amber");
  setBar("bar-fat", totFat, goals.fat, "fill-rose");

  renderWeekChart(dateStr, logs, goals.kcal);

  $("entries-count").textContent = entries.length;
  updateComposeBar(entries);

  const listEl = $("diary-list");
  if (entries.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Nessun alimento registrato.</div>`;
    return;
  }

  listEl.innerHTML = entries
    .map((e) => {
      const qtyVal = e.qty ?? e.grams ?? (e.unit === "portion" ? 1 : 100);
      const qtyLabel = e.unit === "portion" ? `${qtyVal} porz.` : `${qtyVal}g`;
      const isSelected = selectedLogIds.has(e.entryId);

      if (isComposeMode) {
        return `
        <div class="item-row is-selectable ${isSelected ? "is-selected" : ""}" data-action="toggle-select" data-id="${escapeHtml(e.entryId)}" role="checkbox" aria-checked="${isSelected}">
          <span class="select-check">${isSelected ? icon("check", 13) : ""}</span>
          <div class="item-main">
            <div class="item-title">
              <span>${escapeHtml(e.name)}</span>
              ${e.brand ? `<span class="item-brand">${escapeHtml(e.brand)}</span>` : ""}
            </div>
            <div class="item-sub">
              <span class="item-sub-kcal">${Math.round(e.kcal)} kcal</span>
              <span>${qtyLabel}</span>
              <span>P ${e.prot} · C ${e.carb} · G ${e.fat}</span>
            </div>
          </div>
        </div>`;
      }

      const ingredients = getEntryIngredients(e);
      const hasDetails = Boolean(ingredients && e.unit === "portion");
      const isExpanded = hasDetails && expandedDiaryIds.has(e.entryId);

      return `
      <div class="item-row ${hasDetails ? "has-details" : ""} ${isExpanded ? "is-expanded" : ""}">
        <div class="item-top">
          <div class="item-main ${hasDetails ? "is-expandable" : ""}" ${hasDetails ? `data-action="toggle-diary-details" data-id="${escapeHtml(e.entryId)}" role="button" aria-expanded="${isExpanded}"` : ""}>
            <div class="item-title">
              <span>${escapeHtml(e.name)}</span>
              ${hasDetails ? `<span class="mini-pill is-toggle">${ingredients.length} ingr. ${icon("chevronDown", 11, "pill-chevron")}</span>` : ""}
              ${e.brand ? `<span class="item-brand">${escapeHtml(e.brand)}</span>` : ""}
            </div>
            <div class="item-sub">
              <span class="item-sub-kcal">${Math.round(e.kcal)} kcal</span>
              <span>${qtyLabel}</span>
              <span>P ${e.prot} · C ${e.carb} · G ${e.fat}</span>
            </div>
          </div>
          <div class="item-actions">
            <button type="button" class="icon-btn subtle" data-action="edit-log" data-id="${escapeHtml(e.entryId)}" aria-label="Modifica">
              ${icon("edit", 16)}
            </button>
            <button type="button" class="icon-btn subtle danger" data-action="delete-log" data-id="${escapeHtml(e.entryId)}" aria-label="Elimina">
              ${icon("trash", 16)}
            </button>
          </div>
        </div>
        ${hasDetails ? `<div class="${isExpanded ? "" : "hidden"}" data-details-for="${escapeHtml(e.entryId)}">${renderIngredientsBreakdown(ingredients, qtyVal)}</div>` : ""}
      </div>`;
    })
    .join("");
}

// --- RENDERING DATABASE LOCALE ---
function renderDbList() {
  const allFoods = Object.values(getFoodsDb()).sort((a, b) =>
    (b.updatedAt || "").localeCompare(a.updatedAt || "")
  );
  $("db-count").textContent = allFoods.length;

  const q = $("db-search").value.trim().toLowerCase();
  const filtered = q
    ? allFoods.filter(
        (f) =>
          (f.name || "").toLowerCase().includes(q) ||
          (f.brand || "").toLowerCase().includes(q) ||
          (f.barcode || "").toLowerCase().includes(q)
      )
    : allFoods;

  const listEl = $("db-list");
  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${q ? "Nessun risultato." : "Archivio vuoto."}</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((f) => {
      const isPortion = f.unit === "portion";
      const ingredients =
        isPortion && Array.isArray(f.ingredients) && f.ingredients.length > 0
          ? f.ingredients
          : null;
      const isExpanded = Boolean(ingredients && expandedDbIds.has(f.id));
      return `
      <div class="item-row ${ingredients ? "has-details" : ""} ${isExpanded ? "is-expanded" : ""}">
        <div class="item-top">
          <div class="item-main ${ingredients ? "is-expandable" : ""}" ${ingredients ? `data-action="toggle-db-details" data-id="${escapeHtml(f.id)}" role="button" aria-expanded="${isExpanded}"` : ""}>
            <div class="item-title">
              <span>${escapeHtml(f.name)}</span>
              ${
                ingredients
                  ? `<span class="mini-pill is-toggle">${ingredients.length} ingr. ${icon("chevronDown", 11, "pill-chevron")}</span>`
                  : isPortion
                    ? `<span class="mini-pill">Porzione</span>`
                    : ""
              }
              ${f.brand ? `<span class="item-brand">${escapeHtml(f.brand)}</span>` : ""}
            </div>
            <div class="item-sub">
              <span class="item-sub-kcal">${f.kcal100} kcal</span>
              <span>${isPortion ? "/porz." : "/100g"}</span>
              <span>P ${f.prot100} · C ${f.carb100} · G ${f.fat100}</span>
            </div>
            ${
              f.barcode
                ? `<div class="item-barcode">${icon("barcode", 12)}<span>${escapeHtml(f.barcode)}</span></div>`
                : ""
            }
          </div>
          <div class="item-actions">
            <button type="button" class="icon-btn accent" data-action="quick-log" data-id="${escapeHtml(f.id)}" aria-label="Aggiungi al diario">
              ${icon("plus", 16)}
            </button>
            <button type="button" class="icon-btn subtle" data-action="edit-food" data-id="${escapeHtml(f.id)}" aria-label="Modifica alimento">
              ${icon("edit", 16)}
            </button>
            <button type="button" class="icon-btn subtle danger" data-action="delete-food" data-id="${escapeHtml(f.id)}" aria-label="Elimina alimento">
              ${icon("trash", 16)}
            </button>
          </div>
        </div>
        ${ingredients ? `<div class="${isExpanded ? "" : "hidden"}" data-details-for="${escapeHtml(f.id)}">${renderIngredientsBreakdown(ingredients, 1)}</div>` : ""}
      </div>`;
    })
    .join("");
}

// --- IMPOSTAZIONI & SYNC UI ---
function updateGoalsCalcHint() {
  const p = parseNum($("set-goal-prot").value);
  const c = parseNum($("set-goal-carb").value);
  const f = parseNum($("set-goal-fat").value);
  const sum = Math.round(p * 4 + c * 4 + f * 9);
  $("goals-calc-hint").textContent = `Stima dai macro: ${sum} kcal`;
}

function renderSettingsStats() {
  const { foodsCount, daysCount } = getStats();
  $("stat-foods").textContent = foodsCount;
  $("stat-days").textContent = daysCount;
  $("stat-persist").textContent =
    storagePersisted === true ? "Protetto" : storagePersisted === false ? "Standard" : "—";
  $("app-version").textContent = appVersion;
}

function renderSettings() {
  const g = getGoals();
  $("set-goal-kcal").value = g.kcal;
  $("set-goal-prot").value = g.prot;
  $("set-goal-carb").value = g.carb;
  $("set-goal-fat").value = g.fat;
  updateGoalsCalcHint();
  renderSettingsStats();
  renderSyncUI(getSyncState());
  querySwVersion();
}

function renderSyncUI(state) {
  const headerPill = $("header-sync-btn");
  const headerText = $("header-sync-text");
  const banner = $("sync-banner");
  const bannerText = $("sync-banner-text");

  headerPill.className = "status-pill";
  if (state.status === "disconnected") {
    headerPill.classList.add("hidden");
  } else if (state.status === "ok") {
    headerPill.classList.add("is-ok");
    headerText.textContent = "Sync";
  } else if (state.status === "syncing") {
    headerPill.classList.add("is-syncing");
    headerText.textContent = "Salvo";
  } else if (state.status === "pending") {
    headerPill.classList.add("is-pending");
    headerText.textContent = "Sync";
  } else {
    headerPill.classList.add("pill-warning");
    headerText.textContent = "Errore";
  }

  if (state.status === "pending" && state.folderName) {
    bannerText.textContent = `Riattiva sync con "${state.folderName}"`;
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }

  $("sync-unsupported-msg").classList.toggle("hidden", state.supported);
  $("sync-supported-controls").classList.toggle("hidden", !state.supported);

  const badge = $("sync-status-badge");
  badge.className = "source-tag";
  if (state.status === "ok") {
    badge.classList.add("tag-local");
    badge.textContent = "Attiva";
  } else if (state.status === "syncing") {
    badge.classList.add("tag-off");
    badge.textContent = "Sync...";
  } else if (state.status === "pending") {
    badge.classList.add("tag-new");
    badge.textContent = "Permesso richiesto";
  } else if (state.status === "error") {
    badge.classList.add("tag-err");
    badge.textContent = "Errore";
  } else {
    badge.classList.add("tag-muted");
    badge.textContent = "Non attiva";
  }

  const connected = state.status !== "disconnected";
  $("sync-folder-info").classList.toggle("hidden", !connected);
  $("btn-sync-now").classList.toggle("hidden", !connected);
  $("sync-extra-controls").classList.toggle("hidden", !connected);
  $("btn-connect-label").textContent = connected ? "Cambia cartella" : "Scegli cartella";

  if (connected) {
    $("sync-folder-name").textContent = state.folderName || "—";
    $("sync-last-time").textContent = formatTimeShort(state.lastSyncAt);
    $("toggle-autosync").checked = state.autoSyncEnabled;
  }
}

function updateOnlineStatus() {
  $("offline-badge").classList.toggle("hidden", navigator.onLine);
}

function refreshAllViews() {
  renderDiary();
  if ($("tab-db").classList.contains("active")) renderDbList();
  if ($("tab-settings").classList.contains("active")) renderSettings();
}

// --- EVENT LISTENERS & DELEGATION ---
function bindEvents() {
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("header-sync-btn").addEventListener("click", async () => {
    const st = getSyncState();
    if (st.status === "pending") {
      const ok = await resumeFolderPermission();
      if (ok) showToast("Sync riattivata");
    } else {
      switchTab("settings");
    }
  });

  $("btn-banner-resume").addEventListener("click", async () => {
    try {
      const ok = await resumeFolderPermission();
      if (ok) showToast("Cartella sincronizzata");
    } catch (_) {
      showToast("Permesso negato");
    }
  });

  // Date controls
  $("btn-prev-day").addEventListener("click", () => stepDate(-1));
  $("btn-next-day").addEventListener("click", () => stepDate(1));
  $("btn-today").addEventListener("click", goToday);
  $("current-date").addEventListener("change", () => {
    exitComposeMode();
    expandedDiaryIds.clear();
    renderDiary();
  });

  // Tap sulle barre del grafico 7 giorni
  $("week-chart").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-week-date]");
    if (!btn) return;
    goToDate(btn.dataset.weekDate);
  });

  // Selezione rapida dal Diario -> apre il Compositore precompilato
  $("btn-toggle-compose").addEventListener("click", () => {
    if (isComposeMode) {
      exitComposeMode();
      renderDiary();
    } else {
      enterComposeMode();
    }
  });
  $("btn-compose-cancel").addEventListener("click", () => {
    exitComposeMode();
    renderDiary();
  });
  $("btn-compose-save").addEventListener("click", openComposerFromDiary);

  // Compositore di Piatti
  $("btn-close-composer").addEventListener("click", closeComposer);
  $("composer-backdrop").addEventListener("click", (e) => {
    if (e.target === $("composer-backdrop")) closeComposer();
  });
  $("composer-search").addEventListener("input", renderComposerCatalog);
  $("btn-composer-save").addEventListener("click", handleSaveComposer);

  $("btn-composer-manual").addEventListener("click", () => {
    if (!composerEditFoodId) return;
    const food = getFoodsDb()[composerEditFoodId];
    const totals = computeComposerTotals();
    const name = $("composer-name").value.trim() || food?.name || "";
    closeComposer();
    openEditor(
      {
        id: composerEditFoodId,
        unit: "portion",
        barcode: "",
        name,
        brand: "",
        kcal100: totals.kcal,
        prot100: totals.prot,
        carb100: totals.carb,
        fat100: totals.fat
      },
      "local",
      "db-only"
    );
  });

  // Aggiornamento quantità in-place (senza perdere focus tastiera su Android)
  $("composer-selected-list").addEventListener("input", (e) => {
    const input = e.target.closest("[data-qty-uid]");
    if (!input) return;
    const uid = input.dataset.qtyUid;
    const item = composerItems.find((i) => i.uid === uid);
    if (!item) return;
    item.qty = input.value;
    const t = computeIngredientTotals(item);
    const subEl = $("composer-selected-list").querySelector(`[data-ing-sub="${CSS.escape(uid)}"]`);
    if (subEl) {
      subEl.textContent = `${Math.round(t.kcal)} kcal · P ${round1(t.prot)} · C ${round1(t.carb)} · G ${round1(t.fat)}`;
    }
    updateComposerTotalsUI();
  });

  $("composer-selected-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-uid]");
    if (!btn) return;
    const uid = btn.dataset.removeUid;
    composerItems = composerItems.filter((i) => i.uid !== uid);
    renderComposerSelected();
    renderComposerCatalog();
  });

  $("composer-catalog-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-add-food-id]");
    if (!btn || btn.disabled) return;
    const food = getFoodsDb()[btn.dataset.addFoodId];
    if (!food) return;
    const isPortion = food.unit === "portion";
    const newItem = {
      uid: genId("ing"),
      foodId: food.id,
      name: food.name,
      brand: food.brand || "",
      unit: isPortion ? "portion" : "100g",
      qty: isPortion ? 1 : 100,
      kcal100: round1(food.kcal100),
      prot100: round1(food.prot100),
      carb100: round1(food.carb100),
      fat100: round1(food.fat100)
    };
    composerItems.push(newItem);
    renderComposerSelected();
    renderComposerCatalog();

    const qtyInput = $("composer-selected-list").querySelector(`[data-qty-uid="${CSS.escape(newItem.uid)}"]`);
    if (qtyInput) {
      qtyInput.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });

  // Diary action buttons
  $("btn-open-scanner").addEventListener("click", openScanner);
  $("btn-open-quick").addEventListener("click", openQuickEntry);
  $("btn-open-custom").addEventListener("click", () => openNewCustomFood("log"));
  $("btn-close-scanner").addEventListener("click", closeScanner);
  $("btn-manual-barcode").addEventListener("click", handleManualBarcode);
  $("manual-barcode").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleManualBarcode();
  });
  $("scan-file-input").addEventListener("change", handleScanFile);

  // Editor bottom sheet
  $("btn-close-editor").addEventListener("click", closeEditor);
  $("editor-backdrop").addEventListener("click", (e) => {
    if (e.target === $("editor-backdrop")) closeEditor();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("composer-backdrop").classList.contains("hidden")) closeComposer();
      else if (!$("editor-backdrop").classList.contains("hidden")) closeEditor();
    }
  });

  $("unit-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn || btn.dataset.unit === editorUnit) return;
    applyUnitUI(btn.dataset.unit, true);
  });

  $("btn-refetch-off").addEventListener("click", handleRefetchOff);
  $("btn-save-food").addEventListener("click", handleSaveFood);
  ["edit-kcal100", "edit-prot100", "edit-carb100", "edit-fat100", "edit-grams"].forEach((id) => {
    $(id).addEventListener("input", updateLivePreview);
  });
  $("quick-grams").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-qty]");
    if (!btn) return;
    $("edit-grams").value = btn.dataset.qty;
    updateLivePreview();
  });

  // Delegation: Diario
  $("diary-list").addEventListener("click", (e) => {
    const target = e.target.closest("[data-action]");
    if (!target) return;
    const { action, id } = target.dataset;
    const dateStr = getActiveDate();

    if (action === "toggle-select") {
      if (selectedLogIds.has(id)) selectedLogIds.delete(id);
      else selectedLogIds.add(id);
      renderDiary();
      return;
    }

    if (action === "toggle-diary-details") {
      if (expandedDiaryIds.has(id)) expandedDiaryIds.delete(id);
      else expandedDiaryIds.add(id);
      const row = target.closest(".item-row");
      const open = expandedDiaryIds.has(id);
      row?.classList.toggle("is-expanded", open);
      target.setAttribute("aria-expanded", String(open));
      row?.querySelector(`[data-details-for="${CSS.escape(id)}"]`)?.classList.toggle("hidden", !open);
      return;
    }

    if (action === "edit-log") {
      const entry = (getLogsDb()[dateStr] || []).find((i) => i.entryId === id);
      if (!entry) return;
      const inDb = Boolean(entry.foodId && getFoodsDb()[entry.foodId]);
      openEditor(
        {
          id: entry.foodId || "",
          unit: entry.unit || "100g",
          barcode: entry.barcode || "",
          name: entry.name,
          brand: entry.brand || "",
          kcal100: entry.kcal100,
          prot100: entry.prot100,
          carb100: entry.carb100,
          fat100: entry.fat100
        },
        inDb ? "local" : "quick",
        entry.unit === "portion" && !inDb ? "quick-log" : "log",
        entry
      );
    } else if (action === "delete-log") {
      if (deleteLogEntry(dateStr, id)) {
        expandedDiaryIds.delete(id);
        renderDiary();
        showToast("Voce eliminata");
      }
    }
  });

  // DB tab
  $("btn-db-compose").addEventListener("click", () => openComposer());
  $("btn-db-new").addEventListener("click", () => openNewCustomFood("db-only"));
  $("db-search").addEventListener("input", renderDbList);

  // Delegation: Database alimenti
  $("db-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const { action, id } = btn.dataset;

    if (action === "toggle-db-details") {
      if (expandedDbIds.has(id)) expandedDbIds.delete(id);
      else expandedDbIds.add(id);
      const row = btn.closest(".item-row");
      const open = expandedDbIds.has(id);
      row?.classList.toggle("is-expanded", open);
      btn.setAttribute("aria-expanded", String(open));
      row?.querySelector(`[data-details-for="${CSS.escape(id)}"]`)?.classList.toggle("hidden", !open);
      return;
    }

    const food = getFoodsDb()[id];

    if (action === "quick-log" && food) {
      switchTab("diary");
      openEditor(food, "local", "log");
    } else if (action === "edit-food" && food) {
      if (food.unit === "portion" && Array.isArray(food.ingredients) && food.ingredients.length > 0) {
        openComposer({
          editFoodId: food.id,
          name: food.name,
          items: food.ingredients.map((ing) => ({ ...ing, uid: genId("ing") }))
        });
      } else {
        openEditor(food, "local", "db-only");
      }
    } else if (action === "delete-food") {
      if (deleteFood(id)) {
        expandedDbIds.delete(id);
        renderDbList();
        renderSettingsStats();
        showToast("Alimento eliminato");
      }
    }
  });

  // Settings: Sync cartella
  $("btn-connect-folder").addEventListener("click", async () => {
    try {
      const res = await connectFolder();
      if (res.ok) {
        showToast(res.mergedChanged ? "Cartella collegata e dati fusi" : "Cartella collegata");
      }
    } catch (err) {
      if (err && err.name === "AbortError") return;
      showToast("Impossibile accedere alla cartella");
    }
  });

  $("btn-sync-now").addEventListener("click", async () => {
    const res = await syncNow();
    if (res.ok) {
      showToast(res.mergedChanged ? "Sincronizzato (nuovi dati importati)" : "Già aggiornato");
    } else if (!res.pending) {
      showToast("Errore durante la sincronizzazione");
    }
  });

  $("toggle-autosync").addEventListener("change", (e) => {
    setAutoSyncEnabled(e.target.checked);
  });

  $("btn-disconnect-folder").addEventListener("click", async () => {
    await disconnectFolder();
    showToast("Cartella scollegata");
  });

  // Settings: Goals
  ["set-goal-prot", "set-goal-carb", "set-goal-fat"].forEach((id) => {
    $(id).addEventListener("input", updateGoalsCalcHint);
  });
  $("btn-save-goals").addEventListener("click", () => {
    saveGoals({
      kcal: parseNum($("set-goal-kcal").value),
      prot: parseNum($("set-goal-prot").value),
      carb: parseNum($("set-goal-carb").value),
      fat: parseNum($("set-goal-fat").value)
    });
    renderDiary();
    showToast("Obiettivi salvati");
  });

  // Backup manuale
  $("btn-export-json").addEventListener("click", () => {
    downloadManualBackup();
    showToast("Backup esportato");
  });

  $("import-json-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const changed = await importManualBackup(file);
      showToast(changed ? "Backup importato e fuso" : "Nessuna novità nel backup");
    } catch (_) {
      showToast("File JSON non valido");
    }
  });

  // Pulsante aggiornamento forzato in Impostazioni
  $("btn-force-update").addEventListener("click", handleManualUpdate);

  // Stato rete, check aggiornamenti e sicurezza fotocamera in background
  window.addEventListener("online", () => {
    updateOnlineStatus();
    swReg?.update().catch(() => {});
  });
  window.addEventListener("offline", updateOnlineStatus);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      closeScanner();
    } else if (navigator.onLine) {
      swReg?.update().catch(() => {});
    }
  });
}

// --- BOOT ---
async function init() {
  hydrateIcons();
  setOnChangeListener(() => scheduleAutoSync());
  setSyncCallbacks({
    onStatus: renderSyncUI,
    onMerged: () => {
      refreshAllViews();
      showToast("Database locale aggiornato");
    }
  });

  bindEvents();
  updateOnlineStatus();
  goToday();
  setupServiceWorker();

  storagePersisted = await initPersistentStorage();
  await initFolderSync();
  await checkRepoSeedDb();
}


init();
