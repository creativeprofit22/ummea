// The one owner of the graphics card: opens it once per launch, proves it with a real job, runs
// picture jobs, and steps down to the CPU code for the rest of the launch when anything fails.
// Decision and rules: docs/research/gpu.md.
import { errorText } from "@ummea/agent";
import { elapsed, type Log } from "./ffmpeg";

export type GpuErrorCode = "no_card" | "start_failed" | "lost" | "job_failed";

export class GpuError extends Error {
  readonly code: GpuErrorCode;
  constructor(code: GpuErrorCode, message: string) {
    super(message);
    this.name = "GpuError";
    this.code = code;
  }
}

export type PictureJob = {
  // WGSL with `fn draw(at: vec2i) -> vec4f`: the premultiplied colour of one output pixel. It reads
  // the input with `textureLoad(picture, at, 0)`.
  shader: string;
  // Premultiplied RGBA, as canvas.data() gives.
  picture: Uint8Array;
  width: number;
  height: number;
};

export type Card = {
  name: string;
  driver: string;
  device: GPUDevice;
  // Runs a job on its own. A fault of the card becomes a GpuError; an error of the job's own, such as a
  // missing file, is passed on.
  work<T>(job: () => T | Promise<T>): Promise<T>;
  // Straight-alpha RGBA, as FFmpeg takes.
  run(job: PictureJob): Promise<Uint8Array>;
  // What jobs keep on the card, until free() or release().
  texture(descriptor: GPUTextureDescriptor): GPUTexture;
  buffer(descriptor: GPUBufferDescriptor): GPUBuffer;
  free(held: GPUTexture | GPUBuffer): void;
  // Frees everything held on the card, after any job still running. The card stays open.
  release(): Promise<void>;
};

export type OpenOptions = {
  log: Log;
  // Tests only: part of a card's name. The only way to get Windows' slow software card.
  adapter?: string;
  // Tests only: stands in for the native package.
  load?: () => Promise<{ create(options: string[]): GPU }>;
};

// The WebGPU spec's flag values; the package keeps them off the global scope.
export const TEXTURE = { COPY_SRC: 1, COPY_DST: 2, BINDING: 4, TARGET: 16 };
export const BUFFER = { MAP_READ: 1, COPY_DST: 8, VERTEX: 32, UNIFORM: 64 };
export const MAP_READ = 1;
export const STAGE = { VERTEX: 1, FRAGMENT: 2 };

export const FORMAT = "rgba8unorm";
// Copies off the card need rows in multiples of this many bytes.
export const rowBytesFor = (width: number) => Math.ceil((width * 4) / 256) * 256;
const ERROR_SCOPES = ["validation", "out-of-memory", "internal"] as const;
// The names of what a failed promise of the card's own rejects with.
const CARD_ERRORS = ["AbortError", "OperationError", "GPUPipelineError"];

export const FULL_FRAME = `
@vertex fn full_frame(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[i], 0, 1);
}
fn straightened(c: vec4f) -> vec4f {
  if (c.a <= 0) { return vec4f(0); }
  return vec4f(c.rgb / c.a, c.a);
}
`;
const PICTURE = `
@group(0) @binding(0) var picture: texture_2d<f32>;
@fragment fn straight(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return straightened(draw(vec2i(p.xy)));
}
`;

const oneLine = (error: unknown) => errorText(error).replace(/\s+/g, " ").trim().slice(0, 300);

type Frame = {
  width: number;
  height: number;
  rowBytes: number;
  picture: GPUTexture;
  output: GPUTexture;
  back: GPUBuffer;
  bind: GPUBindGroup;
};

function createCard(device: GPUDevice, name: string, driver: string): Card {
  const layout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: STAGE.FRAGMENT, texture: {} }],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipelines = new Map<string, GPURenderPipeline>();
  let frame: Frame | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const held = new Set<GPUTexture | GPUBuffer>();

  function hold<T extends GPUTexture | GPUBuffer>(made: T): T {
    held.add(made);
    return made;
  }
  const createTexture = (descriptor: GPUTextureDescriptor) =>
    hold(device.createTexture(descriptor));
  const createBuffer = (descriptor: GPUBufferDescriptor) => hold(device.createBuffer(descriptor));
  function free(made: GPUTexture | GPUBuffer): void {
    if (held.delete(made)) made.destroy();
  }
  function freeAll(): void {
    for (const made of held) made.destroy();
    held.clear();
    frame = null;
  }

  function inTurn<T>(work: () => T | Promise<T>): Promise<T> {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }

  function freeFrame(): void {
    if (frame) for (const made of [frame.picture, frame.output, frame.back]) free(made);
    frame = null;
  }

  function frameFor(width: number, height: number): Frame {
    if (frame?.width === width && frame.height === height) return frame;
    freeFrame();
    const texture = (usage: number) =>
      createTexture({ size: { width, height }, format: FORMAT, usage });
    const rowBytes = rowBytesFor(width);
    const picture = texture(TEXTURE.BINDING | TEXTURE.COPY_DST);
    const output = texture(TEXTURE.TARGET | TEXTURE.COPY_SRC);
    const back = createBuffer({
      size: rowBytes * height,
      usage: BUFFER.MAP_READ | BUFFER.COPY_DST,
    });
    const bind = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: picture.createView() }],
    });
    frame = { width, height, rowBytes, picture, output, back, bind };
    return frame;
  }

  async function pipelineFor(shader: string): Promise<GPURenderPipeline> {
    const known = pipelines.get(shader);
    if (known) return known;
    const module = device.createShaderModule({ code: FULL_FRAME + PICTURE + shader });
    const made = await device.createRenderPipelineAsync({
      layout: pipelineLayout,
      vertex: { module, entryPoint: "full_frame" },
      fragment: { module, entryPoint: "straight", targets: [{ format: FORMAT }] },
    });
    pipelines.set(shader, made);
    return made;
  }

  // Without these a bad job hands back blank pixels instead of failing.
  async function checked<T>(job: () => T | Promise<T>): Promise<T> {
    for (const scope of ERROR_SCOPES) device.pushErrorScope(scope);
    const [result] = await Promise.allSettled([(async () => job())()]);
    const errors = await Promise.allSettled(ERROR_SCOPES.map(() => device.popErrorScope()));
    for (const e of errors) {
      if (e.status === "rejected") throw await failure(e.reason);
      if (e.value) throw await failure(new Error(e.value.message));
    }
    if (result.status === "fulfilled") return result.value;
    const failed = await failure(result.reason);
    throw failed.code === "lost" || CARD_ERRORS.includes(result.reason?.name)
      ? failed
      : result.reason;
  }

  async function draw({ shader, picture, width, height }: PictureJob): Promise<Uint8Array> {
    const pipeline = await pipelineFor(shader);
    const f = frameFor(width, height);
    const size = { width, height };
    const row = width * 4;
    device.queue.writeTexture(
      { texture: f.picture },
      picture as Uint8Array<ArrayBuffer>,
      { bytesPerRow: row },
      size,
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: f.output.createView(), loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, f.bind);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer(
      { texture: f.output },
      { buffer: f.back, bytesPerRow: f.rowBytes },
      size,
    );
    device.queue.submit([encoder.finish()]);
    await f.back.mapAsync(MAP_READ);
    const padded = new Uint8Array(f.back.getMappedRange());
    const pixels = new Uint8Array(row * height);
    for (let y = 0; y < height; y++)
      pixels.set(padded.subarray(y * f.rowBytes, y * f.rowBytes + row), y * row);
    f.back.unmap();
    return pixels;
  }

  // The failed job is often heard of just before the lost card is.
  async function failure(error: unknown): Promise<GpuError> {
    const lost = await Promise.race([device.lost, Bun.sleep(100)]);
    return lost
      ? new GpuError("lost", `the graphics card was lost: ${oneLine(lost.message || lost.reason)}`)
      : new GpuError("job_failed", `a graphics card job failed: ${oneLine(error)}`);
  }

  const work = <T>(job: () => T | Promise<T>) => inTurn(() => checked(job));

  return {
    name,
    driver,
    device,
    work,
    texture: createTexture,
    buffer: createBuffer,
    free,
    run: async (job) => {
      const bytes = job.width * job.height * 4;
      if (job.picture.length !== bytes)
        throw new Error(
          `A ${job.width}x${job.height} picture needs ${bytes} bytes, not ${job.picture.length}.`,
        );
      return work(async () => {
        try {
          return await draw(job);
        } catch (error) {
          freeFrame();
          throw error;
        }
      });
    },
    release: () => inTurn(freeAll),
  };
}

// Solid, half see-through and empty pixels, with red and blue swapped so a plain copy can't pass.
const PROOF = {
  shader: "fn draw(at: vec2i) -> vec4f { return textureLoad(picture, at, 0).bgra; }",
  picture: new Uint8Array([255, 128, 0, 255, 128, 64, 0, 128, 0, 0, 0, 0]),
  width: 3,
  height: 1,
};
const PROVEN = [0, 128, 255, 255, 0, 128, 255, 128, 0, 0, 0, 0];

async function prove(card: Card): Promise<void> {
  const pixels = await card.run(PROOF);
  if (!PROVEN.every((value, i) => Math.abs(value - pixels[i]!) <= 2))
    throw new Error(`the test picture came back wrong (${pixels.join(",")})`);
  await card.release();
}

// Never emptied: the process crashes if one of these is garbage collected.
const kept: GPU[] = [];

async function open({ log, adapter, load }: OpenOptions): Promise<Card> {
  const started = performance.now();
  const startFailed = (error: unknown) =>
    new GpuError("start_failed", `the graphics card did not start: ${oneLine(error)}`);
  let gpu: GPU;
  try {
    // Loaded late, so a missing native file is a reason to use the CPU and not a crash at launch.
    const { create } = await (load ?? (() => import("webgpu")))();
    gpu = create(adapter ? [`adapter=${adapter}`] : []);
    kept.push(gpu);
  } catch (error) {
    throw startFailed(error);
  }
  let found: GPUAdapter | null;
  try {
    found = await gpu.requestAdapter();
  } catch (error) {
    throw new GpuError("no_card", `no usable graphics card: ${oneLine(error)}`);
  }
  if (!found) throw new GpuError("no_card", "no usable graphics card found");
  const { device: name, description, isFallbackAdapter } = found.info;
  if (isFallbackAdapter && !adapter)
    throw new GpuError("no_card", `no usable graphics card: ${name} is software and too slow`);
  try {
    const driver = description.match(/version (\S+)/)?.[1] ?? description;
    const card = createCard(await found.requestDevice(), name, driver);
    await prove(card);
    log(`graphics card ${name}, driver ${driver}, ready in ${elapsed(started)} ms`);
    return card;
  } catch (error) {
    throw startFailed(error);
  }
}

let opened: Promise<Card> | null = null;
let off: GpuError | null = null;

// For the rest of the launch, never back on. Logs the first reason only.
function turnOff(error: GpuError, log: Log): GpuError {
  if (!off) {
    off = error;
    log(`graphics card off until the next launch, using the CPU: ${error.message}`);
  }
  return off;
}

// One start per launch; later callers share the card, or the reason there is none.
export function openCard(options: OpenOptions): Promise<Card> {
  if (off) return Promise.reject(off);
  if (!opened && process.env.UMMEA_GPU === "off" && !options.adapter && !options.load)
    return Promise.reject(turnOff(new GpuError("no_card", "UMMEA_GPU is off"), options.log));
  opened ??= open(options).catch((error: GpuError) => {
    throw turnOff(error, options.log);
  });
  return opened;
}

// FFmpeg reports a frame that failed to draw as its own error, with the card's error as the cause.
function gpuErrorIn(error: unknown): GpuError | null {
  for (let e = error; e instanceof Error; e = e.cause) if (e instanceof GpuError) return e;
  return null;
}

// Runs `card`; if the graphics card fails, runs `cpu` from the start, so one video never mixes the
// two. Other errors, such as a cancelled render, are passed on.
export async function onCard<T>({
  card,
  cpu,
  ...options
}: OpenOptions & { card: (card: Card) => Promise<T>; cpu: () => Promise<T> }): Promise<T> {
  try {
    const ready = await openCard(options);
    try {
      return await card(ready);
    } finally {
      await ready.release();
    }
  } catch (error) {
    const failed = gpuErrorIn(error);
    if (!failed) throw error;
    turnOff(failed, options.log);
  }
  return cpu();
}

// How a card's pictures are told from the CPU's and other cards' in a draft's name.
export const CPU = "cpu";
export const labelOf = ({ name, driver }: Card) => `${name}, driver ${driver}`;

// What onCard would draw with now.
export const drawnWith = (options: OpenOptions): Promise<string> =>
  openCard(options).then(labelOf, () => CPU);

export function resetCard(): void {
  opened = null;
  off = null;
}
