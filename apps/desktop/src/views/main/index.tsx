import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Electroview } from "electrobun/view";
import type { GpuStatus, ShellRPC } from "../../shared/rpc-schema";
import type { ClaudeSignInResult } from "../../shared/rpc-schema";
import { ClaudeAccount } from "./claude-account";
import { gpuLabel, shellViewRPCConfig } from "./handlers";

let setGpu: (status: GpuStatus) => void = () => {};
let signInDone: (result: ClaudeSignInResult) => void = () => {};
const rpc = Electroview.defineRPC<ShellRPC>(
  shellViewRPCConfig({
    onGpuStatus: (status) => setGpu(status),
    onClaudeSignInDone: (result) => signInDone(result),
  }),
);
new Electroview({ rpc });

const MEDIA_ERRORS = ["", "MEDIA_ERR_ABORTED", "MEDIA_ERR_NETWORK", "MEDIA_ERR_DECODE"];
const describe = (error: MediaError | null) =>
  error
    ? `${MEDIA_ERRORS[error.code] ?? "MEDIA_ERR_SRC_NOT_SUPPORTED"} (${error.code}): ${error.message}`
    : "unknown";

function App() {
  const [src, setSrc] = useState<string | null>(null);
  const [video, setVideo] = useState("loading");
  const [gpu, setGpuState] = useState<GpuStatus | null>(null);

  useEffect(() => {
    setGpu = setGpuState;
    // Pull the current status: pushes sent before mount were dropped.
    rpc.request
      .gpuStatus()
      .then(setGpuState)
      .catch((error: unknown) =>
        setGpuState({
          state: "failed",
          adapter: null,
          error: `gpuStatus failed: ${String(error)}`,
        }),
      );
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
      />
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
            const error = describe(event.currentTarget.error);
            setVideo(`failed: ${error}`);
            rpc.send.viewReady({ ms: performance.now(), videoOk: false, error });
          }}
        />
      )}
      <p>video: {video}</p>
      <p>webgpu: {gpuLabel(gpu)}</p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
