import { GpuWindow, webgpu } from "electrobun/main";
import type { GpuStatus } from "../shared/rpc-schema";

export type GpuDeps = { log: (line: string) => void; report: (status: GpuStatus) => void };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Spike test frame: one window whose clear colour cycles, proving device init and presentation.
export async function startGpu({ log, report }: GpuDeps): Promise<void> {
  const started = performance.now();
  try {
    const win = new GpuWindow({
      title: "ummea WebGPU",
      frame: { x: 1040, y: 80, width: 480, height: 320 },
    });
    const canvas = webgpu.utils.createCanvasShim(win);
    const context = canvas.getContext("webgpu");
    if (!context) throw new Error("createCanvasShim returned no webgpu context");
    const adapter = await webgpu.navigator.requestAdapter({ compatibleSurface: context });
    const device = await adapter.requestDevice();
    context.configure({ device, format: webgpu.navigator.getPreferredCanvasFormat() });
    const name = adapter.info.description || adapter.info.device || "unknown";
    let frames = 0;
    const draw = () => {
      const t = frames++ / 60;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            clearValue: { r: (Math.sin(t) + 1) / 2, g: (Math.sin(t + 2) + 1) / 2, b: 0.5, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.end();
      device.queue.submit([encoder.finish()]);
    };
    draw();
    log(`webgpu ready adapter=${name} in ${Math.round(performance.now() - started)} ms`);
    report({ state: "ok", adapter: name, error: null });
    const timer = setInterval(() => {
      try {
        draw();
      } catch (error) {
        clearInterval(timer);
        log(`webgpu frame failed: ${message(error)}`);
        report({ state: "failed", adapter: name, error: message(error) });
      }
    }, 1000 / 60);
  } catch (error) {
    log(`webgpu failed: ${message(error)}`);
    report({ state: "failed", adapter: null, error: message(error) });
  }
}
