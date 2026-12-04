"use strict";

const STORAGE_KEY = "evidenceMytí.v1";
const DEFAULT_TYPES = ["GS", "B+", "UNI", "Ostatní"];
const DEFAULT_SUBTYPES = ["Podtyp 1", "Podtyp 2", "Podtyp 3"];
const OPERATORS = ["Milan Jordán", "Jiřina Dlouhá", "Pavel Filo", "Kateřina Apfelthalerová"];
const BOARD_IDS = ["board1", "board2", "board3", "board4", "board5"];

let state;
let currentRole = "";
let queuedCycle = null;
let numpadTarget = null;
let textKeyboardTarget = null;
let textKeyboardPassword = false;
let textKeyboardOriginalInputMode = null;
let textKeyboardShift = true;
let keyboardDrag = null;
let editingRecord = null;
let itemSequence = 0;

const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);

function defaultState() {
  return {
    version: 1,
    users: null,
    cycles: [],
    checks: [],
    nextCycle: 1,
    pendingCheckCycleId: null,
    types: [...DEFAULT_TYPES],
    subtypes: [...DEFAULT_SUBTYPES],
    settings: { controlBeforeNextCycle: true }
  };
}

function validState(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.cycles) ||
      !Array.isArray(value.checks) || !Array.isArray(value.types) ||
      !Array.isArray(value.subtypes) || !Number.isSafeInteger(value.nextCycle) ||
      value.nextCycle < 1 || !value.settings || typeof value.settings !== "object") return false;
  const cycleIds = value.cycles.map((cycle) => cycle && cycle.id);
  const maxCycleId = cycleIds.reduce((max, id) => Number.isSafeInteger(id) ? Math.max(max, id) : max, 0);
  return cycleIds.every((id) => Number.isSafeInteger(id) && id > 0) &&
    new Set(cycleIds).size === cycleIds.length && value.nextCycle > maxCycleId &&
    (value.pendingCheckCycleId === null || cycleIds.includes(value.pendingCheckCycleId)) &&
    value.cycles.every((cycle) => Array.isArray(cycle.items) &&
      cycle.items.every((item) => item && typeof item.type === "string" && typeof item.subtype === "string" &&
        Number.isSafeInteger(Number(item.qty)) && Number(item.qty) > 0)) &&
    Array.isArray(value.checks) && value.checks.every((check) =>
      check && Number.isSafeInteger(check.cycleId) && Array.isArray(check.boards) && check.boards.length === 5 &&
      check.boards.every((board) => board === "OK" || board === "NOK")
    ) &&
    Array.isArray(value.types) && value.types.every((type) => typeof type === "string") &&
    Array.isArray(value.subtypes) && value.subtypes.every((subtype) => typeof subtype === "string") &&
    (value.users === null || (value.users && ["admin", "operator"].every((role) =>
      value.users[role] && typeof value.users[role].salt === "string" && typeof value.users[role].hash === "string"
    )));
}

function persist() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function transact(change) {
  const before = JSON.stringify(state);
  try {
    change();
    persist();
  } catch (error) {
    state = JSON.parse(before);
    throw error;
  }
}

function setMessage(id, message) {
  $(id).textContent = message;
}

function showScreen(id) {
  ["setupScreen", "loginScreen", "mainScreen"].forEach((screenId) => {
    $(screenId).hidden = screenId !== id;
  });
}

function showError(error, id = "status") {
  const text = error && error.message ? error.message : String(error);
  setMessage(id, `Chyba: ${text}`);
}

function dateToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function detectShift(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 6 && hour < 14) return "Ranní";
  if (hour >= 14 && hour < 22) return "Odpolední";
  return "Noční";
}

function shiftHours(name) {
  if (name === "Ranní") return "06:00–14:00";
  if (name === "Odpolední") return "14:00–22:00";
  return "22:00–06:00";
}

function updateShiftBadge() {
  const shift = detectShift();
  $("shiftBadge").innerHTML = `● ${escapeHtml(shift)} směna <span>${shiftHours(shift)}</span>`;
}

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password, salt) {
  if (!crypto.subtle || !window.TextEncoder) {
    throw new Error("Pro bezpečné nastavení hesel otevři aplikaci přes HTTPS nebo localhost.");
  }
  const saltBytes = salt ? Uint8Array.from(atob(salt), (char) => char.charCodeAt(0)) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: saltBytes, iterations: 120000, hash: "SHA-256" }, key, 256);
  return { salt: salt || btoa(String.fromCharCode(...saltBytes)), hash: toHex(bits) };
}

function equalHash(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function optionsHtml(values, placeholder, selected = "") {
  return `<option value="">${escapeHtml(placeholder)}</option>${values.map((value) =>
    `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(value)}</option>`
  ).join("")}`;
}

function addItem(values = {}) {
  itemSequence += 1;
  const row = document.createElement("tr");
  row.dataset.rowId = `item-${itemSequence}`;
  row.innerHTML = `
    <td><select class="item-type" aria-label="Typ">${optionsHtml(state.types, "Vyber typ...", values.type || "")}</select></td>
    <td><select class="item-subtype" aria-label="Podtyp">${optionsHtml(state.subtypes, "Vyber podtyp...", values.subtype || "")}</select></td>
    <td><input id="qty-${itemSequence}" class="item-qty" type="text" inputmode="none" value="${escapeHtml(values.qty ?? 1)}" readonly aria-label="Množství, klepnutím otevřete klávesnici" data-numpad="Množství"></td>
    <td><button class="btn danger small-btn" type="button" data-action="remove-item" data-row="${row.dataset.rowId}">Odebrat</button></td>`;
  $("itemBody").appendChild(row);
}

function resetItems() {
  $("itemBody").replaceChildren();
  itemSequence = 0;
  addItem();
}

function getOperator() {
  const selected = $("operator").value;
  return (selected === "__other__" ? $("operatorManual").value : selected).trim();
}

function toggleManualOperator() {
  const manual = $("operator").value === "__other__";
  $("operatorManualWrap").hidden = !manual;
  if (!manual) $("operatorManual").value = "";
}

function getBoardOperator() {
  const selected = $("fiveOperator").value;
  return (selected === "__other__" ? $("fiveOperatorManual").value : selected).trim();
}

function fillOperatorSelect(select, selectedValue = "") {
  select.innerHTML = `<option value="">Vyber operátora...</option>${OPERATORS.map((name) =>
    `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`
  ).join("")}<option value="__other__">Zadat ručně / E číslo...</option>`;
  select.value = OPERATORS.includes(selectedValue) ? selectedValue : (selectedValue ? "__other__" : "");
}

function collectCycle() {
  const date = $("datum").value;
  const programValue = $("washProgram").value.trim();
  const operator = getOperator();
  if (!date) throw new Error("Vyplň datum.");
  if (!/^\d+$/.test(programValue)) throw new Error("Zadej platný mycí program.");
  if (!operator) throw new Error("Vyber operátora nebo zadej E číslo.");
  const items = Array.from($("itemBody").rows, (row, index) => {
    const type = row.querySelector(".item-type").value;
    const subtype = row.querySelector(".item-subtype").value;
    const qtyValue = row.querySelector(".item-qty").value;
    const qty = Number(qtyValue);
    if (!type) throw new Error(`U řádku ${index + 1} vyber typ.`);
    if (!subtype) throw new Error(`U řádku ${index + 1} vyber podtyp.`);
    if (!Number.isSafeInteger(qty) || qty < 1) throw new Error(`U řádku ${index + 1} zadej celé množství větší než 0.`);
    return { type, subtype, qty };
  });
  if (!items.length) throw new Error("Přidej alespoň jeden typ desky.");
  const now = new Date();
  return {
    id: state.nextCycle,
    date,
    washProgram: String(Number(programValue)),
    operator,
    items,
    shift: detectShift(now),
    createdAt: now.toISOString(),
    checkSummary: ""
  };
}

function saveCycle() {
  setMessage("status", "");
  let cycle;
  try {
    cycle = collectCycle();
  } catch (error) {
    showError(error);
    return;
  }
  if (state.pendingCheckCycleId !== null) {
    queuedCycle = cycle;
    openFiveCheck(state.pendingCheckCycleId, cycle.id);
    return;
  }
  commitCycle(cycle);
}

function commitCycle(cycle) {
  try {
    transact(() => {
      state.cycles.push(cycle);
      state.nextCycle = Math.max(state.nextCycle, cycle.id + 1);
      state.pendingCheckCycleId = cycle.id;
    });
    setMessage("status", `Cyklus č. ${cycle.id} uložen. Před dalším cyklem bude vyžadována kontrola 5 desek.`);
    resetItems();
    renderRecent();
    renderCounter();
    if (currentRole === "admin") refreshAdmin();
    window.setTimeout(() => setMessage("status", ""), 5000);
  } catch (error) {
    showError(error);
  }
}

function openFiveCheck(cycleId, nextCycleId) {
  const cycle = state.cycles.find((record) => record.id === cycleId);
  if (!cycle) {
    state.pendingCheckCycleId = null;
    try { persist(); } catch (error) { showError(error); return; }
    commitCycle(queuedCycle);
    queuedCycle = null;
    return;
  }
  $("fiveCycle").textContent = `Než zahájíš cyklus ${nextCycleId}, potvrď kontrolu 5 desek z předchozího cyklu ${cycle.id}.`;
  fillOperatorSelect($("fiveOperator"), cycle.operator);
  $("fiveOperatorManual").value = "";
  $("fiveOperatorManualWrap").hidden = $("fiveOperator").value !== "__other__";
  $("fiveShade").classList.remove("has-missing-five");
  BOARD_IDS.forEach((id) => { $(id).value = ""; });
  $("fiveNote").value = "";
  setMessage("fiveMsg", "");
  updateFiveSummary();
  $("fiveShade").hidden = false;
}

function updateFiveSummary() {
  const values = BOARD_IDS.map((id) => $(id).value);
  const checked = values.filter((value) => value === "OK" || value === "NOK").length;
  const ok = values.filter((value) => value === "OK").length;
  const nok = values.filter((value) => value === "NOK").length;
  const highlightMissing = $("fiveShade").classList.contains("has-missing-five");
  BOARD_IDS.forEach((id, index) => {
    const board = $(id).closest(".five-board");
    const isOk = values[index] === "OK";
    const isNok = values[index] === "NOK";
    board.classList.toggle("is-ok", isOk);
    board.classList.toggle("is-nok", isNok);
    board.classList.toggle("is-missing", highlightMissing && !isOk && !isNok);
  });
  const complete = checked === BOARD_IDS.length;
  $("fiveSummary").classList.toggle("is-pending", !complete);
  $("fiveSummary").classList.toggle("is-all-ok", complete && nok === 0);
  $("fiveSummary").classList.toggle("is-nok", complete && nok > 0);
  $("fiveSummary").textContent = `${checked} / 5 desek zkontrolováno\n${ok} OK | ${nok} NOK`;
  if (complete) setMessage("fiveMsg", "");
}

function cancelFiveCheck() {
  queuedCycle = null;
  $("fiveShade").hidden = true;
}

function confirmFiveCheck() {
  if (!queuedCycle) return;
  const boards = BOARD_IDS.map((id) => $(id).value);
  if (boards.some((value) => value !== "OK" && value !== "NOK")) {
    $("fiveShade").classList.add("has-missing-five");
    updateFiveSummary();
    setMessage("fiveMsg", "Vyber výsledek OK nebo NOK u všech 5 desek.");
    return;
  }
  $("fiveShade").classList.remove("has-missing-five");
  const operator = getBoardOperator();
  if (!operator) {
    setMessage("fiveMsg", "Vyber osobu, která kontrolu provedla.");
    return;
  }
  const okCount = boards.filter((value) => value === "OK").length;
  const result = okCount === 5 ? "Vyhovuje" : "Nevyhovuje";
  const checkedAt = new Date().toISOString();
  const check = {
    id: newId(),
    cycleId: state.pendingCheckCycleId,
    checkedBy: operator,
    checkedAt,
    result,
    note: $("fiveNote").value.trim(),
    boards
  };
  try {
    transact(() => {
      state.checks.push(check);
      const cycle = state.cycles.find((record) => record.id === check.cycleId);
      if (cycle) cycle.checkSummary = `${result} | ${okCount}/5 OK | ${operator}`;
      state.pendingCheckCycleId = null;
    });
    const next = queuedCycle;
    queuedCycle = null;
    $("fiveShade").hidden = true;
    renderRecent();
    if (currentRole === "admin") refreshAdmin();
    commitCycle(next);
  } catch (error) {
    showError(error, "fiveMsg");
  }
}

function renderCounter() {
  $("cycleCounter").textContent = `Dosud uložených cyklů: ${state.cycles.length}. Kontrola 5 desek se potvrdí před zahájením dalšího cyklu.`;
}

function flattenRecords() {
  return state.cycles.flatMap((cycle) => cycle.items.map((item, itemIndex) => ({
    cycle, item, itemIndex
  })));
}

function renderRecent() {
  const recent = flattenRecords().slice(-12).reverse();
  $("recentBody").innerHTML = recent.length ? recent.map(({ cycle, item }) => `
    <tr><td>${escapeHtml(cycle.id)}</td><td>${escapeHtml(cycle.date)}</td><td>${escapeHtml(cycle.washProgram)}</td>
    <td>${escapeHtml(cycle.shift)}</td><td>${escapeHtml(item.type)}</td><td>${escapeHtml(item.subtype)}</td>
    <td>${escapeHtml(cycle.operator)}</td><td>${escapeHtml(item.qty)}</td><td>${escapeHtml(cycle.checkSummary || "Čeká na kontrolu")}</td></tr>`
  ).join("") : '<tr><td colspan="9">Zatím nejsou uložené žádné záznamy.</td></tr>';
}

function showAdminPage(id, button) {
  document.querySelectorAll(".admin-page").forEach((page) => {
    page.classList.toggle("active", page.id === id);
    page.hidden = page.id !== id;
  });
  document.querySelectorAll(".tab-btn").forEach((tab) => tab.classList.toggle("active", tab === button));
  if (id === "historyPage") renderHistory();
}

function refreshAdmin() {
  if (currentRole !== "admin") return;
  renderStats();
  renderLastCheck();
  renderCatalog();
  renderHistory();
}

function startOfWeek(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = start.getDay() || 7;
  start.setDate(start.getDate() - day + 1);
  return start;
}

function parseLocalDate(value) {
  const parts = String(value).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function renderStats() {
  const now = new Date();
  const weekStart = startOfWeek(now);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const groups = {
    today: { cycles: new Set(), qty: 0 },
    week: { cycles: new Set(), qty: 0 },
    month: { cycles: new Set(), qty: 0 },
    total: { cycles: new Set(), qty: 0 }
  };
  const shifts = { Ranní: { cycles: new Set(), qty: 0 }, Odpolední: { cycles: new Set(), qty: 0 }, Noční: { cycles: new Set(), qty: 0 } };
  const types = Object.fromEntries(state.types.map((type) => [type, 0]));
  state.cycles.forEach((cycle) => {
    const day = parseLocalDate(cycle.date);
    let cycleQty = 0;
    cycle.items.forEach((item) => {
      const qty = Number(item.qty) || 0;
      cycleQty += qty;
      types[item.type] = (types[item.type] || 0) + qty;
    });
    const addTo = (group) => { group.cycles.add(cycle.id); group.qty += cycleQty; };
    addTo(groups.total);
    if (day && day.getTime() === new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) addTo(groups.today);
    if (day && day >= weekStart && day < weekEnd) addTo(groups.week);
    if (day && day.getMonth() === now.getMonth() && day.getFullYear() === now.getFullYear()) addTo(groups.month);
    if (shifts[cycle.shift]) addTo(shifts[cycle.shift]);
  });
  const formatGroup = (group) => `${group.cycles.size} / ${group.qty} ks`;
  $("sToday").textContent = formatGroup(groups.today);
  $("sWeek").textContent = formatGroup(groups.week);
  $("sMonth").textContent = formatGroup(groups.month);
  $("sTotal").textContent = formatGroup(groups.total);
  $("sShift").innerHTML = `<strong>Statistiky podle směny</strong><br>${Object.entries(shifts).map(([name, value]) =>
    `${escapeHtml(name)}: ${value.cycles.size} cyklů / ${value.qty} ks`
  ).join(" &nbsp; | &nbsp; ")}`;
  const typeEntries = Object.entries(types);
  $("sTypes").innerHTML = `<strong>Statistiky podle typu</strong><br>${typeEntries.length
    ? typeEntries.map(([name, qty]) => `${escapeHtml(name)}: <b>${qty}</b> ks`).join(" &nbsp; | &nbsp; ")
    : "Žádné typy."}`;
}

function renderLastCheck() {
  const box = $("lastCheck");
  const check = state.checks[state.checks.length - 1];
  if (!check) {
    box.className = "last-check none";
    box.textContent = "Zatím nebyla provedena žádná kontrola.";
    return;
  }
  const when = new Date(check.checkedAt).toLocaleString("cs-CZ");
  box.className = `last-check ${check.result === "Vyhovuje" ? "ok" : "bad"}`;
  box.textContent = `${check.result === "Vyhovuje" ? "✓ VYHOVUJE" : "⚠ NEVYHOVUJE"} | Cyklus ${check.cycleId} | ${check.checkedBy} | ${when}${check.note ? ` | ${check.note}` : ""}`;
}

function renderCatalog() {
  $("typesList").innerHTML = catalogRows("type", state.types);
  $("subtypesList").innerHTML = catalogRows("subtype", state.subtypes);
  const current = $("fType").value;
  $("fType").innerHTML = `<option value="">Všechny</option>${state.types.map((type) =>
    `<option value="${escapeHtml(type)}">${escapeHtml(type)}</option>`
  ).join("")}`;
  if (state.types.includes(current)) $("fType").value = current;
}

function catalogRows(kind, values) {
  if (!values.length) return "<p>Žádné položky.</p>";
  return values.map((value, index) => `<div class="catalog-row"><span>${escapeHtml(value)}</span>
    <button class="del-btn small-btn" type="button" data-action="remove-catalog" data-kind="${kind}" data-index="${index}">Smazat</button></div>`
  ).join("");
}

function addCatalog(kind) {
  if (currentRole !== "admin") return;
  const input = $(kind === "type" ? "newType" : "newSubtype");
  const value = input.value.trim();
  if (!value) return;
  const list = kind === "type" ? state.types : state.subtypes;
  if (list.some((item) => item.toLocaleLowerCase("cs-CZ") === value.toLocaleLowerCase("cs-CZ"))) {
    setMessage("settingsStatus", "Tato položka už existuje.");
    return;
  }
  try {
    transact(() => list.push(value));
    input.value = "";
    renderCatalog();
    resetItems();
    setMessage("settingsStatus", "");
  } catch (error) { showError(error, "settingsStatus"); }
}

function removeCatalog(kind, index) {
  if (currentRole !== "admin") return;
  const list = kind === "type" ? state.types : state.subtypes;
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return;
  if (list.length <= 1) {
    setMessage("settingsStatus", "V nabídce musí zůstat alespoň jedna položka.");
    return;
  }
  if (!window.confirm(`Opravdu odebrat „${list[index]}“ z nabídky? Staré záznamy zůstanou beze změny.`)) return;
  try {
    transact(() => list.splice(index, 1));
    renderCatalog();
    resetItems();
    renderHistory();
  } catch (error) { showError(error, "settingsStatus"); }
}

function renderHistory() {
  if (currentRole !== "admin") return;
  const dateFilter = $("fDate").value;
  const typeFilter = $("fType").value;
  const all = flattenRecords();
  const matches = all.filter(({ cycle, item }) =>
    (!dateFilter || cycle.date === dateFilter) && (!typeFilter || item.type === typeFilter)
  ).reverse();
  const totalQty = matches.reduce((sum, record) => sum + Number(record.item.qty || 0), 0);
  $("historySummary").textContent = `Nalezeno: ${matches.length} řádků / ${totalQty} ks`;
  $("historyBody").innerHTML = matches.length ? matches.map(({ cycle, item, itemIndex }) => `
    <tr><td>${escapeHtml(cycle.id)}</td><td>${escapeHtml(cycle.date)}</td><td>${escapeHtml(cycle.washProgram)}</td>
    <td>${escapeHtml(cycle.shift)}</td><td>${escapeHtml(item.type)}</td><td>${escapeHtml(item.subtype)}</td>
    <td>${escapeHtml(cycle.operator)}</td><td>${escapeHtml(item.qty)}</td><td>${escapeHtml(cycle.checkSummary || "Čeká na kontrolu")}</td>
    <td><button class="edit-btn" type="button" data-action="edit-record" data-cycle="${cycle.id}" data-item="${itemIndex}">Upravit</button>
    <button class="del-btn" type="button" data-action="delete-record" data-cycle="${cycle.id}" data-item="${itemIndex}">Smazat</button></td></tr>`
  ).join("") : '<tr><td colspan="10">Žádné odpovídající záznamy.</td></tr>';
}

function openEdit(cycleId, itemIndex) {
  if (currentRole !== "admin") return;
  const cycle = state.cycles.find((record) => record.id === cycleId);
  const item = cycle && cycle.items[itemIndex];
  if (!item) return;
  editingRecord = { cycleId, itemIndex };
  $("editDate").value = cycle.date;
  $("editProgram").value = cycle.washProgram;
  $("editType").innerHTML = optionsHtml([...new Set([...state.types, item.type])], "Vyber typ...", item.type);
  $("editSubtype").innerHTML = optionsHtml([...new Set([...state.subtypes, item.subtype])], "Vyber podtyp...", item.subtype);
  $("editOperator").value = cycle.operator;
  $("editQty").value = item.qty;
  $("editShade").hidden = false;
}

function saveEdit(event) {
  event.preventDefault();
  if (currentRole !== "admin" || !editingRecord) return;
  const cycle = state.cycles.find((record) => record.id === editingRecord.cycleId);
  const item = cycle && cycle.items[editingRecord.itemIndex];
  const qty = Number($("editQty").value);
  if (!cycle || !item || !Number.isSafeInteger(qty) || qty < 1) return;
  try {
    transact(() => {
      cycle.date = $("editDate").value;
      cycle.washProgram = String($("editProgram").value);
      cycle.operator = $("editOperator").value.trim();
      item.type = $("editType").value;
      item.subtype = $("editSubtype").value;
      item.qty = qty;
    });
    closeEdit();
    renderHistory();
    renderRecent();
    refreshAdmin();
    setMessage("status", "Záznam byl upraven.");
  } catch (error) { showError(error); }
}

function closeEdit() {
  $("editShade").hidden = true;
  editingRecord = null;
}

function deleteRecord(cycleId, itemIndex) {
  if (currentRole !== "admin") return;
  const cycleIndex = state.cycles.findIndex((record) => record.id === cycleId);
  if (cycleIndex < 0 || !state.cycles[cycleIndex].items[itemIndex]) return;
  const cycle = state.cycles[cycleIndex];
  const item = cycle.items[itemIndex];
  if (!window.confirm(`Opravdu smazat záznam?\n\nCyklus: ${cycle.id}\nTyp: ${item.type}\nMnožství: ${item.qty}`)) return;
  try {
    transact(() => {
      cycle.items.splice(itemIndex, 1);
      if (!cycle.items.length) {
        state.cycles.splice(cycleIndex, 1);
        if (state.pendingCheckCycleId === cycleId) state.pendingCheckCycleId = null;
      }
    });
    renderHistory();
    renderRecent();
    renderCounter();
    refreshAdmin();
    setMessage("status", "Záznam byl smazán.");
  } catch (error) { showError(error); }
}

function openNumpad(input) {
  numpadTarget = input;
  $("keyTitle").textContent = input.dataset.numpad || "Zadat číslo";
  $("keyDisplay").value = input.value;
  $("keyShade").hidden = false;
}

function pressKey(value) {
  const display = $("keyDisplay");
  if (value === "BACK") display.value = display.value.slice(0, -1);
  else if (value === "CLEAR") display.value = "";
  else if (display.value.length < 8) display.value = `${display.value === "0" ? "" : display.value}${value}`;
}

function closeNumpad(save) {
  if (save && numpadTarget) numpadTarget.value = $("keyDisplay").value || "0";
  $("keyShade").hidden = true;
  numpadTarget = null;
}

function updateTextKeyboard() {
  if (!textKeyboardTarget) return;
  $("textKeyDisplay").value = textKeyboardTarget.value;
  $("textKeyDisplay").type = textKeyboardPassword ? "password" : "text";
}

function updateTextKeyboardShift() {
  document.querySelectorAll(".text-key[data-text-key]").forEach((button) => {
    if (/^[A-Z]$/.test(button.dataset.textKey)) {
      button.textContent = textKeyboardShift ? button.dataset.textKey : button.dataset.textKey.toLowerCase();
    }
    if (button.dataset.textKey === "SHIFT") button.classList.toggle("is-shift", textKeyboardShift);
  });
}

function restoreTextKeyboardInputMode() {
  if (!textKeyboardTarget) return;
  if (textKeyboardOriginalInputMode === null) textKeyboardTarget.removeAttribute("inputmode");
  else textKeyboardTarget.setAttribute("inputmode", textKeyboardOriginalInputMode);
}

function openTextKeyboard(input) {
  if (!input || !("value" in input)) return;
  restoreTextKeyboardInputMode();
  textKeyboardTarget = input;
  textKeyboardPassword = input.type === "password";
  textKeyboardOriginalInputMode = input.getAttribute("inputmode");
  input.setAttribute("inputmode", "none");
  textKeyboardShift = true;
  $("textKeyEye").hidden = !textKeyboardPassword;
  $("textKeyboardShade").hidden = false;
  setTextKeyboardMinimized(false);
  $("textKeyboard").style.left = "";
  $("textKeyboard").style.top = "";
  $("textKeyboard").style.bottom = "";
  $("textKeyboard").style.transform = "";
  input.focus();
  updateTextKeyboard();
  updateTextKeyboardShift();
}

function closeTextKeyboard() {
  $("textKeyboardShade").hidden = true;
  restoreTextKeyboardInputMode();
  textKeyboardTarget = null;
  keyboardDrag = null;
  setTextKeyboardMinimized(false);
}

function setTextKeyboardMinimized(minimized) {
  const button = $("textKeyboardMinimize");
  $("textKeyboard").classList.toggle("is-minimized", minimized);
  button.textContent = minimized ? "□" : "—";
  button.setAttribute("aria-label", minimized ? "Rozbalit klávesnici" : "Minimalizovat klávesnici");
  button.title = minimized ? "Rozbalit" : "Minimalizovat";
}

function pressTextKey(value) {
  if (!textKeyboardTarget) return;
  if (value === "OK") return closeTextKeyboard();
  if (value === "SHIFT") {
    textKeyboardShift = !textKeyboardShift;
    return updateTextKeyboardShift();
  }

  const input = textKeyboardTarget;
  let start = input.selectionStart ?? input.value.length;
  let end = input.selectionEnd ?? input.value.length;
  let insertion = value;
  if (value === "CLEAR") {
    start = 0;
    end = input.value.length;
    insertion = "";
  } else if (value === "BACKSPACE") {
    if (start === end && start > 0) start -= 1;
    insertion = "";
  } else if (value === "SPACE") insertion = " ";
  else if (/^[A-Z]$/.test(value)) insertion = textKeyboardShift ? value : value.toLowerCase();
  else if (!/^[0-9]$/.test(value)) return;

  input.value = `${input.value.slice(0, start)}${insertion}${input.value.slice(end)}`;
  const cursor = start + insertion.length;
  input.focus();
  input.setSelectionRange(cursor, cursor);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  updateTextKeyboard();
}

function setPasswordReveal(input, button, visible) {
  if (!input || input.type !== "password" && input.type !== "text") return;
  if (visible && input.dataset.originalType !== "password") input.dataset.originalType = input.type;
  input.type = visible ? "text" : (input.dataset.originalType || "password");
  button.classList.toggle("is-active", visible);
}

function beginKeyboardDrag(event) {
  if (event.button !== undefined && event.button !== 0) return;
  const panel = $("textKeyboard");
  const rect = panel.getBoundingClientRect();
  panel.style.left = `${rect.left}px`;
  panel.style.top = `${rect.top}px`;
  panel.style.bottom = "auto";
  panel.style.transform = "none";
  keyboardDrag = { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top };
  event.preventDefault();
}

function moveKeyboard(event) {
  if (!keyboardDrag) return;
  const panel = $("textKeyboard");
  const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
  const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);
  panel.style.left = `${Math.max(0, Math.min(maxLeft, event.clientX - keyboardDrag.offsetX))}px`;
  panel.style.top = `${Math.max(0, Math.min(maxTop, event.clientY - keyboardDrag.offsetY))}px`;
}

function flattenCsvValue(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv() {
  const header = ["Cyklus", "Datum", "Mycí program", "Směna", "Typ", "Podtyp", "Operátor / E číslo", "Ks", "Kontrola"];
  const lines = [header, ...flattenRecords().map(({ cycle, item }) => [
    cycle.id, cycle.date, cycle.washProgram, cycle.shift, item.type, item.subtype,
    cycle.operator, item.qty, cycle.checkSummary || "Čeká na kontrolu"
  ])].map((row) => row.map(flattenCsvValue).join(";"));
  downloadFile(`evidence-myti-${dateToday()}.csv`, `\uFEFF${lines.join("\r\n")}`, "text/csv;charset=utf-8");
  setMessage("backupStatus", "CSV export byl stažen.");
}

function exportJson() {
  downloadFile(`evidence-myti-backup-${dateToday()}.json`, JSON.stringify(state, null, 2), "application/json;charset=utf-8");
  setMessage("backupStatus", "JSON backup byl stažen.");
}

async function importJson(file) {
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const validCycles = Array.isArray(parsed.cycles) && parsed.cycles.every((cycle) =>
      cycle && Number.isInteger(cycle.id) && typeof cycle.date === "string" && Array.isArray(cycle.items) &&
      cycle.items.every((item) => item && typeof item.type === "string" && typeof item.subtype === "string" &&
        Number.isSafeInteger(Number(item.qty)) && Number(item.qty) > 0)
    );
    const validChecks = Array.isArray(parsed.checks) && parsed.checks.every((check) =>
      check && Number.isInteger(check.cycleId) && Array.isArray(check.boards) && check.boards.length === 5 &&
      check.boards.every((board) => board === "OK" || board === "NOK")
    );
    if (!validState(parsed) || !parsed.users || !validCycles || !validChecks ||
        !parsed.types.every((value) => typeof value === "string") ||
        !parsed.subtypes.every((value) => typeof value === "string")) {
      throw new Error("Soubor neobsahuje platnou zálohu Evidence mytí.");
    }
    if (!window.confirm("Obnovit tuto zálohu? Aktuální data v tomto prohlížeči budou nahrazena.")) return;
    const restored = {
      ...defaultState(),
      ...parsed,
      types: parsed.types.filter((value) => typeof value === "string"),
      subtypes: parsed.subtypes.filter((value) => typeof value === "string")
    };
    if (!restored.types.length || !restored.subtypes.length) throw new Error("Záloha musí obsahovat alespoň jeden typ i podtyp.");
    const oldState = state;
    state = restored;
    try { persist(); } catch (error) { state = oldState; throw error; }
    setMessage("backupStatus", "Záloha byla obnovena.");
    resetItems();
    renderCounter();
    renderRecent();
    refreshAdmin();
  } catch (error) {
    showError(error, "backupStatus");
  } finally {
    $("backupFile").value = "";
  }
}

async function createUsers(event) {
  event.preventDefault();
  const admin = $("newAdmin").value;
  const adminRepeat = $("newAdmin2").value;
  const operator = $("newOperator").value;
  const operatorRepeat = $("newOperator2").value;
  setMessage("setupMsg", "");
  if (admin.length < 4 || operator.length < 4) return setMessage("setupMsg", "Obě hesla musí mít alespoň 4 znaky.");
  if (admin !== adminRepeat || operator !== operatorRepeat) return setMessage("setupMsg", "Zopakovaná hesla se neshodují.");
  if (admin === operator) return setMessage("setupMsg", "Hesla musí být rozdílná.");
  try {
    state.users = { admin: await hashPassword(admin), operator: await hashPassword(operator) };
    persist();
    $("setupForm").reset();
    closeTextKeyboard();
    showScreen("loginScreen");
  } catch (error) { showError(error, "setupMsg"); }
}

async function login(event) {
  event.preventDefault();
  setMessage("loginMsg", "");
  const role = $("loginRole").value;
  const password = $("loginPassword").value;
  if (!password) return setMessage("loginMsg", "Zadej heslo.");
  try {
    const expected = state.users && state.users[role];
    if (!expected) throw new Error("Účet není nastaven. Obnov zálohu nebo smaž data aplikace a proveď první nastavení znovu.");
    const actual = await hashPassword(password, expected.salt);
    if (!equalHash(expected.hash, actual.hash)) return setMessage("loginMsg", "Nesprávné heslo.");
    currentRole = role;
    $("loginPassword").value = "";
    $("roleLabel").textContent = role === "admin" ? "Přihlášen: Správce" : "Přihlášen: Operátor";
    $("adminPanel").hidden = role !== "admin";
    $("recentSection").hidden = role !== "admin";
    $("datum").value = dateToday();
    $("washProgram").value = "13";
    resetItems();
    updateShiftBadge();
    renderCounter();
    renderRecent();
    closeTextKeyboard();
    showScreen("mainScreen");
    if (role === "admin") refreshAdmin();
  } catch (error) { showError(error, "loginMsg"); }
}

function logout() {
  currentRole = "";
  queuedCycle = null;
  closeTextKeyboard();
  $("fiveShade").hidden = true;
  $("adminPanel").hidden = true;
  $("recentSection").hidden = true;
  showScreen("loginScreen");
}

async function savePassword(event) {
  event.preventDefault();
  if (currentRole !== "admin") return;
  const role = $("passwordRole").value;
  const password = $("newPassword").value;
  if (password.length < 4) return setMessage("settingsStatus", "Heslo musí mít alespoň 4 znaky.");
  try {
    const hashed = await hashPassword(password);
    transact(() => { state.users[role] = hashed; });
    $("passwordForm").reset();
    setMessage("settingsStatus", "Heslo bylo změněno.");
  } catch (error) { showError(error, "settingsStatus"); }
}

function handleAction(button) {
  const action = button.dataset.action;
  if (action === "logout") logout();
  else if (action === "add-item") addItem();
  else if (action === "save-cycle") saveCycle();
  else if (action === "remove-item") {
    const row = $(button.dataset.row);
    if ($("itemBody").rows.length <= 1) return setMessage("status", "V cyklu musí zůstat alespoň jeden typ.");
    if (row) row.remove();
  } else if (action === "confirm-check") confirmFiveCheck();
  else if (action === "cancel-check") cancelFiveCheck();
  else if (action === "filter-history") renderHistory();
  else if (action === "clear-filters") {
    $("fDate").value = "";
    $("fType").value = "";
    renderHistory();
  } else if (action === "export-csv") exportCsv();
  else if (action === "export-json") exportJson();
  else if (action === "import-json") $("backupFile").click();
  else if (action === "edit-record") openEdit(Number(button.dataset.cycle), Number(button.dataset.item));
  else if (action === "delete-record") deleteRecord(Number(button.dataset.cycle), Number(button.dataset.item));
  else if (action === "close-edit") closeEdit();
  else if (action === "confirm-numpad") closeNumpad(true);
  else if (action === "cancel-numpad") closeNumpad(false);
  else if (action === "remove-catalog") removeCatalog(button.dataset.kind, Number(button.dataset.index));
}

function init() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    state = saved ? JSON.parse(saved) : defaultState();
    if (!validState(state)) throw new Error("Uložená data mají neplatný formát. Obnov platnou JSON zálohu.");
    if (!saved) persist();
    $("datum").value = dateToday();
    showScreen(state.users ? "loginScreen" : "setupScreen");
  } catch (error) {
    showScreen("loginScreen");
    showError(error, "loginMsg");
  }
}

document.addEventListener("submit", (event) => {
  if (event.target.id === "setupForm") createUsers(event);
  else if (event.target.id === "loginForm") login(event);
  else if (event.target.id === "editForm") saveEdit(event);
  else if (event.target.id === "newTypeForm") { event.preventDefault(); addCatalog("type"); }
  else if (event.target.id === "newSubtypeForm") { event.preventDefault(); addCatalog("subtype"); }
  else if (event.target.id === "passwordForm") savePassword(event);
});

document.addEventListener("click", (event) => {
  const target = event.target;
  if (target.closest("#textKeyboardMinimize")) {
    setTextKeyboardMinimized(!$("textKeyboard").classList.contains("is-minimized"));
    return;
  }
  if (target.closest("#textKeyboardClose")) {
    closeTextKeyboard();
    return;
  }
  const textKeyboardTrigger = target.closest("[data-text-keyboard]");
  if (textKeyboardTrigger) openTextKeyboard($(textKeyboardTrigger.dataset.textKeyboard));
  const textKey = target.closest("[data-text-key]");
  if (textKey) pressTextKey(textKey.dataset.textKey);
  const actionButton = target.closest("[data-action]");
  if (actionButton) handleAction(actionButton);
  const tab = target.closest("[data-page]");
  if (tab && currentRole === "admin") showAdminPage(tab.dataset.page, tab);
  const numericInput = target.closest("[data-numpad]");
  if (numericInput) openNumpad(numericInput);
  const key = target.closest("[data-key]");
  if (key) pressKey(key.dataset.key);
});

document.addEventListener("pointerdown", (event) => {
  const keyboardTrigger = event.target.closest("[data-text-keyboard]");
  if (keyboardTrigger) event.preventDefault();
  const revealButton = event.target.closest("[data-password-reveal]");
  if (revealButton) {
    event.preventDefault();
    setPasswordReveal($(revealButton.dataset.passwordReveal), revealButton, true);
    if (revealButton.setPointerCapture) revealButton.setPointerCapture(event.pointerId);
  }
  if (event.target.closest("#textKeyEye") && textKeyboardPassword) {
    event.preventDefault();
    $("textKeyDisplay").type = "text";
    $("textKeyEye").classList.add("is-active");
    if ($("textKeyEye").setPointerCapture) $("textKeyEye").setPointerCapture(event.pointerId);
  }
  if (event.target.closest("#textKeyboardHandle") && !event.target.closest("#textKeyboardControls") &&
      !$("textKeyboardShade").hidden) beginKeyboardDrag(event);
});

document.addEventListener("pointermove", moveKeyboard);
document.addEventListener("pointerup", () => {
  document.querySelectorAll("[data-password-reveal].is-active").forEach((button) => {
    setPasswordReveal($(button.dataset.passwordReveal), button, false);
  });
  if ($("textKeyEye").classList.contains("is-active")) {
    $("textKeyDisplay").type = "password";
    $("textKeyEye").classList.remove("is-active");
  }
  keyboardDrag = null;
});
document.addEventListener("pointercancel", () => {
  document.querySelectorAll("[data-password-reveal].is-active").forEach((button) => {
    setPasswordReveal($(button.dataset.passwordReveal), button, false);
  });
  if ($("textKeyEye").classList.contains("is-active")) {
    $("textKeyDisplay").type = "password";
    $("textKeyEye").classList.remove("is-active");
  }
  keyboardDrag = null;
});
document.addEventListener("input", (event) => {
  if (event.target === textKeyboardTarget) updateTextKeyboard();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("textKeyboardShade").hidden) closeTextKeyboard();
  if ((event.key === " " || event.key === "Enter") && event.target.matches("[data-password-reveal], #textKeyEye")) {
    if (event.target.id === "textKeyEye" && textKeyboardPassword) $("textKeyDisplay").type = "text";
    else if (event.target.dataset.passwordReveal) setPasswordReveal($(event.target.dataset.passwordReveal), event.target, true);
  }
});
document.addEventListener("keyup", (event) => {
  if ((event.key === " " || event.key === "Enter") && event.target.matches("[data-password-reveal], #textKeyEye")) {
    if (event.target.id === "textKeyEye" && textKeyboardPassword) $("textKeyDisplay").type = "password";
    else if (event.target.dataset.passwordReveal) setPasswordReveal($(event.target.dataset.passwordReveal), event.target, false);
  }
});

document.addEventListener("change", (event) => {
  if (event.target.id === "operator") toggleManualOperator();
  else if (event.target.id === "fiveOperator") {
    $("fiveOperatorManualWrap").hidden = event.target.value !== "__other__";
    if (event.target.value !== "__other__") $("fiveOperatorManual").value = "";
  } else if (BOARD_IDS.includes(event.target.id)) updateFiveSummary();
  else if (event.target.id === "fDate" || event.target.id === "fType") renderHistory();
  else if (event.target.id === "backupFile") importJson(event.target.files[0]);
});

document.addEventListener("DOMContentLoaded", init);
