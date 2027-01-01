import type { SignalData } from "./protocol";

/**
 * One RTCPeerConnection using the "perfect negotiation" pattern from the WebRTC spec: both sides
 * may send offers; on a collision the polite peer rolls back and the impolite one wins. This keeps
 * renegotiation (screen share, ICE restart) safe whichever side starts it.
 */
export class PeerLink {
  readonly pc: RTCPeerConnection;
  private makingOffer = false;
  private ignoreOffer = false;
  private settingRemoteAnswer = false;
  private closed = false;

  constructor(
    iceServers: RTCIceServer[],
    private readonly polite: boolean,
    localStream: MediaStream | null,
    private readonly send: (data: SignalData) => void,
    onRemoteStream: (stream: MediaStream) => void,
    onState: (state: RTCPeerConnectionState) => void,
  ) {
    this.pc = new RTCPeerConnection({ iceServers });
    if (localStream) {
      for (const track of localStream.getTracks()) this.pc.addTrack(track, localStream);
    } else {
      // No camera or mic: still ask to receive, so the other side's media arrives.
      this.pc.addTransceiver("audio", { direction: "recvonly" });
      this.pc.addTransceiver("video", { direction: "recvonly" });
    }

    this.pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await this.pc.setLocalDescription();
        this.sendDescription();
      } catch (err) {
        console.warn("negotiation failed", err);
      } finally {
        this.makingOffer = false;
      }
    };
    this.pc.onicecandidate = ({ candidate }) => this.send({ candidate: candidate ? candidate.toJSON() : null });
    this.pc.ontrack = ({ track, streams }) => onRemoteStream(streams[0] ?? new MediaStream([track]));
    this.pc.onconnectionstatechange = () => {
      onState(this.pc.connectionState);
      // Network changed (Wi-Fi to mobile, VPN): find a new route without ending the call.
      if (this.pc.connectionState === "failed") this.pc.restartIce();
    };
  }

  async handle(data: SignalData): Promise<void> {
    if (this.closed) return;
    try {
      if ("description" in data) {
        const description = data.description;
        const readyForOffer =
          !this.makingOffer && (this.pc.signalingState === "stable" || this.settingRemoteAnswer);
        const collision = description.type === "offer" && !readyForOffer;
        this.ignoreOffer = !this.polite && collision;
        if (this.ignoreOffer) return;
        this.settingRemoteAnswer = description.type === "answer";
        await this.pc.setRemoteDescription(description); // a polite peer rolls back its own offer here
        this.settingRemoteAnswer = false;
        if (description.type === "offer") {
          await this.pc.setLocalDescription();
          this.sendDescription();
        }
      } else if (data.candidate) {
        try {
          await this.pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!this.ignoreOffer) throw err; // candidates for an offer we ignored are expected to fail
        }
      }
    } catch (err) {
      console.warn("signal handling failed", err);
    }
  }

  private videoSender?: RTCRtpSender;

  /**
   * Swaps the outgoing video (camera <-> screen). Reuses the existing video sender, which needs no
   * renegotiation; only when there was no camera at all is a track added (and negotiated).
   */
  async replaceVideo(track: MediaStreamTrack, stream: MediaStream): Promise<void> {
    const sender = this.videoSender ?? this.pc.getSenders().find((s) => s.track?.kind === "video");
    if (sender) {
      this.videoSender = sender;
      await sender.replaceTrack(track);
    } else {
      this.videoSender = this.pc.addTrack(track, stream);
    }
  }

  close(): void {
    this.closed = true;
    this.pc.onnegotiationneeded = this.pc.onicecandidate = this.pc.ontrack = this.pc.onconnectionstatechange = null;
    this.pc.close();
  }

  private sendDescription(): void {
    const d = this.pc.localDescription;
    if (d) this.send({ description: { type: d.type, sdp: d.sdp } });
  }
}
