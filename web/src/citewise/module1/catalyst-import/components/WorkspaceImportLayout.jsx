import { useState, useEffect, useCallback, useRef } from "react";
import useIsMobile from "../../../../hooks/useIsMobile";
import ImportHeaderBar from "./ImportHeaderBar";
import DataDisplayGrid from "./DataDisplayGrid";
import GapWorkshop from "./GapWorkshop";
import DragDropZone from "../../rrl-upload/components/DragDropZone";
import SelectedFilesList from "../../rrl-upload/components/SelectedFilesList";
import UploadAllButton from "../../rrl-upload/components/UploadAllButton";
import { apiFetch } from "../../../../api/http";
import { ChevronDown, ChevronUp } from "lucide-react";
import ModernToast from "../../../../components/ui/ModernToast";
import {
  clearManualHandoff,
  getActiveManualHandoff,
  markManualHandoffSubmitted,
  recordCiteWisePaste,
} from "../../../lib/manualHandoffTracker";

const MAX_FILE_MB = 20;
const DUPLICATE_REMOVE_DELAY = 3000;
// ✨ NEW: how long finished files stay visible (green badge) before leaving the queue
const DONE_REMOVE_DELAY = 2000;

function buildFileKey(file) {
  return `${file.name.toLowerCase()}-${file.size}`;
}

export default function WorkspaceImportLayout({ groupId, onImportSuccess, onProceed }) {
  // ── T1 Setup-Time Mode & Telemetry ─────────────────────────────
  const isManualMode =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("mode") === "manual";
  const setupMode = isManualMode ? "manual" : "auto";
  const SETUP_STARTED_KEY = `citewise.${groupId}.setupStartedAt.${setupMode}`;

  // Group-scoped localStorage keys (isolated for ?mode=manual so a previous
  // auto-import session never hides the manual-entry form or collides on sessionId).
  const modeScope = isManualMode ? ".manual" : "";
  const STORAGE_SESSION_KEY  = `citewise.${groupId}${modeScope}.sessionId`;
  const STORAGE_CATALYST_KEY = `citewise.${groupId}${modeScope}.catalystData`;

  const setupStartedAtRef = useRef("");
  if (!setupStartedAtRef.current && typeof window !== "undefined") {
    const existingStart = sessionStorage.getItem(SETUP_STARTED_KEY);
    const nowIso = existingStart || new Date().toISOString();
    if (!existingStart) sessionStorage.setItem(SETUP_STARTED_KEY, nowIso);
    setupStartedAtRef.current = nowIso;
  }

  // ── Panel Collapse States ──────────────────────────────────────
  const [catalystCardOpen, setCatalystCardOpen] = useState(true);
  const [rrlCardOpen, setRrlCardOpen] = useState(true);

  // ── CATalyst Import State ──────────────────────────────────────
  const [workspaceId, setWorkspaceId] = useState("");
  const [manualTitle, setManualTitle] = useState("");
  const [manualRationale, setManualRationale] = useState("");
  const [manualGapsText, setManualGapsText] = useState("");
  const [catalystData, setCatalystData] = useState(() => {
    const stored = localStorage.getItem(STORAGE_CATALYST_KEY);
    if (!stored) return null;
    try {
      return JSON.parse(stored);
    } catch (err) {
      return null;
    }
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [hasAttempted, setHasAttempted] = useState(false);

  // ── RRL Upload State ───────────────────────────────────────────
  const [sessionId, setSessionId] = useState(
    () => localStorage.getItem(STORAGE_SESSION_KEY) || ""
  );
  const isMobile = useIsMobile();
  const [fileQueue, setFileQueue] = useState([]);
  const [uploadState, setUploadState] = useState("ready");
  const [statusMessage, setStatusMessage] = useState("Ready to upload");
  const [showSuccessToast, setShowSuccessToast] = useState(false);
  const [duplicateToast, setDuplicateToast] = useState({ show: false, message: "" });
  // ✨ NEW: how many documents already exist on the server for this session
  const [uploadedCount, setUploadedCount] = useState(0);

  const triggerDuplicateToast = useCallback((filenames) => {
    if (!filenames?.length) return;
    let msg = "";
    if (filenames.length === 1) {
      msg = `"${filenames[0]}" will be removed from the list shortly.`;
    } else {
      msg = `${filenames.length} duplicate files will be removed shortly.`;
    }
    setDuplicateToast({ show: true, message: msg });
    setTimeout(() => {
      setDuplicateToast((prev) => ({ ...prev, show: false }));
    }, 3000);
  }, []);

  const uploadedFileNamesRef = useRef(new Set());
  const fileQueueRef = useRef(fileQueue);
  fileQueueRef.current = fileQueue;
  const activeUploadsRef = useRef(new Set());
  const isProcessingQueueRef = useRef(false);

  // ✨ CHANGED: this no longer copies server documents into the queue.
  // The queue only holds files the user picked in THIS visit. The server list is only
  // used to detect duplicates (name set) and to show a count. That removes the
  // "Previously uploaded" rows and the duplicate rows next to fresh uploads.
  const fetchUploadedFiles = useCallback(async () => {
    if (!sessionId) return;
    try {
      const { res, data: docs } = await apiFetch(`/api/v1/documents/session/${sessionId}`, {
        headers: { "X-Session-Id": sessionId },
      });
      if (res.ok && Array.isArray(docs)) {
        uploadedFileNamesRef.current = new Set(
          docs.map((d) => d.fileName?.toLowerCase()).filter(Boolean)
        );
        setUploadedCount(docs.length);
      }
    } catch (err) {
      // ignore fetch errors
    }
  }, [sessionId]);

  useEffect(() => {
    fetchUploadedFiles();
  }, [fetchUploadedFiles]);

  useEffect(() => {
    const savedSessionId = localStorage.getItem(STORAGE_SESSION_KEY);
    const savedCatalystData = localStorage.getItem(STORAGE_CATALYST_KEY);

    if (savedSessionId && !sessionId) {
      setSessionId(savedSessionId);
      console.log("✅ Restored session ID:", savedSessionId);
    }

    if (savedCatalystData && !catalystData) {
      try {
        setCatalystData(JSON.parse(savedCatalystData));
        console.log("✅ Restored catalyst data");
      } catch (err) {
        console.error("Failed to restore catalyst data:", err);
      }
    }
  }, []);

  useEffect(() => {
    const dupeItems = fileQueue.filter((item) => item.status === "duplicate");
    if (dupeItems.length === 0) return;

    const timer = setTimeout(() => {
      setFileQueue((prev) => prev.filter((item) => item.status !== "duplicate"));
    }, DUPLICATE_REMOVE_DELAY);

    return () => clearTimeout(timer);
  }, [fileQueue]);

  // ✨ NEW: clear finished files from the queue after a short success moment.
  // "extracting" counts as done: the file is already on the server and nothing here
  // ever flips it to "uploaded".
  useEffect(() => {
    const hasDone = fileQueue.some((i) => i.status === "uploaded" || i.status === "extracting");
    if (!hasDone) return;

    const timer = setTimeout(() => {
      setFileQueue((prev) =>
        prev.filter((i) => i.status !== "uploaded" && i.status !== "extracting")
      );
    }, DONE_REMOVE_DELAY);

    return () => clearTimeout(timer);
  }, [fileQueue]);

  const handleImport = async () => {
    const trimmed = workspaceId.trim();
    if (!trimmed) {
      setError("Workspace ID is required.");
      return;
    }

    const existingSessionId = localStorage.getItem(STORAGE_SESSION_KEY);
    if (existingSessionId) {
      console.log("✅ Using existing session ID:", existingSessionId);
      try {
        const { data: payload } = await apiFetch(`/api/catalyst/${encodeURIComponent(trimmed)}`);
        if (payload?.success) {
          const catalystData = {
            title: payload.data?.title,
            rationale: payload.data?.rationale,
            gaps: payload.data?.gaps
          };
          setCatalystData(catalystData);
          localStorage.setItem(STORAGE_CATALYST_KEY, JSON.stringify(catalystData));
        }
      } catch (err) {
        setError(err.message);
      }
      setIsLoading(false);
      return;
    }

    setHasAttempted(true);
    setError("");
    setCatalystData(null);
    setIsLoading(true);

    try {
      const { res: response, data: payload } = await apiFetch(`/api/catalyst/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: trimmed,
          setupMode: "auto",
          setupStartedAt: setupStartedAtRef.current || new Date().toISOString(),
        })
      });

      if (!response.ok || !payload?.success) {
        throw new Error(payload?.message || "Unable to import CATalyst workspace.");
      }

      const catalystResponseData = {
        title: payload.data?.title,
        rationale: payload.data?.rationale,
        gaps: payload.data?.gaps
      };

      setCatalystData(catalystResponseData);
      localStorage.setItem(STORAGE_CATALYST_KEY, JSON.stringify(catalystResponseData));

      const newSessionId = payload.data?.sessionId;
      if (newSessionId) {
        localStorage.setItem(STORAGE_SESSION_KEY, newSessionId);
        setSessionId(newSessionId);
        onImportSuccess?.(newSessionId);
        console.log("✅ New session created:", newSessionId);
      }

    } catch (err) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleManualSave = async (e) => {
    e?.preventDefault?.();
    const title = manualTitle.trim();
    const rationale = manualRationale.trim();
    const gaps = manualGapsText
      .split(/\r?\n+|;\s*/)
      .map((g) => g.trim())
      .filter(Boolean);

    if (!title) {
      setError("Research Title is required.");
      return;
    }
    if (!rationale && gaps.length === 0) {
      setError("Rationale or at least one Research Gap is required.");
      return;
    }

    setHasAttempted(true);
    setError("");
    setIsLoading(true);

    const activeHandoff = getActiveManualHandoff();
    const shouldRecordHandoff = Boolean(title && rationale && gaps.length > 0);
    const handoffStartedAt =
      activeHandoff?.startedAt || setupStartedAtRef.current || new Date().toISOString();
    const handoffCompletedAt = activeHandoff?.completedAt || new Date().toISOString();

    try {
      const { res: response, data: payload } = await apiFetch(`/api/catalyst/manual-baseline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: groupId || "",
          title,
          rationale,
          gaps,
          setupStartedAt: setupStartedAtRef.current || new Date().toISOString(),
          ...(shouldRecordHandoff
            ? {
                recordHandoffTiming: true,
                handoffStartedAt,
                handoffCompletedAt,
              }
            : {}),
        }),
      });

      if (!response.ok || !payload?.success) {
        throw new Error(payload?.message || "Unable to save manual research data.");
      }

      if (shouldRecordHandoff) {
        markManualHandoffSubmitted();
      }

      const savedData = {
        title: payload.data?.title ?? title,
        rationale: payload.data?.rationale ?? rationale,
        gaps: payload.data?.gaps ?? gaps,
      };
      setCatalystData(savedData);
      localStorage.setItem(STORAGE_CATALYST_KEY, JSON.stringify(savedData));

      const newSessionId = payload.data?.sessionId;
      if (newSessionId) {
        localStorage.setItem(STORAGE_SESSION_KEY, newSessionId);
        setSessionId(newSessionId);
        onImportSuccess?.(newSessionId);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  };


  const MAX_FILES = 50;

  // ── RRL Upload ─────────────────────────────────────────────────
  const updateOverallStatus = useCallback((queue, { proceedOnSuccess = false } = {}) => {
    const list = queue || fileQueueRef.current;
    const active = list.filter((i) => i.status !== "duplicate" && i.status !== "invalid");
    const failed = active.filter((i) => i.status === "failed").length;
    const extracting = active.filter((i) => i.status === "extracting").length;
    const uploaded = active.filter((i) => i.status === "uploaded").length;
    const queuedOrUploading = active.filter((i) => i.status === "queued" || i.status === "uploading").length;

    if (queuedOrUploading > 0) {
      setUploadState("uploading");
      setStatusMessage("Uploading...");
    } else if (failed > 0) {
      setUploadState("warning");
      setStatusMessage(
        uploaded + extracting > 0
          ? `Uploaded ${uploaded + extracting} file(s), ${failed} need attention.`
          : `${failed} file(s) failed to upload.`
      );
    } else if (extracting > 0) {
      setUploadState("extracting");
      setStatusMessage(`Uploaded ${uploaded + extracting} file(s). Extracting text...`);
    } else if (uploaded > 0) {
      setUploadState("success");
      setStatusMessage(`Uploaded ${uploaded} file(s) successfully.`);
    } else {
      setUploadState("ready");
      setStatusMessage("Ready to upload");
    }

    // When queue has finished uploading and at least one document succeeded, proceed
    if (proceedOnSuccess && queuedOrUploading === 0 && (uploaded > 0 || extracting > 0)) {
      const currentSid = (sessionId || localStorage.getItem(STORAGE_SESSION_KEY) || "").trim();
      if (currentSid) {
        void apiFetch("/api/catalyst/setup-timing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: currentSid,
            setupMode,
            setupStartedAt: setupStartedAtRef.current || undefined,
            setupCompletedAt: new Date().toISOString(),
          }),
        }).catch(() => {});
      }
      setShowSuccessToast(true);
      setTimeout(() => {
        onProceed?.();
      }, 2200);
    }
  }, [onProceed, sessionId, setupMode]);

  const uploadSingleFile = async (item) => {
    const currentSid = sessionId.trim();
    const formData = new FormData();
    formData.append("files", item.file);

    try {
      const { res: response, data: payload } = await apiFetch("/api/rrl/upload", {
        method: "POST",
        headers: { "X-Session-Id": currentSid },
        body: formData,
      });

      if (!response.ok) {
        throw new Error(payload?.message || payload?.error || `Upload failed with status ${response.status}`);
      }

      const results = payload?.data?.results || [];
      const match = results[0] || results.find((r) => r.fileName === item.name);
      if (!match) {
        throw new Error("No response received from server");
      }

      const msg = match.message?.toLowerCase() || "";
      const isDupe = !match.success && (msg.includes("already uploaded") || msg.includes("duplicate"));
      if (isDupe) {
        triggerDuplicateToast([item.name]);
        setFileQueue((prev) =>
          prev.map((i) =>
            i.id === item.id
              ? { ...i, status: "duplicate", message: "Duplicate — removing from queue" }
              : i
          )
        );
        return;
      }

      if (!match.success) {
        throw new Error(match.message || "Upload rejected");
      }

      // ✨ NEW: remember the name immediately so a re-drop of the same file is caught
      // as a duplicate even before the server list is refetched.
      uploadedFileNamesRef.current.add(item.name.toLowerCase());

      const isExtracting = match.status === "EXTRACTING";
      setFileQueue((prev) =>
        prev.map((i) =>
          i.id === item.id
            ? {
                ...i,
                status: isExtracting ? "extracting" : "uploaded",
                message: isExtracting
                  ? "Extracting text in background..."
                  : (match.message || "Uploaded successfully"),
                docId: match.docId,
              }
            : i
        )
      );

      fetchUploadedFiles();
    } catch (err) {
      const currentRetry = item.retryCount || 0;
      if (currentRetry < 1) {
        console.warn(`[upload] Auto-retrying ${item.name} once due to error:`, err.message);
        setFileQueue((prev) =>
          prev.map((i) =>
            i.id === item.id
              ? { ...i, retryCount: currentRetry + 1, message: "Retrying upload..." }
              : i
          )
        );
        await new Promise((r) => setTimeout(r, 1000));
        return await uploadSingleFile({ ...item, retryCount: currentRetry + 1 });
      }

      setFileQueue((prev) =>
        prev.map((i) =>
          i.id === item.id
            ? {
                ...i,
                status: "failed",
                retryCount: currentRetry,
                message: err.message ? err.message.slice(0, 45) : "Upload failed",
              }
            : i
        )
      );
    }
  };

  const processQueue = useCallback(() => {
    if (isProcessingQueueRef.current) return;
    isProcessingQueueRef.current = true;

    try {
      while (activeUploadsRef.current.size < 2) {
        const nextItem = fileQueueRef.current.find(
          (i) => i.status === "queued" && !activeUploadsRef.current.has(i.id)
        );

        if (!nextItem) break;

        activeUploadsRef.current.add(nextItem.id);

        setFileQueue((prev) =>
          prev.map((i) =>
            i.id === nextItem.id
              ? { ...i, status: "uploading", message: "Uploading..." }
              : i
          )
        );
        setUploadState("uploading");
        setStatusMessage("Uploading...");

        (async (itemToUpload) => {
          try {
            await uploadSingleFile(itemToUpload);
          } finally {
            activeUploadsRef.current.delete(itemToUpload.id);
            setTimeout(() => {
              processQueue();
            }, 0);
          }
        })(nextItem);
      }

      if (activeUploadsRef.current.size === 0) {
        updateOverallStatus(undefined, { proceedOnSuccess: true });
      }
    } finally {
      isProcessingQueueRef.current = false;
    }
  }, [sessionId, updateOverallStatus]);

  const appendFiles = (incomingFiles) => {
    if (!incomingFiles?.length) return;

    const currentValid = fileQueue.filter((i) => i.status === "queued" || i.status === "uploading").length;
    const slotsLeft = MAX_FILES - currentValid;

    if (slotsLeft <= 0) {
      triggerDuplicateToast([`Maximum ${MAX_FILES} files allowed per upload batch.`]);
      return;
    }

    const capped = Array.from(incomingFiles).slice(0, slotsLeft);
    const skipped = Array.from(incomingFiles).length - capped.length;
    if (skipped > 0) {
      triggerDuplicateToast([`Only ${capped.length} of ${Array.from(incomingFiles).length} files added — limit is ${MAX_FILES} per batch.`]);
    }

    setUploadState("ready");
    setStatusMessage("Ready to upload");
    const dupesList = [];

    const tempKeys = new Set(fileQueue.map((i) => i.key));
    const tempNames = new Set(fileQueue.map((i) => i.name.toLowerCase()));

    capped.forEach((file) => {
      const key = buildFileKey(file);
      const nameLower = file.name.toLowerCase();

      if (uploadedFileNamesRef.current.has(nameLower)) {
        dupesList.push(file.name);
      } else if (tempKeys.has(key) || tempNames.has(nameLower)) {
        dupesList.push(file.name);
      } else {
        tempKeys.add(key);
        tempNames.add(nameLower);
      }
    });

    if (dupesList.length > 0) {
      triggerDuplicateToast(dupesList);
    }

    setFileQueue((prev) => {
      const next = [...prev];
      const seenKeys = new Set(prev.map((i) => i.key));
      const seenNames = new Set(prev.map((i) => i.name.toLowerCase()));

      capped.forEach((file) => {
        const key = buildFileKey(file);
        const nameLower = file.name.toLowerCase();
        const isPdf = file.type === "application/pdf" || nameLower.endsWith(".pdf");

        if (uploadedFileNamesRef.current.has(nameLower)) {
          next.push({
            id: `${key}-${Math.random().toString(16).slice(2)}`,
            key, file, name: file.name, size: file.size,
            status: "duplicate",
            message: "Already uploaded previously",
            retryCount: 0,
          });
          return;
        }

        if (seenKeys.has(key) || seenNames.has(nameLower)) {
          next.push({
            id: `${key}-${Math.random().toString(16).slice(2)}`,
            key, file, name: file.name, size: file.size,
            status: "duplicate",
            message: "Already in queue",
            retryCount: 0,
          });
          return;
        }

        let status = "queued";
        let message = "Ready for upload";
        if (!isPdf) {
          status = "invalid";
          message = "Unsupported file type";
        } else if (file.size > MAX_FILE_MB * 1024 * 1024) {
          status = "invalid";
          message = `Exceeds ${MAX_FILE_MB}MB`;
        }

        seenKeys.add(key);
        seenNames.add(nameLower);
        next.push({
          id: `${key}-${Math.random().toString(16).slice(2)}`,
          key, file, name: file.name, size: file.size,
          status, message, retryCount: 0,
        });
      });
      return next;
    });
  };

  const removeFileItem = async (id) => {
    activeUploadsRef.current.delete(id);
    const itemToRemove = fileQueue.find((item) => item.id === id);
    if (itemToRemove?.docId) {
      try {
        await apiFetch(`/api/v1/documents/${itemToRemove.docId}`, {
          method: "DELETE",
          headers: { "X-Session-Id": sessionId.trim() },
        });
        // keep the duplicate-name set and the count in sync after a delete
        uploadedFileNamesRef.current.delete(itemToRemove.name.toLowerCase());
        fetchUploadedFiles();
      } catch (e) {
        console.warn("Failed to delete from DB:", e);
      }
    }
    setFileQueue((prev) => {
      const next = prev.filter((item) => item.id !== id);
      setTimeout(() => updateOverallStatus(next), 0);
      return next;
    });
  };

  const handleRetry = (id) => {
    setFileQueue((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, status: "queued", retryCount: 0, message: "Ready for upload" }
          : item
      )
    );
    setUploadState("uploading");
    setStatusMessage("Uploading...");
    setTimeout(() => {
      processQueue();
    }, 50);
  };

  const handleUpload = () => {
    const readyFiles = fileQueueRef.current.filter((item) => item.status === "queued");
    if (!sessionId.trim()) {
      setUploadState("error");
      setStatusMessage("Import CATalyst data first to get a session ID.");
      return;
    }
    if (!readyFiles.length) {
      setUploadState("error");
      setStatusMessage("Add at least one valid PDF before uploading.");
      return;
    }
    setUploadState("uploading");
    setStatusMessage("Uploading...");
    processQueue();
  };

  const resetSession = () => {
    if (confirm("⚠️ This will clear all your uploaded documents and session data. Are you sure?")) {
      clearCiteWiseSessionStorage();
      setSessionId("");
      setCatalystData(null);
      setFileQueue([]);
      window.location.reload();
    }
  };

  const clearCiteWiseSessionStorage = () => {
    const groupPrefix = `citewise.${groupId}.`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (key.startsWith(groupPrefix)) { localStorage.removeItem(key); continue; }
      if (sessionId && (
        key === `citewise_chosen_gap_${sessionId}` ||
        key === `citewise_approved_docs_${sessionId}` ||
        key === `citewise_draft_${sessionId}` ||
        key.startsWith(`citewise.gaps.${sessionId}`) ||
        key.startsWith(`citewise.instructions.${sessionId}`) ||
        key.startsWith(`citewise.scorePrefs.${sessionId}`) ||
        key.startsWith(`citewise.rrlUsage.${sessionId}`) ||
        key.startsWith(`citewise.draftVersions.${sessionId}`) ||
        key.startsWith(`citewise.chosenTitle.${sessionId}`) ||
        key.startsWith(`citewise.manualRationale.${sessionId}`)
      )) {
        localStorage.removeItem(key);
      }
    }
    clearManualHandoff();
    sessionStorage.clear();
  };

  const totalCount = fileQueue.length;
  const readyCount = fileQueue.filter((item) => item.status === "queued").length;
  // ✨ NEW: files still on their way (uploading / extracting), not finished ones
  const inProgressCount = fileQueue.filter(
    (item) => item.status === "uploading" || item.status === "extracting"
  ).length;

  // ✨ CHANGED: footer text reflects the real state instead of "totalCount - readyCount"
  const footerLabel =
    totalCount === 0
      ? `${uploadedCount} document${uploadedCount === 1 ? "" : "s"} uploaded`
      : `${readyCount} ready · ${inProgressCount} in progress`;

  // ── RRL Upload Card (stacked layout, warm orange header)
  const rrlUploadCard = (
    <div style={card} className="citewise-rrl-upload-card" data-guide="citewise-rrl-upload">
      {/* ✨ RRL card header with warm orange gradient */}
      <div
        className="workflow-card-header citewise-rrl-card-header"
        onClick={() => setRrlCardOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "1.125rem 1.5rem",
          gap: "1rem",
          background: "var(--cw-bg-surface-elevated, #f9fafb)",
          borderBottom: rrlCardOpen ? "1px solid var(--cw-border, #e5e7eb)" : "none",
          cursor: "pointer",
          userSelect: "none",
        }}
      >
        <div>
          <span style={cardTitle}>RRL Document Upload</span>
        </div>
        <span style={{ display: "inline-flex", alignItems: "center", color: "var(--cw-text-muted, #6b7280)", flexShrink: 0 }}>
          {rrlCardOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </span>
      </div>

      {rrlCardOpen && (
        <div style={{ padding: "1.5rem 2rem", display: "flex", flexDirection: "column", gap: "1.25rem" }}>
        {/* Drop zone + queue stacked vertically */}
        <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
          <DragDropZone onFilesAdded={appendFiles} maxFileMB={MAX_FILE_MB} />

          <div
            className="citewise-queue-container"
            style={{
              background: "var(--cw-bg-base, #f9fafb)",
              border: "1px solid var(--cw-border, #e5e7eb)",
              borderRadius: "12px",
              display: "flex",
              flexDirection: "column",
              height: "260px",
              overflow: "hidden",
            }}
          >
            <div
              className="citewise-queue-header"
              style={{
                padding: "0.85rem 1.15rem",
                borderBottom: "1px solid var(--cw-border, #e5e7eb)",
                background: "var(--cw-bg-surface-elevated, #f3f4f6)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexShrink: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span style={{ ...selectedLabel, margin: 0 }}>Queue</span>
                {totalCount > 0 && (
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: 600,
                      padding: "0.15rem 0.5rem",
                      borderRadius: "12px",
                      background: "rgba(249, 115, 22, 0.12)",
                      color: "#f97316",
                      border: "1px solid rgba(249, 115, 22, 0.3)",
                    }}
                  >
                    {totalCount} file{totalCount !== 1 ? "s" : ""}
                  </span>
                )}
              </div>
              {totalCount > 0 && (
                <button
                  type="button"
                  onClick={() => setFileQueue([])}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#9ca3af",
                    fontSize: "0.72rem",
                    cursor: "pointer",
                    fontFamily: "'Poppins', sans-serif",
                    padding: "0.2rem 0.4rem",
                    borderRadius: "4px",
                    transition: "color 0.15s ease",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = "#dc2626")}
                  onMouseLeave={(e) => (e.currentTarget.style.color = "#9ca3af")}
                >
                  Clear All
                </button>
              )}
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
              <SelectedFilesList files={fileQueue} onRemove={removeFileItem} onRetry={handleRetry} />
            </div>
          </div>
        </div>

        {/* Upload button + status bar stacked */}
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
          {/* ✨ CHANGED: disabled when nothing is waiting to upload */}
          <UploadAllButton
            onClick={handleUpload}
            isUploading={uploadState === "uploading"}
            disabled={readyCount === 0}
          />
          <div
            className="citewise-upload-status-bar"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              background: "var(--cw-bg-surface-elevated, #f9fafb)",
              border: "1px solid var(--cw-border, #e5e7eb)",
              borderRadius: "8px",
              padding: "0.45rem 0.75rem",
              fontSize: "0.72rem",
              fontFamily: "'Poppins', sans-serif",
              minHeight: "36px",
              boxSizing: "border-box",
            }}
          >
            <span
              style={{
                color: "var(--cw-text-muted, #6b7280)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                flexShrink: 1,
                minWidth: 0,
              }}
            >
              {footerLabel}
            </span>
            <span
              style={{
                fontWeight: 600,
                color:
                  uploadState === "uploading"
                    ? "#f97316"
                    : uploadState === "success"
                    ? "#16a34a"
                    : uploadState === "warning"
                    ? "#d97706"
                    : uploadState === "error"
                    ? "#dc2626"
                    : "var(--cw-text-muted, #6b7280)",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {statusMessage}
            </span>
          </div>
        </div>
      </div>
      )}
    </div>
  );

  return (
    <div style={{ width: "100%", margin: "0 auto", padding: 0, display: "flex", flexDirection: "column", gap: isMobile ? "16px" : "24px", boxSizing: "border-box", background: "transparent" }}>
      {styleInject}

      <ModernToast
        show={duplicateToast.show}
        type="warning"
        title="Duplicate File Detected"
        message={duplicateToast.message}
        onClose={() => setDuplicateToast(prev => ({ ...prev, show: false }))}
      />

      <ModernToast
        show={showSuccessToast}
        type="success"
        title="Upload Complete"
        message="Your research literature has been successfully uploaded and is ready for AI Assessment."
        onClose={() => setShowSuccessToast(false)}
        duration={2200}
      />


      {/* ── Two-column grid ─────────────────────────────────────── */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: catalystData && !isMobile ? "minmax(0, 1fr) 420px" : "minmax(0, 1fr)",
          gap: isMobile ? "16px" : "14px",
          alignItems: "start",
        }}
      >
        {/* LEFT COLUMN — CATalyst Workspace + Gap Workshop */}
        <div style={{ display: "flex", flexDirection: "column", gap: isMobile ? "16px" : "14px", minWidth: 0 }}>

          {/* CATalyst Workspace card */}
          <div style={card} data-guide="citewise-catalyst-workspace">
            <div
              className="workflow-card-header"
              onClick={() => setCatalystCardOpen((o) => !o)}
              style={{
                ...cardHeader,
                borderBottom: catalystCardOpen ? "1px solid var(--cw-border, #e5e7eb)" : "none",
                cursor: "pointer",
                userSelect: "none",
                ...(isMobile && { flexWrap: "wrap", padding: "1rem" }),
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <span style={cardTitle}>
                  CATalyst Workspace
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }} onClick={(e) => e.stopPropagation()}>
                {!catalystData && !isManualMode && (
                  <ImportHeaderBar
                    workspaceId={workspaceId}
                    onWorkspaceIdChange={setWorkspaceId}
                    onImport={handleImport}
                    isLoading={isLoading}
                  />
                )}
                {isManualMode && (
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: 600,
                      padding: "0.2rem 0.6rem",
                      borderRadius: "999px",
                      background: "rgba(249, 115, 22, 0.12)",
                      color: "#ea580c",
                      border: "1px solid rgba(249, 115, 22, 0.3)",
                      fontFamily: "'Poppins', sans-serif",
                    }}
                  >
                    Manual Entry Mode
                  </span>
                )}
                <span
                  style={{ display: "inline-flex", alignItems: "center", color: "var(--cw-text-muted, #6b7280)", cursor: "pointer" }}
                  onClick={() => setCatalystCardOpen((o) => !o)}
                >
                  {catalystCardOpen ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                </span>
              </div>
            </div>

            {catalystCardOpen && (
              <>
                {!catalystData && !isManualMode && (
                  <div style={{ padding: isMobile ? "1.75rem 1rem" : "2.5rem 2rem", textAlign: "center" }}>
                    <div style={{ width: 48, height: 48, borderRadius: "50%", background: "rgba(249, 115, 22, 0.08)", border: "1px solid rgba(249, 115, 22, 0.25)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 1rem" }}>
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#f97316" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                      </svg>
                    </div>
                    <p style={{ color: "#6b7280", fontFamily: "'Poppins', sans-serif", fontSize: "0.875rem", margin: 0 }}>
                      Enter your CATalyst workspace ID above to load your research data.
                    </p>
                  </div>
                )}

                {!catalystData && isManualMode && (
                  <form
                    onSubmit={handleManualSave}
                    style={{
                      padding: isMobile ? "1.25rem 1rem" : "1.5rem 1.75rem",
                      display: "flex",
                      flexDirection: "column",
                      gap: "1rem",
                    }}
                  >
                    <div>
                      <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--cw-text-primary, #111827)", fontFamily: "'Poppins', sans-serif" }}>
                        Research Title
                      </label>
                      <input
                        type="text"
                        value={manualTitle}
                        onChange={(e) => setManualTitle(e.target.value)}
                        onPaste={(e) => recordCiteWisePaste(groupId, "title", e)}
                        placeholder="Paste or type your research title..."
                        style={{
                          width: "100%",
                          padding: "0.65rem 0.85rem",
                          borderRadius: "8px",
                          border: "1px solid var(--cw-border, #d1d5db)",
                          background: "var(--cw-bg-base, #ffffff)",
                          color: "var(--cw-text-primary, #111827)",
                          fontSize: "0.875rem",
                          fontFamily: "'Poppins', sans-serif",
                          boxSizing: "border-box",
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--cw-text-primary, #111827)", fontFamily: "'Poppins', sans-serif" }}>
                        Rationale
                      </label>
                      <textarea
                        rows={3}
                        value={manualRationale}
                        onChange={(e) => setManualRationale(e.target.value)}
                        onPaste={(e) => recordCiteWisePaste(groupId, "rationale", e)}
                        placeholder="Paste or type your research rationale..."
                        style={{
                          width: "100%",
                          padding: "0.65rem 0.85rem",
                          borderRadius: "8px",
                          border: "1px solid var(--cw-border, #d1d5db)",
                          background: "var(--cw-bg-base, #ffffff)",
                          color: "var(--cw-text-primary, #111827)",
                          fontSize: "0.875rem",
                          fontFamily: "'Poppins', sans-serif",
                          resize: "vertical",
                          boxSizing: "border-box",
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 600, marginBottom: "0.35rem", color: "var(--cw-text-primary, #111827)", fontFamily: "'Poppins', sans-serif" }}>
                        Research Gaps (one per line)
                      </label>
                      <textarea
                        rows={3}
                        value={manualGapsText}
                        onChange={(e) => setManualGapsText(e.target.value)}
                        onPaste={(e) => recordCiteWisePaste(groupId, "gap", e)}
                        placeholder="Paste or type research gaps (one per line or semicolon-separated)..."
                        style={{
                          width: "100%",
                          padding: "0.65rem 0.85rem",
                          borderRadius: "8px",
                          border: "1px solid var(--cw-border, #d1d5db)",
                          background: "var(--cw-bg-base, #ffffff)",
                          color: "var(--cw-text-primary, #111827)",
                          fontSize: "0.875rem",
                          fontFamily: "'Poppins', sans-serif",
                          resize: "vertical",
                          boxSizing: "border-box",
                        }}
                      />
                    </div>
                    <div style={{ display: "flex", justifyContent: "flex-end" }}>
                      <button
                        type="submit"
                        disabled={isLoading}
                        style={{
                          background: "#ea580c",
                          color: "#ffffff",
                          border: "1px solid #ea580c",
                          borderRadius: "8px",
                          padding: "0.6rem 1.2rem",
                          fontSize: "0.85rem",
                          fontWeight: 600,
                          fontFamily: "'Poppins', sans-serif",
                          cursor: isLoading ? "not-allowed" : "pointer",
                          opacity: isLoading ? 0.7 : 1,
                        }}
                      >
                        {isLoading ? "Saving..." : "Save Research Data"}
                      </button>
                    </div>
                  </form>
                )}

                <DataDisplayGrid
                  catalystData={catalystData}
                  isLoading={isLoading}
                  error={error}
                  hasAttempted={hasAttempted}
                  sessionId={sessionId}
                />
              </>
            )}
          </div>

          {/* ✨ Gap Workshop in the left column (below CATalyst) */}
          {catalystData && (
            <GapWorkshop groupId={groupId} sessionId={sessionId} catalystData={catalystData} />
          )}
        </div>

        {/* RIGHT COLUMN — RRL Upload (sticky) */}
        {catalystData && (
          <div style={isMobile ? { minWidth: 0 } : { position: "sticky", top: "80px" }}>
            {rrlUploadCard}
          </div>
        )}
      </div>
    </div>
  );
}

// Style injection
const styleInject = (
  <style dangerouslySetInnerHTML={{
    __html: `
    @keyframes cardFadeIn {
      from { opacity: 0; transform: translateY(12px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes fadeInToast {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    @keyframes scaleInToast {
      from { opacity: 0; transform: scale(0.9) translateY(20px); }
      to { opacity: 1; transform: scale(1) translateY(0); }
    }
    @keyframes drawCheckmark {
      to { stroke-dashoffset: 0; }
    }
    @keyframes pulseRing {
      0% { box-shadow: 0 0 0 0 rgba(249, 115, 22, 0.4); }
      70% { box-shadow: 0 0 0 12px rgba(249, 115, 22, 0); }
      100% { box-shadow: 0 0 0 0 rgba(249, 115, 22, 0); }
    }
    @keyframes fillProgress {
      from { width: 0%; }
      to { width: 100%; }
    }
    @keyframes slideInToast {
      from { opacity: 0; transform: translateX(50px) scale(0.95); }
      to { opacity: 1; transform: translateX(0) scale(1); }
    }
  `}} />
);

// ── Shared style tokens ──────────────────────────────────────────
const card = {
  background: "var(--cw-bg-surface, #ffffff)",
  border: "1px solid var(--cw-border, #e5e7eb)",
  borderRadius: "16px",
  overflow: "hidden",
  animation: "cardFadeIn 0.5s cubic-bezier(0.16, 1, 0.3, 1) both",
  boxShadow: "0 4px 16px rgba(0, 0, 0, 0.05)",
};

// Plain gray header — used by CATalyst Workspace
const cardHeader = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  padding: "1.125rem 1.5rem",
  borderBottom: "1px solid var(--cw-border, #e5e7eb)",
  gap: "1rem",
  background: "var(--cw-bg-surface-elevated, #f9fafb)",
};

const cardTitle = {
  fontFamily: "'Poppins', sans-serif",
  fontWeight: 700,
  fontSize: "1.05rem",
  color: "var(--cw-text-primary, #111827)",
  letterSpacing: "0.01em",
  flexShrink: 0,
};

const selectedLabel = {
  fontSize: "0.75rem",
  fontWeight: "700",
  letterSpacing: "0.08em",
  textTransform: "uppercase",
  color: "#f97316",
  fontFamily: "'Poppins', sans-serif",
};