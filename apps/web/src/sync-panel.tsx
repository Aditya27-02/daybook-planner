import { useEffect, useMemo, useState, type FormEvent } from "react";
import { FREE_TIER_LIMITS } from "@daybook/core";
import { loadSyncMeta, type SyncMetaRecord } from "./storage.js";
import { encodeQrMatrix, qrToSvgPath } from "./qr.js";
import { decodeRecoveryCode } from "./sync-crypto.js";
import {
  createPairingSession,
  createVaultAndEnableSync,
  defaultDeviceLabel,
  deleteServerVault,
  disconnectLocalSync,
  getRecoveryCode,
  joinVaultWithPairing,
  listVaultDevices,
  revokeVaultDevice,
  syncNow,
  type LocalSnapshot,
  type SyncDeviceView,
} from "./sync-client.js";

type Props = {
  db: IDBDatabase | null;
  onSyncedSnapshot: (snapshot: LocalSnapshot) => void;
};

export function SyncPanel({ db, onSyncedSnapshot }: Props) {
  const [meta, setMeta] = useState<SyncMetaRecord | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [serverUrl, setServerUrl] = useState("");
  const [deviceLabel, setDeviceLabel] = useState(() =>
    defaultDeviceLabel(navigator.userAgent),
  );
  const [pairInput, setPairInput] = useState("");
  const [pairing, setPairing] = useState<{
    code: string;
    qrPayload: string;
    expiresAt: number;
  } | null>(null);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [verifyCode, setVerifyCode] = useState("");
  const [devices, setDevices] = useState<SyncDeviceView[]>([]);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!db) return;
    let active = true;
    void loadSyncMeta(db)
      .then((saved) => {
        if (!active) return;
        setMeta(saved);
        if (saved) {
          setServerUrl(saved.serverUrl);
          setDeviceLabel(saved.deviceLabel);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [db]);

  const qrSvg = useMemo(() => {
    if (!pairing) return null;
    const matrix = encodeQrMatrix(pairing.qrPayload);
    if (!matrix) return null;
    return qrToSvgPath(matrix);
  }, [pairing]);

  async function handleCreateVault(event: FormEvent) {
    event.preventDefault();
    if (!db || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const created = await createVaultAndEnableSync(
        db,
        serverUrl,
        deviceLabel,
      );
      setMeta(created.meta);
      setRecoveryCode(created.recoveryCode);
      const result = await syncNow(db);
      setMeta(result.meta);
      onSyncedSnapshot(result.snapshot);
      setStatus(
        "Encrypted sync enabled. Save your recovery code somewhere safe offline.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not enable sync.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleJoinVault(event: FormEvent) {
    event.preventDefault();
    if (!db || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const joined = await joinVaultWithPairing(
        db,
        pairInput,
        serverUrl,
        deviceLabel,
      );
      setMeta(joined);
      setPairInput("");
      const result = await syncNow(db);
      setMeta(result.meta);
      setServerUrl(result.meta.serverUrl);
      onSyncedSnapshot(result.snapshot);
      setStatus(
        `Paired phones. Synced ${result.pulled} encrypted record${result.pulled === 1 ? "" : "s"}.`,
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not pair this device.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncNow() {
    if (!db || !meta || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await syncNow(db);
      setMeta(result.meta);
      onSyncedSnapshot(result.snapshot);
      setStatus(
        `Synced: pushed ${result.pushed}, pulled ${result.pulled} record${result.pulled === 1 ? "" : "s"}.`,
      );
    } catch (reason) {
      const refreshed = await loadSyncMeta(db).catch(() => null);
      if (refreshed) setMeta(refreshed);
      setError(
        reason instanceof Error ? reason.message : "Sync failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePairing() {
    if (!meta || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const session = await createPairingSession(meta);
      setPairing(session);
      setStatus(
        "Pairing code created. Enter this code or scan the QR on your other phone within 10 minutes.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not create a pairing code.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleShowRecoveryCode() {
    if (!meta || busy) return;
    setError("");
    try {
      setRecoveryCode(await getRecoveryCode(meta));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not build recovery code.",
      );
    }
  }

  async function handleVerifyRecovery(event: FormEvent) {
    event.preventDefault();
    setError("");
    setStatus("");
    try {
      const parsed = await decodeRecoveryCode(verifyCode);
      if (meta && parsed.vaultId !== meta.vaultId) {
        setError("That recovery code belongs to a different sync account.");
        return;
      }
      setStatus("Recovery code is valid and matches this sync account.");
      setVerifyCode("");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Recovery code is not valid.",
      );
    }
  }

  async function handleLoadDevices() {
    if (!meta || busy) return;
    setBusy(true);
    setError("");
    try {
      setDevices(await listVaultDevices(meta));
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not load devices.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeDevice(target: SyncDeviceView) {
    if (!db || !meta || busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await revokeVaultDevice(meta, target.id);
      if (target.isSelf) {
        await disconnectLocalSync(db);
        setMeta(null);
        setDevices([]);
        setPairing(null);
        setRecoveryCode("");
        setStatus(
          "This device was revoked and disconnected. Local data is still on this device.",
        );
      } else {
        setDevices(await listVaultDevices(meta));
        setStatus(`Revoked ${target.label}. It can no longer sync.`);
      }
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not revoke device.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    if (!db || busy) return;
    setBusy(true);
    setError("");
    try {
      await disconnectLocalSync(db);
      setMeta(null);
      setDevices([]);
      setPairing(null);
      setRecoveryCode("");
      setStatus("Disconnected from sync. All local data stays on this device.");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not disconnect sync.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteVault() {
    if (!db || !meta || busy) return;
    const confirmed = window.confirm(
      "Delete all encrypted sync data, pairing codes, and paired devices from the server? Your local copy stays on this device.",
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await deleteServerVault(db, meta);
      setMeta(null);
      setDevices([]);
      setPairing(null);
      setRecoveryCode("");
      setStatus(
        "Deleted everything from the sync server. Your local data stays on this device.",
      );
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not delete synced data from the server.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="sync-panel" aria-labelledby="sync-heading">
      <div className="section-title" id="sync-heading">
        Two-phone encrypted sync
      </div>
      <p className="note">
        Optional. Daybook works normally with no server. When connected, every
        record and device name is encrypted end to end before leaving your
        phone. Chat phrase memory stays local. No Web Push is used (only the Android
        app alerts, by itself).
      </p>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}

      {!loaded ? (
        <p className="note">Checking local sync state…</p>
      ) : !meta ? (
        <>
          <form className="preview" noValidate onSubmit={handleCreateVault}>
            <h2>Start encrypted sync</h2>
            <label>
              Sync server URL
              <input
                aria-label="Sync server URL"
                type="url"
                placeholder="http://127.0.0.1:8787"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                disabled={!db || busy}
              />
            </label>
            <label>
              This device label
              <input
                aria-label="Device label"
                value={deviceLabel}
                onChange={(e) => setDeviceLabel(e.target.value)}
                disabled={!db || busy}
              />
            </label>
            <div className="preview-actions">
              <button
                type="submit"
                className="primary"
                disabled={!db || busy}
              >
                Enable sync
              </button>
            </div>
          </form>

          <form className="preview" noValidate onSubmit={handleJoinVault}>
            <h2>Pair with another phone</h2>
            <label>
              Pairing code or QR text
              <input
                aria-label="Pairing code or QR text"
                placeholder="ABCD-EFGH or daybook://pair?..."
                value={pairInput}
                onChange={(e) => setPairInput(e.target.value)}
                disabled={!db || busy}
              />
            </label>
            <div className="preview-actions">
              <button type="submit" disabled={!db || busy}>
                Pair this device
              </button>
            </div>
          </form>
        </>
      ) : (
        <>
          <p>
            Server: <code>{meta.serverUrl}</code>
            <br />
            Device: <strong>{meta.deviceLabel}</strong>
            {meta.revoked && (
              <>
                {" "}
                <strong className="error">(Revoked)</strong>
              </>
            )}
            <br />
            Last sync:{" "}
            {meta.lastSyncAt
              ? new Date(meta.lastSyncAt).toLocaleString()
              : "Not yet"}
          </p>
          {meta.lastError && (
            <p className="note">Last sync problem: {meta.lastError}</p>
          )}

          <div className="preview-actions">
            <button
              type="button"
              className="primary"
              disabled={!db || busy || meta.revoked}
              onClick={handleSyncNow}
            >
              Sync now
            </button>
            <button
              type="button"
              disabled={!db || busy || meta.revoked}
              onClick={handleCreatePairing}
            >
              Pair another phone
            </button>
            <button
              type="button"
              disabled={!db || busy || meta.revoked}
              onClick={handleLoadDevices}
            >
              Show paired devices
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleShowRecoveryCode}
            >
              Show recovery code
            </button>
          </div>

          {pairing && (
            <div className="sync-pairing" aria-label="Pairing details">
              <p>
                Pairing code:{" "}
                <strong data-testid="pairing-code">{pairing.code}</strong>
              </p>
              {qrSvg ? (
                <svg
                  role="img"
                  aria-label={`Pairing QR code for ${pairing.code}`}
                  className="sync-qr"
                  viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
                  shapeRendering="crispEdges"
                >
                  <rect
                    width={qrSvg.size}
                    height={qrSvg.size}
                    fill="#ffffff"
                  />
                  <path d={qrSvg.path} fill="#111111" />
                </svg>
              ) : (
                <p className="note">
                  URL is too long for a compact QR code. Copy the pairing text
                  below.
                </p>
              )}
              <label>
                QR pairing text
                <input
                  readOnly
                  aria-label="QR pairing text"
                  value={pairing.qrPayload}
                />
              </label>
              <p className="note">
                Expires at {new Date(pairing.expiresAt).toLocaleTimeString()}.
                One-time use; locks after {FREE_TIER_LIMITS.maxPairingAttempts}{" "}
                wrong attempts.
              </p>
            </div>
          )}

          {recoveryCode && (
            <div className="sync-recovery">
              <label>
                Recovery code (save offline; never share)
                <input
                  readOnly
                  aria-label="Recovery code"
                  value={recoveryCode}
                />
              </label>
              <form
                className="inline-form"
                noValidate
                onSubmit={handleVerifyRecovery}
              >
                <label>
                  Check saved recovery code
                  <input
                    aria-label="Check saved recovery code"
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value)}
                    placeholder="DBK1...."
                  />
                </label>
                <button type="submit">Verify code</button>
              </form>
            </div>
          )}

          {devices.length > 0 && (
            <ul className="sync-devices" aria-label="Paired devices">
              {devices.map((device) => (
                <li key={device.id}>
                  <span>
                    <strong>{device.label}</strong>
                    {device.isSelf ? " (this device)" : ""}
                    {device.revokedAt ? " — revoked" : ""}
                  </span>
                  {!device.revokedAt && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRevokeDevice(device)}
                    >
                      Revoke {device.label}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="preview-actions">
            <button type="button" disabled={busy} onClick={handleDisconnect}>
              Disconnect sync
            </button>
            <button
              type="button"
              className="delete"
              disabled={!db || busy || meta.revoked}
              onClick={handleDeleteVault}
            >
              Delete everything on server
            </button>
          </div>
        </>
      )}

      <p className="note">
        Free Cloudflare plan limits: {FREE_TIER_LIMITS.workerRequestsPerDay.toLocaleString()}{" "}
        requests/day, {FREE_TIER_LIMITS.d1RowsReadPerDay.toLocaleString()} reads/day,{" "}
        {FREE_TIER_LIMITS.d1RowsWrittenPerDay.toLocaleString()} writes/day, 5 GB storage.
      </p>
    </section>
  );
}
