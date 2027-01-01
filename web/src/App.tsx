import { useEffect, useState } from "react";
import { Call } from "./Call";
import { Home } from "./Home";
import { parseCallUrl } from "./lib/media";

/** Two screens, no router library: "/" starts a call, "/r/<roomId>#t=<token>" is the call. */
export function App() {
  const [url, setUrl] = useState(() => ({ path: location.pathname, hash: location.hash }));
  useEffect(() => {
    const sync = () => setUrl({ path: location.pathname, hash: location.hash });
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  const go = (to: string) => {
    history.pushState(null, "", to);
    setUrl({ path: location.pathname, hash: location.hash });
  };

  if (url.path.startsWith("/r/")) {
    const call = parseCallUrl(url.path, url.hash);
    if (!call) {
      return (
        <main className="center">
          <h1>This link is incomplete</h1>
          <p className="muted">Ask for the full link again; the part after # is the key to the call.</p>
          <button onClick={() => go("/")}>Start a new call</button>
        </main>
      );
    }
    // key: a new link remounts the call with fresh state.
    return <Call key={call.roomId} roomId={call.roomId} token={call.token} onLeave={() => go("/")} />;
  }
  return <Home onStart={go} />;
}
