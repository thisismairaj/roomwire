<p align="center">
  <img src="docs/logo.svg" width="96" alt="Roomwire logo">
</p>

<h1 align="center">Roomwire</h1>

<p align="center">One link, one call. WebRTC video and screen sharing with a signalling server that scales across instances.</p>

One link, one call. Roomwire gives two people a video call with screen sharing, straight between their browsers, with no sign-up and no app. The interesting part is the signalling server behind it: it is stateless per instance, so you can run as many copies as you like behind a load balancer and two callers who land on different servers still find each other.

| Start | Waiting for the other person | In the call |
|---|---|---|
| ![Home](docs/home.png) | ![Waiting](docs/waiting.png) | ![Call](docs/call.png) |

*(The green test pattern is Chrome's fake camera, used by the automated browser test.)*

## How a call works

```
  Browser A                Signalling servers (any number)             Browser B
  ---------                --------------------------------             ---------
  POST /api/rooms  ----->  new room id + signed join token
  share link /r/<room>#t=<token>  - - - - - - - - - - - - - - - - - ->  opens link

  WS /ws {join, token} ->  server 1 --+                  +-- server 2 <- WS /ws {join, token}
                                      |     Redis        |
                                      +-- seats (ZSET) --+   at most 2 per room, atomic
                                      +-- pub/sub -------+   offer, answer, ICE candidates

  <================ media flows directly, peer to peer (STUN, or a TURN relay) ===============>
```

1. **Create a room.** `POST /api/rooms` returns a random room id and a join token: the room id and an expiry, signed with HMAC-SHA256. The link carries the token after `#`, in the URL fragment, which browsers never send to servers, so it stays out of access logs and referrer headers.
2. **Join.** Each browser opens a WebSocket to `/ws` and sends `{type: "join", token}` as its first message. The server checks the signature and expiry and takes a seat in the room. A third person gets `room-full`.
3. **Signal.** The browsers swap an SDP offer and answer and their ICE candidates through the server. Each instance subscribes to a Redis channel per room only while it has someone in that room, and never echoes a message back to its sender.
4. **Connect.** WebRTC finds a route (STUN for public addresses, a TURN relay behind strict firewalls) and the video flows peer to peer. The server never sees the media.

## Design decisions

- **Seats are taken atomically in Redis.** A Lua script drops stale members, checks the count and adds the new one in a single step, so two callers racing on two servers can't both take the last seat. There's a test that races four joins across two instances and expects exactly two to get in.
- **Members expire on their own.** Each seat is scored by its last heartbeat (Redis server time, so instance clocks don't matter). If a server crashes without cleaning up, its callers' seats free themselves within a minute.
- **The newcomer makes the first offer.** The peer already in the room builds its side when that offer arrives. Peer connections also use the spec's [perfect negotiation](https://w3c.github.io/webrtc-pc/#perfect-negotiation-example) pattern, so later renegotiation (screen share with no camera, ICE restart after a network change) is safe from either side.
- **Screen share swaps the track, not the connection.** `RTCRtpSender.replaceTrack` changes camera to screen and back without renegotiating.
- **TURN credentials are short-lived.** `/api/ice` hands out time-limited credentials in the TURN REST format that coturn accepts with `use-auth-secret`; the long-term secret never leaves the server.
- **The server distrusts its input.** Messages are validated with zod, capped at 16 KB, and rate-limited per socket with a token bucket. A socket that doesn't join within 5 seconds, or stops answering pings, is closed. Room creation is rate-limited per IP.

## Run it

Needs Node 22+.

```bash
npm install
npm run build
PORT=8080 WEB_DIR=web/dist node server/dist/index.js   # open http://localhost:8080
```

For development, run `npm run dev` (server on :8080) and `npm run dev -w web` (Vite on :5173, which proxies the API and WebSocket).

**Two servers, one Redis**, to watch horizontal scaling work:

```bash
TOKEN_SECRET=$(openssl rand -hex 32) docker compose up --build
```

Start a call on http://localhost:8081, then open the same link with port 8082 in another browser. The two callers are on different servers and still connect.

### Configuration

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | HTTP and WebSocket port |
| `TOKEN_SECRET` | random per process | Signs join tokens. Required in production, and must match on every instance. |
| `TOKEN_TTL_SECONDS` | `86400` | How long a call link stays valid |
| `REDIS_URL` | empty (in-memory) | Set it to run more than one instance |
| `STUN_URLS` | Google's public STUN | Comma-separated |
| `TURN_URLS`, `TURN_SECRET` | empty | coturn URLs and its `static-auth-secret`; TURN is offered only when both are set |
| `WEB_DIR` | empty | Folder with the built web app to serve |
| `TRUST_PROXY` | off | Use the first `X-Forwarded-For` hop for rate limits (set only behind a proxy you control) |

## Tests

```bash
npm test                                  # unit + integration, in-memory
REDIS_URL=redis://localhost:6379 npm test # adds the two-instance Redis tests
npm run build && npm run e2e              # two real Chrome tabs with a fake camera make a call
REDIS_URL=redis://localhost:6379 npm run e2e   # ...with each tab on a different server instance
```

The browser test checks that both tabs receive live video, that leaving frees the seat for a third person, and that screen sharing keeps video flowing. CI runs all of it on every push, against a real Redis.

## Limits

- Two people per room. Group calls would need an SFU (a media server such as LiveKit or mediasoup), since sending video to everyone from every browser stops scaling after about four people.
- Without a TURN server, calls between two strict corporate or mobile networks can fail to connect. Run coturn and set `TURN_URLS` and `TURN_SECRET`.
- Room state lives in Redis, so any instance can serve any caller. Rate limits are counted per instance, not globally.

## License

MIT
