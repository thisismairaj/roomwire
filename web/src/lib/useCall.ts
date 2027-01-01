import { useCallback, useEffect, useRef, useState } from "react";
import { getIceServers, getLocalMedia } from "./media";
import { PeerLink } from "./peer";
import type { ServerMessage } from "./protocol";
import { Signalling, type SignallingStatus } from "./signalling";

export type Phase = "starting" | "waiting" | "connecting" | "connected" | "reconnecting" | "ended" | "failed";

export interface CallState {
  phase: Phase;
  error: string;
  notice: string;
  local: MediaStream | null;
  remote: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  sharing: boolean;
}

/**
 * Everything a call needs: local media, signalling, and one PeerLink per remote peer session.
 * The peer who joins second creates the connection and makes the first offer; the peer already in
 * the room creates its side when that offer arrives. Later renegotiations can start on either side.
 */
export function useCall(token: string) {
  const [state, setState] = useState<CallState>({
    phase: "starting", error: "", notice: "", local: null, remote: null, micOn: true, camOn: true, sharing: false,
  });
  const patch = (p: Partial<CallState>) => setState((s) => ({ ...s, ...p }));
  const link = useRef<PeerLink | null>(null);
  const signalling = useRef<Signalling | null>(null);
  const local = useRef<MediaStream | null>(null);
  const screen = useRef<MediaStreamTrack | null>(null);
  const polite = useRef(false);
  /** The other person's current peer id; messages about anyone else are stale and ignored. */
  const remoteId = useRef<string | null>(null);
  const ice = useRef<RTCIceServer[]>([]);

  const dropLink = () => {
    link.current?.close();
    link.current = null;
    patch({ remote: null });
  };

  const newLink = useCallback(() => {
    dropLink();
    const l = new PeerLink(
      ice.current,
      polite.current,
      local.current,
      (data) => signalling.current?.send(data),
      (remote) => patch({ remote }),
      (pcState) => {
        if (pcState === "connected") patch({ phase: "connected" });
        else if (pcState === "failed" || pcState === "disconnected") patch({ phase: "reconnecting" });
      },
    );
    if (screen.current && local.current) void l.replaceVideo(screen.current, local.current);
    link.current = l;
    patch({ phase: "connecting" });
    return l;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const onMessage = (msg: ServerMessage) => {
      switch (msg.type) {
        case "welcome":
          polite.current = msg.polite;
          remoteId.current = msg.peers[0] ?? null;
          if (remoteId.current) newLink();
          else {
            dropLink();
            patch({ phase: "waiting" });
          }
          break;
        case "peer-joined":
          // The newcomer sends the first offer; we build our side when it arrives (below). Letting
          // only one side start avoids an offer collision on every join.
          remoteId.current = msg.peerId;
          dropLink();
          patch({ phase: "connecting" });
          break;
        case "peer-left":
          if (msg.peerId !== remoteId.current) break;
          remoteId.current = null;
          dropLink();
          patch({ phase: "waiting" });
          break;
        case "signal":
          if (msg.from !== remoteId.current) break;
          void (link.current ?? newLink()).handle(msg.data);
          break;
      }
    };
    const onStatus = (s: SignallingStatus) => {
      if (s.kind === "failed") patch({ phase: "failed", error: s.reason });
      else if (s.kind === "reconnecting") patch({ phase: "reconnecting" });
    };

    (async () => {
      try {
        const [media, servers] = await Promise.all([getLocalMedia(), getIceServers(token)]);
        if (cancelled) return media.stream?.getTracks().forEach((t) => t.stop());
        local.current = media.stream;
        ice.current = servers;
        patch({
          local: media.stream,
          notice: media.notice,
          micOn: Boolean(media.stream?.getAudioTracks().length),
          camOn: Boolean(media.stream?.getVideoTracks().length),
        });
        signalling.current = new Signalling(token, onMessage, onStatus);
        signalling.current.start();
      } catch (err) {
        if (!cancelled) patch({ phase: "failed", error: (err as Error).message });
      }
    })();

    return () => {
      cancelled = true;
      signalling.current?.stop();
      link.current?.close();
      local.current?.getTracks().forEach((t) => t.stop());
      screen.current?.stop();
    };
  }, [token, newLink]);

  const toggle = (kind: "audio" | "video") => {
    const tracks = kind === "audio" ? local.current?.getAudioTracks() : local.current?.getVideoTracks();
    if (!tracks?.length) return;
    const on = !tracks[0]!.enabled;
    tracks.forEach((t) => (t.enabled = on));
    patch(kind === "audio" ? { micOn: on } : { camOn: on });
  };

  const stopShare = async () => {
    screen.current?.stop();
    screen.current = null;
    const cam = local.current?.getVideoTracks()[0];
    if (cam && local.current) await link.current?.replaceVideo(cam, local.current);
    patch({ sharing: false });
  };

  const toggleShare = async () => {
    if (screen.current) return stopShare();
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = display.getVideoTracks()[0]!;
      screen.current = track;
      track.onended = () => void stopShare(); // the browser's own "Stop sharing" button
      await link.current?.replaceVideo(track, display);
      patch({ sharing: true });
    } catch {
      /* the user cancelled the picker */
    }
  };

  const hangUp = () => {
    signalling.current?.stop();
    dropLink();
    local.current?.getTracks().forEach((t) => t.stop());
    screen.current?.stop();
    patch({ phase: "ended", local: null, sharing: false });
  };

  return { state, toggleMic: () => toggle("audio"), toggleCam: () => toggle("video"), toggleShare, hangUp };
}
