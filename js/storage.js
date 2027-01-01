import { round1, genId } from "./utils.js";

// Chiavi compatibili con le versioni precedenti (nessuna perdita di dati)
const KEY_FOODS = "macrotrack_foods_v1";
const KEY_LOGS = "macrotrack_logs_v1";
const KEY_GOALS = "macrotrack_goals_v1";
const KEY_META = "macrotrack_meta_v2";

const DEFAULT_GOALS = { kcal: 2000, prot: 150, carb: 220, fat: 65 };

let onChangeListener = null;

export function setOnChangeListener(fn) {
  onChangeListener = fn;
}

function notifyChange() {
  if (typeof onChangeListener === "function") {
    onChangeListener();
  }
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function getFoodsDb() {
  return readJson(KEY_FOODS, {});
}

export function getLogsDb() {
  return readJson(KEY_LOGS, {});
}

export function getGoals() {
  return { ...DEFAULT_GOALS, ...readJson(KEY_GOALS, {}) };
}

export function getMeta() {
  const m = readJson(KEY_META, {});
  return {
    goalsUpdatedAt: m.goalsUpdatedAt || "",
    deletedFoods: m.deletedFoods && typeof m.deletedFoods === "object" ? m.deletedFoods : {},
    deletedLogs: m.deletedLogs && typeof m.deletedLogs === "object" ? m.deletedLogs : {},
    autoSyncEnabled: m.autoSyncEnabled !== false,
    lastSyncAt: m.lastSyncAt || ""
  };
}

export function updateMeta(patch) {
  const next = { ...getMeta(), ...patch };
  writeJson(KEY_META, next);
  return next;
}

export function findFoodByBarcode(rawBarcode) {
  const barcode = String(rawBarcode || "").trim();
  if (!barcode) return null;
  const db = getFoodsDb();
  return db[barcode] || Object.values(db).find((f) => f && f.barcode === barcode) || null;
}

export function saveFood(foodData, previousId = "") {
  const now = new Date().toISOString();
  const db = getFoodsDb();
  const meta = getMeta();
  const unit = foodData.unit === "portion" ? "portion" : "100g";
  const barcode = String(foodData.barcode || "").trim();
  const foodId = barcode || previousId || genId(unit === "portion" ? "meal" : "custom");

  if (previousId && previousId !== foodId && db[previousId]) {
    delete db[previousId];
    meta.deletedFoods[previousId] = now;
  }

  // Quando unit === "portion", kcal100/prot100/carb100/fat100 rappresentano 1 porzione fissa
  const saved = {
    id: foodId,
    unit,
    barcode,
    name: String(foodData.name || "").trim(),
    brand: String(foodData.brand || "").trim(),
    kcal100: round1(foodData.kcal100),
    prot100: round1(foodData.prot100),
    carb100: round1(foodData.carb100),
    fat100: round1(foodData.fat100),
    updatedAt: now
  };

  if (Array.isArray(foodData.ingredients) && foodData.ingredients.length > 0) {
    saved.ingredients = foodData.ingredients.map((ing) => ({
      foodId: ing.foodId || "",
      name: String(ing.name || "").trim(),
      brand: String(ing.brand || "").trim(),
      unit: ing.unit === "portion" ? "portion" : "100g",
      qty: round1(ing.qty),
      kcal100: round1(ing.kcal100),
      prot100: round1(ing.prot100),
      carb100: round1(ing.carb100),
      fat100: round1(ing.fat100)
    }));
  }

  db[foodId] = saved;
  delete meta.deletedFoods[foodId];

  writeJson(KEY_FOODS, db);
  writeJson(KEY_META, meta);
  notifyChange();
  return saved;
}

export function deleteFood(foodId) {
  const db = getFoodsDb();
  if (!db[foodId]) return false;
  const now = new Date().toISOString();
  const meta = getMeta();
  delete db[foodId];
  meta.deletedFoods[foodId] = now;
  writeJson(KEY_FOODS, db);
  writeJson(KEY_META, meta);
  notifyChange();
  return true;
}

export function saveLogEntry(dateStr, entryData, existingEntryId = "") {
  const now = new Date().toISOString();
  const logs = getLogsDb();
  const meta = getMeta();
  if (!Array.isArray(logs[dateStr])) logs[dateStr] = [];

  const unit = entryData.unit === "portion" ? "portion" : "100g";
  const entryId = existingEntryId || genId("log");
  const qty = round1(entryData.qty ?? entryData.grams ?? (unit === "portion" ? 1 : 100));
  const factor = unit === "portion" ? qty : qty / 100;

  const entry = {
    entryId,
    foodId: entryData.foodId || "",
    unit,
    barcode: String(entryData.barcode || "").trim(),
    name: String(entryData.name || "").trim(),
    brand: String(entryData.brand || "").trim(),
    qty,
    grams: qty,
    kcal100: round1(entryData.kcal100),
    prot100: round1(entryData.prot100),
    carb100: round1(entryData.carb100),
    fat100: round1(entryData.fat100),
    kcal: round1(entryData.kcal100 * factor),
    prot: round1(entryData.prot100 * factor),
    carb: round1(entryData.carb100 * factor),
    fat: round1(entryData.fat100 * factor),
    updatedAt: now
  };

  if (Array.isArray(entryData.ingredients) && entryData.ingredients.length > 0) {
    entry.ingredients = entryData.ingredients.map((ing) => ({
      foodId: ing.foodId || "",
      name: String(ing.name || "").trim(),
      brand: String(ing.brand || "").trim(),
      unit: ing.unit === "portion" ? "portion" : "100g",
      qty: round1(ing.qty),
      kcal100: round1(ing.kcal100),
      prot100: round1(ing.prot100),
      carb100: round1(ing.carb100),
      fat100: round1(ing.fat100)
    }));
  }

  const idx = logs[dateStr].findIndex((i) => i.entryId === entryId);
  if (idx >= 0) logs[dateStr][idx] = entry;
  else logs[dateStr].push(entry);

  delete meta.deletedLogs[entryId];
  writeJson(KEY_LOGS, logs);
  writeJson(KEY_META, meta);
  notifyChange();
  return entry;
}

export function deleteLogEntry(dateStr, entryId) {
  const logs = getLogsDb();
  if (!Array.isArray(logs[dateStr])) return false;
  const before = logs[dateStr].length;
  logs[dateStr] = logs[dateStr].filter((i) => i.entryId !== entryId);
  if (logs[dateStr].length === before) return false;
  if (logs[dateStr].length === 0) delete logs[dateStr];

  const meta = getMeta();
  meta.deletedLogs[entryId] = new Date().toISOString();
  writeJson(KEY_LOGS, logs);
  writeJson(KEY_META, meta);
  notifyChange();
  return true;
}

export function saveGoals(newGoals) {
  const clean = {
    kcal: Math.max(100, Math.round(newGoals.kcal || DEFAULT_GOALS.kcal)),
    prot: Math.max(0, round1(newGoals.prot ?? DEFAULT_GOALS.prot)),
    carb: Math.max(0, round1(newGoals.carb ?? DEFAULT_GOALS.carb)),
    fat: Math.max(0, round1(newGoals.fat ?? DEFAULT_GOALS.fat))
  };
  writeJson(KEY_GOALS, clean);
  updateMeta({ goalsUpdatedAt: new Date().toISOString() });
  notifyChange();
  return clean;
}

export function exportSnapshot() {
  const meta = getMeta();
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    foods: getFoodsDb(),
    logs: getLogsDb(),
    goals: getGoals(),
    meta: {
      goalsUpdatedAt: meta.goalsUpdatedAt,
      deletedFoods: meta.deletedFoods,
      deletedLogs: meta.deletedLogs
    }
  };
}

export function mergeSnapshot(incoming) {
  if (!incoming || typeof incoming !== "object") return { changed: false };

  const localFoods = getFoodsDb();
  const localLogs = getLogsDb();
  const localGoals = getGoals();
  const localMeta = getMeta();

  const incFoods = incoming.foods && typeof incoming.foods === "object" ? incoming.foods : {};
  const incLogs = incoming.logs && typeof incoming.logs === "object" ? incoming.logs : {};
  const incMeta = incoming.meta && typeof incoming.meta === "object" ? incoming.meta : {};
  const incDelFoods = incMeta.deletedFoods && typeof incMeta.deletedFoods === "object" ? incMeta.deletedFoods : {};
  const incDelLogs = incMeta.deletedLogs && typeof incMeta.deletedLogs === "object" ? incMeta.deletedLogs : {};

  let changed = false;

  for (const [id, food] of Object.entries(incFoods)) {
    if (!food || typeof food !== "object" || !food.name) continue;
    const incTime = food.updatedAt || "";
    const delTime = localMeta.deletedFoods[id] || "";
    if (delTime && delTime >= incTime) continue;

    const existing = localFoods[id];
    const exTime = existing ? existing.updatedAt || "" : "";
    if (!existing || incTime > exTime) {
      localFoods[id] = { ...food, id: food.id || id };
      delete localMeta.deletedFoods[id];
      changed = true;
    }
  }

  for (const [id, delTime] of Object.entries(incDelFoods)) {
    if (!delTime) continue;
    if (!localMeta.deletedFoods[id] || delTime > localMeta.deletedFoods[id]) {
      localMeta.deletedFoods[id] = delTime;
    }
    const existing = localFoods[id];
    if (existing && delTime >= (existing.updatedAt || "")) {
      delete localFoods[id];
      changed = true;
    }
  }

  for (const [dateStr, entries] of Object.entries(incLogs)) {
    if (!Array.isArray(entries)) continue;
    const currentList = Array.isArray(localLogs[dateStr]) ? localLogs[dateStr] : [];
    const byId = new Map(currentList.map((e) => [e.entryId, e]));

    for (const item of entries) {
      if (!item || typeof item !== "object" || !item.entryId) continue;
      const incTime = item.updatedAt || "";
      const delTime = localMeta.deletedLogs[item.entryId] || "";
      if (delTime && delTime >= incTime) continue;

      const existing = byId.get(item.entryId);
      const exTime = existing ? existing.updatedAt || "" : "";
      if (!existing || incTime > exTime) {
        byId.set(item.entryId, item);
        delete localMeta.deletedLogs[item.entryId];
        changed = true;
      }
    }
    if (byId.size > 0) {
      localLogs[dateStr] = Array.from(byId.values());
    }
  }

  for (const [entryId, delTime] of Object.entries(incDelLogs)) {
    if (!delTime) continue;
    if (!localMeta.deletedLogs[entryId] || delTime > localMeta.deletedLogs[entryId]) {
      localMeta.deletedLogs[entryId] = delTime;
    }
    for (const [dateStr, list] of Object.entries(localLogs)) {
      if (!Array.isArray(list)) continue;
      const filtered = list.filter((item) => {
        if (item.entryId !== entryId) return true;
        if (delTime >= (item.updatedAt || "")) {
          changed = true;
          return false;
        }
        return true;
      });
      if (filtered.length > 0) localLogs[dateStr] = filtered;
      else delete localLogs[dateStr];
    }
  }

  let nextGoals = localGoals;
  const incGoalsTime = incMeta.goalsUpdatedAt || "";
  if (incoming.goals && typeof incoming.goals === "object") {
    const localHasTime = Boolean(localMeta.goalsUpdatedAt);
    if ((!localHasTime && !incGoalsTime && Object.keys(localFoods).length === 0) || incGoalsTime > (localMeta.goalsUpdatedAt || "")) {
      nextGoals = { ...DEFAULT_GOALS, ...incoming.goals };
      if (incGoalsTime) localMeta.goalsUpdatedAt = incGoalsTime;
      changed = true;
    }
  }

  if (changed) {
    writeJson(KEY_FOODS, localFoods);
    writeJson(KEY_LOGS, localLogs);
    writeJson(KEY_GOALS, nextGoals);
    writeJson(KEY_META, localMeta);
  }

  return { changed };
}

export function getStats() {
  const foodsCount = Object.keys(getFoodsDb()).length;
  const daysCount = Object.values(getLogsDb()).filter((arr) => Array.isArray(arr) && arr.length > 0).length;
  return { foodsCount, daysCount };
}
