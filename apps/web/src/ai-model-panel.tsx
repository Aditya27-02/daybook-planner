import { useEffect, useState } from "react";
import {
  LOCAL_AI_MODELS,
  calculateDownloadPercent,
  checkAiModel,
  emptyLocalAiModelState,
  formatBytesHuman,
  formatLocalAiErrorMessage,
  hasEnoughStorageForModel,
  isValidLocalAiModelState,
  modelFit,
  modelsFromHub,
  parseModelLink,
  recommendedModel,
  type AiCheckResult,
  type LocalAiModelSpec,
  type LocalAiModelState,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";

type Props = {
  bridge?: DaybookNativeBridge;
  compact?: boolean;
  onStateChange?: (state: LocalAiModelState) => void;
};

const checksKey = "daybook-ai-checks";

function readChecks(): Record<string, AiCheckResult> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(checksKey) ?? "{}");
    return Object.fromEntries(
      Object.entries(raw && typeof raw === "object" ? raw : {}).filter(
        ([, item]) =>
          item && typeof item.right === "number" && typeof item.total === "number" && typeof item.seconds === "number",
      ),
    );
  } catch {
    return {};
  }
}

/** Android-only panel for the optional on-device AI: get models, switch
 *  between them, compare and remove them. Hidden completely on iPhone. */
export function AiModelPanel({
  bridge,
  compact = false,
  onStateChange,
}: Props) {
  const isAndroid = /Android/i.test(navigator.userAgent);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [linked, setLinked] = useState<LocalAiModelSpec[]>([]);
  const [link, setLink] = useState("");
  const [checks, setChecks] = useState(readChecks);
  const [checking, setChecking] = useState("");
  const [wifiOnly, setWifiOnly] = useState(true);
  const [aiState, setAiState] = useState<LocalAiModelState>(() =>
    emptyLocalAiModelState(null),
  );
  const [expanded, setExpanded] = useState(!compact);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  function applyState(next: unknown) {
    if (!isValidLocalAiModelState(next)) {
      setLocalError("Could not read AI download status from this phone.");
      return;
    }
    setAiState(next);
    setWifiOnly(next.wifiOnly);
    onStateChange?.(next);
  }

  useEffect(() => {
    if (!isAndroid || !bridge?.getLocalAiState) return;
    let active = true;
    const refresh = async () => {
      try {
        const next = await bridge.getLocalAiState!();
        if (active) applyState(next);
      } catch {
        if (active) {
          setLocalError("Could not check the phone AI right now.");
        }
      }
    };
    void refresh();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAndroid, bridge]);

  useEffect(() => {
    if (!isAndroid || !bridge?.getLocalAiState) return;
    if (aiState.phase !== "downloading" && aiState.phase !== "verifying") {
      return;
    }
    let active = true;
    const timer = window.setInterval(() => {
      void bridge
        .getLocalAiState!()
        .then((next) => {
          if (active) applyState(next);
        })
        .catch(() => {
          /* Keep last visible progress until next poll. */
        });
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAndroid, bridge, aiState.phase]);

  // Never shown on iPhone or desktop non-Android browsers.
  if (!isAndroid) return null;

  const installed = aiState.installed ?? [];
  const active = installed.find((model) => model.active);
  const recommended = recommendedModel(aiState.memoryBytes);
  const offered = [...LOCAL_AI_MODELS, ...linked].filter(
    (spec) => !installed.some((model) => model.fileName === spec.fileName),
  );
  const selectedModel =
    offered.find((spec) => spec.id === selectedId) ??
    offered.find((spec) => spec.id === recommended.id) ??
    offered[0];
  const hasNativeDownloader = Boolean(
    bridge?.getLocalAiState && bridge?.startModelDownload,
  );
  const enoughSpace = hasEnoughStorageForModel(
    aiState.freeBytes,
    selectedModel?.sizeBytes ?? 0,
  );
  const percent = calculateDownloadPercent(
    aiState.bytesDownloaded,
    aiState.totalBytes,
  );

  async function runAction(fn: () => Promise<LocalAiModelState>) {
    setBusy(true);
    setLocalError("");
    try {
      const next = await fn();
      applyState(next);
    } catch {
      setLocalError("Could not update the phone AI right now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function lookUpLink() {
    const wanted = parseModelLink(link);
    if (!wanted) {
      setLocalError("Paste a link that starts with https://huggingface.co/ and names a model.");
      return;
    }
    setBusy(true);
    setLocalError("");
    try {
      const response = await fetch(`https://huggingface.co/api/models/${wanted.repo}?blobs=true`, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      const found = response.ok ? modelsFromHub(wanted.repo, await response.json(), wanted.file) : [];
      if (found.length === 0) {
        setLocalError("No model there runs in Daybook. It needs a free .litertlm file made for phones.");
        return;
      }
      setLinked((prev) => [...prev.filter((old) => !found.some((spec) => spec.id === old.id)), ...found]);
      setSelectedId(found[0].id);
      setLink("");
    } catch {
      setLocalError("Could not reach Hugging Face. Check the internet connection.");
    } finally {
      setBusy(false);
    }
  }

  async function tryModel(fileName: string) {
    setBusy(true);
    setLocalError("");
    setChecking("Starting the model…");
    try {
      const result = await checkAiModel(
        async (prompt, text) => (await bridge!.parseWithLlm({ prompt, text, memory: [], tasks: [] })).output,
        (done, total) => setChecking(`Checked ${done} of ${total} sentences…`),
      );
      const next = { ...checks, [fileName]: result };
      setChecks(next);
      localStorage.setItem(checksKey, JSON.stringify(next));
      applyState(await bridge!.getLocalAiState!());
    } catch (cause) {
      const code = /^(\w+):/.exec(cause instanceof Error ? cause.message : "")?.[1];
      setLocalError(
        code === "timeout" || code === "busy" || code === "load_failed"
          ? formatLocalAiErrorMessage(code)
          : "The check could not finish. Try again.",
      );
    } finally {
      setChecking("");
      setBusy(false);
    }
  }

  const errorText =
    localError ||
    (aiState.errorCode
      ? aiState.errorMessage || formatLocalAiErrorMessage(aiState.errorCode)
      : aiState.errorMessage || "");

  const chooser = (
    <div className="ai-model-choices">
      <fieldset className="ai-model-fieldset">
        <legend>Choose a model</legend>
        {offered.map((spec) => (
          <label key={spec.id} className="ai-model-option">
            <input
              type="radio"
              name={compact ? "ai-model-chat" : "ai-model-settings"}
              checked={selectedModel?.id === spec.id}
              onChange={() => setSelectedId(spec.id)}
            />
            <span>
              <strong>{spec.name}</strong> ({spec.licence}) ·{" "}
              {formatBytesHuman(spec.sizeBytes)}
              {spec.id === recommended.id ? " · Best for this phone" : ""}
              <small>
                {modelFit(spec.sizeBytes, aiState.memoryBytes) === "too-big"
                  ? "Too big for this phone’s memory. It would be slow or crash."
                  : modelFit(spec.sizeBytes, aiState.memoryBytes) === "tight"
                    ? "Needs most of this phone’s memory. Other apps may close."
                    : spec.summary}
              </small>
            </span>
          </label>
        ))}
      </fieldset>

      <label className="ai-model-checkbox">
        <input
          type="checkbox"
          checked={wifiOnly}
          onChange={(e) => setWifiOnly(e.target.checked)}
        />
        <span>Download only on Wi-Fi</span>
      </label>

      {!enoughSpace && (
        <p role="alert" className="error">
          {formatLocalAiErrorMessage("no_space")}
        </p>
      )}

      <div className="preview-actions">
        <button
          type="button"
          className="primary"
          disabled={busy || !selectedModel}
          onClick={() =>
            void runAction(() =>
              bridge!.startModelDownload!({
                spec: selectedModel!,
                wifiOnly,
              }),
            )
          }
        >
          Download {selectedModel?.name ?? "a model"}
        </button>
        {bridge?.pickLocalModelFile && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction(() => bridge!.pickLocalModelFile!({ catalog: LOCAL_AI_MODELS }))
            }
          >
            Use a file I have
          </button>
        )}
      </div>
      <details>
        <summary>Add a model from a link</summary>
        <div className="ai-model-link">
          <label>
            Hugging Face link
            <input
              type="url"
              inputMode="url"
              placeholder="https://huggingface.co/…"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
          <button type="button" disabled={busy || !link.trim()} onClick={() => void lookUpLink()}>
            Look up this model
          </button>
        </div>
      </details>
      <p className="note">
        Stored only in private app storage and excluded from phone
        backups. Checked for exact size and fingerprint before use.
      </p>
    </div>
  );

  if (compact && !expanded) {
    return (
      <div className="ai-model-compact">
        <button
          type="button"
          className="quiet"
          onClick={() => setExpanded(true)}
        >
          {active
            ? `On-device AI: ${active.name}`
            : "Get the on-device AI"}
        </button>
      </div>
    );
  }

  return (
    <section
      className="ai-model-panel preview"
      aria-label="Get the on-device AI"
    >
      <div className="ai-model-header">
        {compact ? (
          <h3>Get the on-device AI</h3>
        ) : (
          <h2>Get the on-device AI</h2>
        )}
        {compact && (
          <button
            type="button"
            className="quiet"
            onClick={() => setExpanded(false)}
          >
            Hide
          </button>
        )}
      </div>

      <p className="note">
        This optional AI answers questions about your plan, jobs, money and
        places, writes your study material and helps when the built-in rules do
        not understand a sentence. It runs on this phone and sends nothing
        away. It can be wrong, so sums and dates are worked out by Daybook
        itself. You can switch the model at any time.
      </p>

      {!hasNativeDownloader ? (
        <p className="note">
          Download and run the phone AI inside the Daybook Android app.
          Built-in rules still work right here.
        </p>
      ) : (
        <>
          <p className="note">
            Free storage:{" "}
            <strong>{formatBytesHuman(aiState.freeBytes)}</strong>
          </p>

          {installed.length > 0 && (
            <ul className="ai-model-list" aria-label="Models on this phone">
              {installed.map((model) => {
                const result = checks[model.fileName];
                return (
                  <li key={model.fileName}>
                    <span>
                      <strong>{model.name}</strong>
                      {model.active ? " is in use" : ""} · {formatBytesHuman(model.sizeBytes)}
                      {model.active && aiState.backend ? ` · Runs on ${aiState.backend}` : ""}
                      {model.verified ? " · Safety check passed" : " · Your own file"}
                    </span>
                    {result && (
                      <small className="note">
                        Understood {result.right} of {result.total} test sentences, about{" "}
                        {result.seconds} seconds each.
                      </small>
                    )}
                    <div className="preview-actions">
                      {!model.active && bridge?.useLocalModel && (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            void runAction(() => bridge!.useLocalModel!({ fileName: model.fileName }))
                          }
                        >
                          Use {model.name}
                        </button>
                      )}
                      {model.active && (
                        <button type="button" disabled={busy} onClick={() => void tryModel(model.fileName)}>
                          Test this model
                        </button>
                      )}
                      {bridge?.removeLocalModel && (
                        <button
                          type="button"
                          className="delete"
                          disabled={busy}
                          onClick={() => {
                            if (window.confirm(`Remove ${model.name} from this phone? What Daybook learned from you stays.`)) {
                              void runAction(() => bridge!.removeLocalModel!({ fileName: model.fileName }));
                            }
                          }}
                        >
                          Remove {model.name}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {checking && <p role="status">{checking}</p>}

          {aiState.phase !== "downloading" &&
            aiState.phase !== "verifying" &&
            aiState.phase !== "paused" &&
            (installed.length > 0 ? (
              <details>
                <summary>Get another model</summary>
                {chooser}
              </details>
            ) : (
              chooser
            ))}

          {aiState.phase === "downloading" && (
            <div className="ai-model-progress" role="status">
              <p>
                Downloading{" "}
                <strong>{aiState.modelName ?? selectedModel?.name}</strong> ·{" "}
                {percent}% ({formatBytesHuman(aiState.bytesDownloaded)} of{" "}
                {formatBytesHuman(aiState.totalBytes)})
              </p>
              <progress value={percent} max={100} />
              <div className="preview-actions">
                {bridge?.pauseModelDownload && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() => bridge!.pauseModelDownload!())
                    }
                  >
                    Pause
                  </button>
                )}
                {bridge?.cancelModelDownload && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() => bridge!.cancelModelDownload!())
                    }
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}

          {aiState.phase === "paused" && (
            <div className="ai-model-progress" role="status">
              <p>
                Paused:{" "}
                <strong>{aiState.modelName ?? selectedModel?.name}</strong> ·{" "}
                {percent}% saved ({formatBytesHuman(aiState.bytesDownloaded)}{" "}
                of {formatBytesHuman(aiState.totalBytes)})
              </p>
              <progress value={percent} max={100} />
              <label className="ai-model-checkbox">
                <input
                  type="checkbox"
                  checked={wifiOnly}
                  onChange={(e) => setWifiOnly(e.target.checked)}
                />
                <span>Download only on Wi-Fi</span>
              </label>
              <div className="preview-actions">
                {bridge?.resumeModelDownload && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        bridge!.resumeModelDownload!({ wifiOnly }),
                      )
                    }
                  >
                    Resume
                  </button>
                )}
                {bridge?.cancelModelDownload && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() => bridge!.cancelModelDownload!())
                    }
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}

          {aiState.phase === "verifying" && (
            <p role="status">
              Checking file size and fingerprint for{" "}
              <strong>{aiState.modelName ?? selectedModel?.name}</strong>…
            </p>
          )}

          {aiState.phase === "error" &&
            aiState.bytesDownloaded > 0 &&
            aiState.modelId &&
            bridge?.resumeModelDownload && (
              <div className="preview-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void runAction(() => bridge!.resumeModelDownload!({ wifiOnly }))}
                >
                  Continue {aiState.modelName ?? "the download"} ({percent}% saved)
                </button>
              </div>
            )}

          {errorText && (
            <p role="alert" className="error">
              {errorText}
            </p>
          )}
        </>
      )}
    </section>
  );
}
