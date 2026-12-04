// Tracks manual copy-paste handoff timing from CATalyst (title, gap, rationale)
// into CiteWise across browser tabs via localStorage.

export const MANUAL_HANDOFF_STORAGE_KEY = "citewise.manualHandoff.active";
export const MANUAL_HANDOFF_STALE_MS = 30 * 60 * 1000;

const VALID_FIELDS = new Set(["title", "gap", "rationale"]);

function getStorage(customStorage) {
  if (customStorage) return customStorage;
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

function readState(storage) {
  const store = getStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(MANUAL_HANDOFF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeState(state, storage) {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.setItem(MANUAL_HANDOFF_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function removeState(storage) {
  const store = getStorage(storage);
  if (!store) return;
  try {
    store.removeItem(MANUAL_HANDOFF_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function isStale(state, nowMs) {
  const refMs = Date.parse(state?.updatedAt || state?.startedAt || "");
  if (!Number.isFinite(refMs)) return true;
  return nowMs - refMs > MANUAL_HANDOFF_STALE_MS;
}

function hasAnyPaste(state) {
  const pasted = state?.pasted || {};
  return Boolean(pasted.title || pasted.gap || pasted.rationale);
}

function extractCopiedText(eventOrText) {
  if (typeof eventOrText === "string") return eventOrText;
  if (typeof window !== "undefined") {
    const selected = window.getSelection?.()?.toString?.();
    if (selected && selected.trim()) return selected;
  }
  try {
    return eventOrText?.clipboardData?.getData?.("text/plain") || "";
  } catch {
    return "";
  }
}

function extractPastedText(eventOrText) {
  if (typeof eventOrText === "string") return eventOrText;
  try {
    return (
      eventOrText?.clipboardData?.getData?.("text/plain") ||
      eventOrText?.clipboardData?.getData?.("text") ||
      ""
    );
  } catch {
    return "";
  }
}

export function recordCatalystCopy(groupId, field, eventOrText, { storage, now } = {}) {
  if (!VALID_FIELDS.has(field)) return null;
  const text = extractCopiedText(eventOrText);
  if (!String(text || "").trim()) return null;

  const nowDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const normalizedGroupId = groupId ? String(groupId).trim() : null;

  const existing = readState(storage);
  const shouldReset =
    !existing ||
    Boolean(existing.submitted) ||
    isStale(existing, nowMs) ||
    Boolean(
      normalizedGroupId &&
        existing.sourceGroupId &&
        existing.sourceGroupId !== normalizedGroupId &&
        !hasAnyPaste(existing)
    );

  const nextState = shouldReset
    ? {
        sourceGroupId: normalizedGroupId,
        startedAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        copied: { title: false, gap: false, rationale: false, [field]: true },
        pasted: { title: false, gap: false, rationale: false },
        submitted: false,
      }
    : {
        ...existing,
        sourceGroupId: existing.sourceGroupId || normalizedGroupId,
        updatedAt: nowIso,
        copied: {
          title: Boolean(existing.copied?.title),
          gap: Boolean(existing.copied?.gap),
          rationale: Boolean(existing.copied?.rationale),
          [field]: true,
        },
      };

  writeState(nextState, storage);
  return nextState;
}

export function recordCiteWisePaste(_groupId, field, eventOrText, { storage, now } = {}) {
  if (!VALID_FIELDS.has(field)) {
    return { tracked: false, readyToSubmit: false, state: null };
  }
  const text = extractPastedText(eventOrText);
  if (!String(text || "").trim()) {
    return { tracked: false, readyToSubmit: false, state: null };
  }

  const nowDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  const existing = readState(storage);
  if (!existing || existing.submitted || isStale(existing, nowMs)) {
    return { tracked: false, readyToSubmit: false, state: null };
  }

  const pasted = {
    title: Boolean(existing.pasted?.title),
    gap: Boolean(existing.pasted?.gap),
    rationale: Boolean(existing.pasted?.rationale),
    [field]: true,
  };
  const allPasted = Boolean(pasted.title && pasted.gap && pasted.rationale);
  const nextState = {
    ...existing,
    updatedAt: nowIso,
    completedAt: allPasted ? existing.completedAt || nowIso : existing.completedAt || null,
    pasted,
  };

  writeState(nextState, storage);
  return {
    tracked: true,
    readyToSubmit: allPasted && !nextState.submitted,
    state: nextState,
  };
}

export function getActiveManualHandoff({ storage, now } = {}) {
  const existing = readState(storage);
  if (!existing || existing.submitted) return null;
  const nowMs = now instanceof Date ? now.getTime() : Number(now ?? Date.now());
  if (isStale(existing, nowMs)) return null;
  return existing;
}

export function markManualHandoffSubmitted({ storage } = {}) {
  const existing = readState(storage);
  if (!existing) return null;
  const next = { ...existing, submitted: true };
  writeState(next, storage);
  return next;
}

export function unmarkManualHandoffSubmitted({ storage } = {}) {
  const existing = readState(storage);
  if (!existing) return null;
  const next = { ...existing, submitted: false };
  writeState(next, storage);
  return next;
}

export function clearManualHandoff({ storage } = {}) {
  removeState(storage);
}
