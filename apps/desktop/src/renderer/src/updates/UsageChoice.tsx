import { useEffect, useState } from "react";
import controls from "../components/controls.module.css";
import styles from "./UpdateNotice.module.css";

export function useUsageChoice(surface: "setup" | "update") {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const bridge = window.kepler;
    if (!bridge?.usageChoice || !bridge.setUsagePing) return;
    let live = true;
    const close = () => {
      live = false;
      setDue(false);
    };
    const unsubscribe = bridge.onUsageChoice?.(close);
    void bridge
      .usageChoice()
      .then((choice) => {
        if (live) setDue(choice === surface);
      })
      .catch(() => {});
    return () => {
      live = false;
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, [surface]);
  return due ? () => setDue(false) : null;
}

export function UsageChoice({ close, upgrade = false }: { close: () => void; upgrade?: boolean }) {
  useEffect(() => {
    if (upgrade) void window.kepler.markUsageOfferSeen?.().catch(() => {});
  }, [upgrade]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(enabled: boolean) {
    if (saving || !window.kepler.setUsagePing) return;
    setSaving(true);
    try {
      await window.kepler.setUsagePing(enabled);
      close();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }
  return (
    <section className={styles.choice} aria-label="Optional usage reporting">
      <strong>Help count active installs</strong>
      <p className={styles.text}>
        Once a day, Memento can send its version, your operating system and whether this is the
        first use this week or month. The first report marks a new or existing install. No ID or
        library content.
      </p>
      <p className={styles.text}>Off by default. Change anytime in Settings → Updates.</p>
      <div className={styles.actions}>
        <button
          className={controls.secondary}
          type="button"
          disabled={saving}
          onClick={() => void choose(true)}
        >
          Allow usage reporting
        </button>
        <button
          className={controls.secondary}
          type="button"
          disabled={saving}
          onClick={() => void choose(false)}
        >
          No thanks
        </button>
      </div>
      {failed && (
        <p role="alert" className={styles.error}>
          Couldn’t save your choice. Reporting stays off. Try again.
        </p>
      )}
    </section>
  );
}
