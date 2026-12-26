import { Component, type ErrorInfo, type ReactNode } from "react";
import {
  formatStorageError,
  openDatabase,
  readAllStoresForBackup,
  readRawStoresForRecovery,
} from "./storage.js";

type State = {
  failed: boolean;
  message: string;
};

export class AppBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false, message: "" };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Keep local IndexedDB data untouched for recovery.
  }

  private exportRawBackup = async (): Promise<void> => {
    let db: IDBDatabase | null = null;
    try {
      db = await openDatabase();
      let payload: Record<string, unknown>;
      let recoveryMode = false;
      try {
        const snapshot = await readAllStoresForBackup(db);
        payload = {
          format: "daybook-backup",
          version: 1,
          exportedAt: new Date().toISOString(),
          ...snapshot,
        };
      } catch {
        const rawStores = await readRawStoresForRecovery(db);
        payload = {
          format: "daybook-raw-recovery",
          version: 1,
          exportedAt: new Date().toISOString(),
          ...rawStores,
        };
        recoveryMode = true;
      }
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = recoveryMode
        ? "daybook-raw-recovery.json"
        : "daybook-backup.json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.setState({
        message: recoveryMode
          ? "Raw recovery export saved because settings looked damaged. " +
            "Your other data stays on device."
          : "Backup exported. Your data stays on device.",
      });
    } catch (reason) {
      this.setState({
        message: formatStorageError(
          reason,
          "Could not export backup from local storage.",
        ),
      });
    } finally {
      db?.close();
    }
  };

  render() {
    if (this.state.failed) {
      return (
        <main>
          <section role="alert" className="banner">
            <h1>Daybook hit a problem</h1>
            <p>
              Your local data has not been deleted. Reload the page. If it keeps
              happening, export a backup before clearing site data.
            </p>
            <div className="preview-actions">
              <button
                type="button"
                className="primary"
                onClick={() => window.location.reload()}
              >
                Reload Daybook
              </button>
              <button type="button" onClick={() => void this.exportRawBackup()}>
                Export backup
              </button>
            </div>
            {this.state.message && <p className="note">{this.state.message}</p>}
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}
