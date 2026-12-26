import { phoneMaker } from "./phone-maker.js";
import { useEffect, useState, type FormEvent } from "react";
import {
  SAMSUNG_ROUTINES_SETUP_STEPS,
  UNVERIFIED_GOOGLE_APP_WARNING,
  formatEmailErrorMessage,
  isGoogleReconnectDue,
  type EmailConnectionStatus,
  type LightsSettings,
} from "@daybook/core";
import type { DaybookNativeBridge } from "./android-bridge.js";

type EmailConnectionsPanelProps = {
  bridge?: DaybookNativeBridge;
  onStatusChange?: (status: EmailConnectionStatus) => void;
  /** Gmail's notifications are read, which needs no password. */
  listening?: boolean;
  onListen?: (on: boolean) => void;
};

export function EmailConnectionsPanel({
  bridge,
  onStatusChange,
  listening = false,
  onListen,
}: EmailConnectionsPanelProps) {
  const android = /Android/i.test(navigator.userAgent);
  const [conn, setConn] = useState<EmailConnectionStatus>({
    provider: "none",
    connected: false,
  });
  const [imapHost, setImapHost] = useState("imap.gmail.com");
  const [imapPort, setImapPort] = useState("993");
  const [imapUser, setImapUser] = useState("");
  const [imapPassword, setImapPassword] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!bridge?.getEmailConnectionStatus) return;
    let active = true;
    bridge
      .getEmailConnectionStatus()
      .then((next) => {
        if (!active) return;
        const reconnectDue =
          next.provider === "google" &&
          (next.needsReconnect || isGoogleReconnectDue(next.connectedAt));
        const normalized: EmailConnectionStatus = {
          ...next,
          ...(reconnectDue ? { needsReconnect: true } : {}),
        };
        setConn(normalized);
        onStatusChange?.(normalized);
      })
      .catch(() => {
        // Keep default disconnected state if plugin read fails.
      });
    return () => {
      active = false;
    };
  }, [bridge, onStatusChange]);

  async function handleConnectGoogle() {
    if (!bridge?.connectGoogleEmail || busy) return;
    setBusy(true);
    setError("");
    setStatusMessage("");
    try {
      const next = await bridge.connectGoogleEmail();
      setConn(next);
      onStatusChange?.(next);
      if (next.connected) {
        setStatusMessage("Google account connected (read-only Gmail access).");
      } else {
        setError(
          next.errorMessage ??
            formatEmailErrorMessage(
              next.errorCode ?? "permission_denied",
              "google",
            ),
        );
      }
    } catch {
      setError(formatEmailErrorMessage("network_error", "google"));
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectImap(event: FormEvent) {
    event.preventDefault();
    if (!bridge?.connectImapEmail || busy) return;
    const host = imapHost.trim();
    const username = imapUser.trim();
    const password = imapPassword;
    const port = Number(imapPort);
    if (
      !host ||
      !username ||
      !password ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      setError("Enter your email address and the app password.");
      return;
    }
    setBusy(true);
    setError("");
    setStatusMessage("");
    try {
      const next = await bridge.connectImapEmail({
        host,
        port,
        username,
        password,
      });
      // Immediately clear password from React state regardless of outcome.
      setImapPassword("");
      setConn({ googleReady: conn.googleReady, ...next });
      onStatusChange?.(next);
      if (next.connected) {
        setStatusMessage("Connected. In Chat, try “search my mail for interview”.");
      } else {
        setError(
          next.errorMessage ??
            formatEmailErrorMessage(next.errorCode ?? "wrong_password", "imap"),
        );
      }
    } catch {
      setImapPassword("");
      setError(formatEmailErrorMessage("network_error", "imap"));
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    if (!bridge?.disconnectEmail || busy) return;
    setBusy(true);
    setError("");
    setStatusMessage("");
    try {
      await bridge.disconnectEmail();
      const cleared: EmailConnectionStatus = {
        provider: "none",
        connected: false,
        googleReady: conn.googleReady,
      };
      setConn(cleared);
      onStatusChange?.(cleared);
      setStatusMessage("Email account disconnected and local credentials deleted.");
    } catch {
      setError("Could not disconnect email right now. Try again.");
    } finally {
      setBusy(false);
    }
  }

  // Older phone parts do not say, so the button stays unless it surely cannot work.
  const googleReady = conn.googleReady !== false;

  return (
    <section aria-label="Email connection">
      <h2>Email details</h2>
      <p className="note">
        Share an email from any mail app into Chat to preview tasks, events, and
        job updates. Optional read-only mailbox search is Android only, never
        marks messages as read, and keeps no copies. Credentials live only in
        secure storage on your phone (never synced, never logged). Email text is untrusted
        data and can only fill a preview.
      </p>
      {onListen && (
        <div className="preview" role="group" aria-label="Gmail without a password">
          <h3>The easy way: no password</h3>
          <p>
            Daybook reads the notification of each new Gmail message on this phone. Interviews, rejections and
            confirmations appear on Today, and nothing changes until you tap. Every other mail is forgotten at once.
          </p>
          <p className="note">
            It sees new mails from now on, and only the first lines. Gmail notifications must be on for all new mail
            you care about. For a whole mail, use Share in Gmail and choose Daybook.
          </p>
          <button type="button" className={listening ? "" : "primary"} onClick={() => onListen(!listening)}>
            {listening ? "Stop using Gmail notifications" : "Use my Gmail notifications"}
          </button>
          {listening && <p role="status">On. New mails about your applications will appear on Today.</p>}
        </div>
      )}
      {googleReady && <p className="note">{UNVERIFIED_GOOGLE_APP_WARNING}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {statusMessage && <p role="status">{statusMessage}</p>}

      {!android || !bridge?.connectGoogleEmail ? (
        <p className="note">
          Read-only mailbox search runs inside the Android app. You can still paste or share email text inside Chat on any
          device.
        </p>
      ) : (
        <>
          <p className="note">
            Status:{" "}
            <strong>
              {conn.connected
                ? conn.needsReconnect
                  ? `Reconnect needed (${conn.provider})`
                  : `Connected (${conn.provider}${conn.accountHint ? ` · ${conn.accountHint}` : ""})`
                : "Not connected"}
            </strong>
          </p>
          {conn.needsReconnect && (
            <p role="alert" className="error">
              {formatEmailErrorMessage("auth_expired", "google")}
            </p>
          )}
          {(googleReady || conn.connected) && (
            <div className="preview-actions">
              {googleReady && (
                <button type="button" disabled={busy} onClick={handleConnectGoogle}>
                  {conn.needsReconnect ? "Reconnect Google account" : "Connect Google account"}
                </button>
              )}
              {conn.connected && (
                <button type="button" disabled={busy} onClick={handleDisconnect}>
                  Disconnect email
                </button>
              )}
            </div>
          )}
          {!conn.connected && (
            <form className="preview" onSubmit={handleConnectImap} noValidate>
              <h3>{onListen ? "To search old mails: an app password" : "Connect Gmail"}</h3>
              <ol>
                <li>
                  Your Google account needs{" "}
                  <a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noreferrer">2-Step Verification</a>{" "}
                  switched on. If Google says “The setting you are looking for is not available for your account”,
                  this is usually still off. Work, school and Advanced Protection accounts cannot use it.
                </li>
                <li>
                  Open{" "}
                  <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer">Google app passwords</a>
                  , type “Daybook” and copy the 16 letters. It is free, and you can delete it there at any time.
                </li>
                <li>Paste them here with your Gmail address. Your normal password does not work.</li>
              </ol>
              <label>
                Email address
                <input
                  type="email"
                  value={imapUser}
                  onChange={(event) => setImapUser(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <label>
                App password
                <input
                  type="password"
                  value={imapPassword}
                  onChange={(event) => setImapPassword(event.target.value)}
                  autoComplete="off"
                />
              </label>
              <details>
                <summary>Not Gmail?</summary>
                <label>
                  Mail server (IMAP)
                  <input value={imapHost} onChange={(event) => setImapHost(event.target.value)} />
                </label>
                <label>
                  Port
                  <input type="number" value={imapPort} onChange={(event) => setImapPort(event.target.value)} />
                </label>
              </details>
              <button type="submit" className="primary" disabled={busy}>
                {busy ? "Checking…" : "Connect mailbox"}
              </button>
              <p className="note">
                An app password can technically do more than read. Daybook only searches and reads, and keeps it encrypted on this phone.
              </p>
            </form>
          )}
        </>
      )}

    </section>
  );
}

type LightsPanelProps = {
  lightsSettings: LightsSettings;
  onChangeLightsSettings: (next: LightsSettings) => void;
  onSendLightsOff: (source: "manual") => Promise<string>;
};

export function LightsPanel({
  lightsSettings,
  onChangeLightsSettings,
  onSendLightsOff,
}: LightsPanelProps) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleTest() {
    if (busy) return;
    setBusy(true);
    try {
      setStatus(await onSendLightsOff("manual"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Lights and SmartThings">
      <h2>Lights &amp; bedtime routine</h2>
      <p className="note">
        No SmartThings token is stored in Daybook. Saying “good night” (or an
        optional bedtime trigger) posts a distinct “Daybook Lights Off”
        notification that Samsung Modes and Routines links to
        your SmartThings scene.
      </p>
      {phoneMaker() === "other" && <p className="note">Modes and Routines is only on Samsung phones, so on this phone the lights will not switch by themselves.</p>}
      <label>
        <input
          type="checkbox"
          checked={lightsSettings.enabled}
          onChange={(event) =>
            onChangeLightsSettings({
              ...lightsSettings,
              enabled: event.target.checked,
            })
          }
        />{" "}
        Enable lights automation
      </label>
      <label>
        <input
          type="checkbox"
          checked={lightsSettings.autoOnBedtime}
          disabled={!lightsSettings.enabled}
          onChange={(event) =>
            onChangeLightsSettings({
              ...lightsSettings,
              autoOnBedtime: event.target.checked,
            })
          }
        />{" "}
        Send automatically at bedtime
      </label>
      <p className="note">
        {lightsSettings.lastSignalDate
          ? `Last signal sent: ${lightsSettings.lastSignalDate} (${lightsSettings.lastSignalSource ?? "manual"}).`
          : "No lights-off signal sent yet."}
      </p>
      <div className="preview-actions">
        <button type="button" disabled={busy} onClick={handleTest}>
          Send test lights-off signal
        </button>
      </div>
      {status && <p role="status">{status}</p>}
      <details>
        <summary>Samsung Modes and Routines setup steps</summary>
        <ol>
          {SAMSUNG_ROUTINES_SETUP_STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </details>
    </section>
  );
}
