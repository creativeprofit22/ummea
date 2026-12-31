import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Electroview } from "electrobun/view";
import type { ClaudeSignInResult, ClaudeStatus, ShellRPC } from "../../shared/rpc-schema";
import { ClaudeAccount } from "./claude-account";
import { Keys } from "./keys";
import { shellViewRPCConfig } from "./handlers";
import { WindowErrorBoundary } from "./window-error";

let signInDone: (result: ClaudeSignInResult) => void = () => {};
let statusChanged: (status: ClaudeStatus) => void = () => {};
const rpc = Electroview.defineRPC<ShellRPC>(
  shellViewRPCConfig({
    onClaudeSignInDone: (result) => signInDone(result),
    onClaudeStatusChanged: (status) => statusChanged(status),
    // Nothing imports from the window yet; the import control (Roadmap UX-3) listens here.
    onMediaImported: () => {},
  }),
);
new Electroview({ rpc });

const MEDIA_ERRORS = ["", "MEDIA_ERR_ABORTED", "MEDIA_ERR_NETWORK", "MEDIA_ERR_DECODE"];
const describeMediaError = (error: MediaError | null) =>
  error
    ? `${MEDIA_ERRORS[error.code] ?? "MEDIA_ERR_SRC_NOT_SUPPORTED"} (${error.code}): ${error.message}`
    : "unknown";

function App() {
  const [src, setSrc] = useState<string | null>(null);
  const [video, setVideo] = useState("loading");

  useEffect(() => {
    rpc.request
      .sampleVideo()
      .then((v) => setSrc(v.url))
      .catch((error: unknown) => {
        setVideo(`sampleVideo failed: ${String(error)}`);
        rpc.send.viewReady({ ms: performance.now(), videoOk: false, error: String(error) });
      });
  }, []);

  return (
    <main>
      <h1>ummea shell spike</h1>
      <ClaudeAccount
        rpc={rpc}
        onSignInDone={(handler) => {
          signInDone = handler;
        }}
        onStatusChanged={(handler) => {
          statusChanged = handler;
        }}
      />
      <Keys rpc={rpc} />
      {src && (
        <video
          src={src}
          controls
          muted
          autoPlay
          loop
          onLoadedData={() => {
            setVideo(`ok: ${src}`);
            rpc.send.viewReady({ ms: performance.now(), videoOk: true });
          }}
          onError={(event) => {
            const error = describeMediaError(event.currentTarget.error);
            setVideo(`failed: ${error}`);
            rpc.send.viewReady({ ms: performance.now(), videoOk: false, error });
          }}
        />
      )}
      <p>video: {video}</p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <WindowErrorBoundary
    onError={(error) => rpc.send.viewError({ error })}
    onReload={() => location.reload()}
  >
    <App />
  </WindowErrorBoundary>,
);
