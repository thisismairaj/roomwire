/** Camera + mic if allowed, then mic only, then nothing (the call still works, receive-only). */
export async function getLocalMedia(): Promise<{ stream: MediaStream | null; notice: string }> {
  if (!navigator.mediaDevices?.getUserMedia) {
    return { stream: null, notice: "This browser can't use a camera here (it needs HTTPS)." };
  }
  try {
    return { stream: await navigator.mediaDevices.getUserMedia({ video: true, audio: true }), notice: "" };
  } catch {
    try {
      return { stream: await navigator.mediaDevices.getUserMedia({ audio: true }), notice: "Camera unavailable, joining with audio only." };
    } catch {
      return { stream: null, notice: "No camera or microphone allowed. You can still see and hear the other person." };
    }
  }
}

export async function getIceServers(token: string): Promise<RTCIceServer[]> {
  const res = await fetch("/api/ice", { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) throw new Error("This call link is invalid or has expired.");
  if (!res.ok) throw new Error("Couldn't reach the server. Check your connection and reload.");
  return ((await res.json()) as { iceServers: RTCIceServer[] }).iceServers;
}

/** Reads /r/<roomId>#t=<token>. The token sits in the fragment, which browsers never send to servers. */
export function parseCallUrl(pathname: string, hash: string): { roomId: string; token: string } | null {
  const roomId = /^\/r\/([A-Za-z0-9_-]{10,32})\/?$/.exec(pathname)?.[1];
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("t");
  return roomId && token ? { roomId, token } : null;
}
