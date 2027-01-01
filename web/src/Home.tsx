import { useState } from "react";

export function Home({ onStart }: { onStart: (path: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const start = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/rooms", { method: "POST" });
      if (!res.ok) throw new Error(res.status === 429 ? "Too many new calls. Try again in a minute." : "Couldn't start a call.");
      const { roomId, token } = (await res.json()) as { roomId: string; token: string };
      onStart(`/r/${roomId}#t=${encodeURIComponent(token)}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="center">
      <h1>One link. One call.</h1>
      <p className="muted">
        Video and screen sharing between two browsers. No sign-up, no app. Media goes straight between you and the other person.
      </p>
      <button className="primary" onClick={start} disabled={busy}>
        {busy ? "Starting..." : "Start a call"}
      </button>
      {error && <p className="error">{error}</p>}
    </main>
  );
}
