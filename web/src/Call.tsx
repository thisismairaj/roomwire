import { useState } from "react";
import { useCall, type Phase } from "./lib/useCall";
import { Video } from "./Video";

const STATUS: Record<Phase, string> = {
  starting: "Getting your camera ready...",
  waiting: "Waiting for the other person to open the link",
  connecting: "Connecting...",
  connected: "Connected",
  reconnecting: "Connection dropped, reconnecting...",
  ended: "You left the call",
  failed: "Can't join this call",
};

export function Call({ token, onLeave }: { roomId: string; token: string; onLeave: () => void }) {
  const { state, toggleMic, toggleCam, toggleShare, hangUp } = useCall(token);
  const [copied, setCopied] = useState(false);
  const link = location.href;

  const copy = async () => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (state.phase === "failed" || state.phase === "ended") {
    return (
      <main className="center">
        <h1>{STATUS[state.phase]}</h1>
        {state.error && <p className="error">{state.error}</p>}
        <button className="primary" onClick={onLeave}>Start a new call</button>
      </main>
    );
  }

  const canShare = typeof navigator.mediaDevices?.getDisplayMedia === "function";
  return (
    <main className="call">
      <div className="stage">
        {state.remote ? (
          <Video stream={state.remote} label="Other person" className="remote" />
        ) : (
          <div className="placeholder">
            <p data-testid="status">{STATUS[state.phase]}</p>
            {state.phase === "waiting" && (
              <div className="share">
                <input readOnly value={link} aria-label="Call link" onFocus={(e) => e.target.select()} />
                <button onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
              </div>
            )}
          </div>
        )}
        {state.local && <Video stream={state.local} muted label="You" className="local" />}
      </div>
      <p className="status" data-testid="phase" data-phase={state.phase}>
        {/* Before the other person arrives, the status is already shown in the middle of the stage. */}
        {state.remote && STATUS[state.phase]}
        {state.notice && <span className="muted">{state.remote ? " · " : ""}{state.notice}</span>}
      </p>
      <nav className="controls">
        <button onClick={toggleMic} aria-pressed={!state.micOn}>{state.micOn ? "Mute" : "Unmute"}</button>
        <button onClick={toggleCam} aria-pressed={!state.camOn}>{state.camOn ? "Camera off" : "Camera on"}</button>
        {canShare && (
          <button onClick={toggleShare} aria-pressed={state.sharing} disabled={state.phase !== "connected" && !state.sharing}>
            {state.sharing ? "Stop sharing" : "Share screen"}
          </button>
        )}
        <button className="danger" onClick={hangUp}>Leave</button>
      </nav>
    </main>
  );
}
