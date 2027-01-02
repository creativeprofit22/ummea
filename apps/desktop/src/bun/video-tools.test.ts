import { describe, expect, spyOn, test } from "bun:test";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  VIDEO_AGENT_PROMPT,
  createPolicy,
  runAgent,
  type AskRequest,
  type AgentTool,
} from "@ummea/agent";
import {
  assertValidTools,
  createFakeClaudeCode,
  type FakeTurn,
  createToolServer,
  type JsonRpcTransport,
} from "@ummea/agent/testing";
import { DEFAULT_BUILD, DEFAULT_STYLE_PRESET, lookPreset, type Command } from "@ummea/core";
import type { Runner } from "./analyse";
import * as ffmpeg from "./ffmpeg";
import { KIE_MAX_WAIT_MS } from "./kie";
import { SOUND_WAIT_MS } from "./sound-maker";
import { resolveTools } from "./toolchain";
import { TRANSCRIPT_DEADLINE_MS } from "./transcribe";
import { notesFor } from "./video-tools";
import {
  toolsDir,
  id,
  t,
  PROJECT,
  SEQ,
  CLIP,
  transform,
  dir,
  clip,
  placeClip,
  setup,
  useClip,
} from "./video-tools-fixtures";

useClip();

async function listTools(tools: readonly AgentTool[]) {
  const server = createToolServer({ name: "ummea", version: "0.0.0", tools });
  let reply: unknown;
  const transport: JsonRpcTransport = {
    async send(message) {
      reply = message;
    },
  };
  await server.connect(transport);
  transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  await Bun.sleep(0);
  return (reply as { result: { tools: { name: string }[] } }).result.tools;
}

describe("video tools", () => {
  test("a fake model edits, renders a draft and reads back a measurement with zero asks", async () => {
    const { journal, tools } = setup();
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const call = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const fake = createFakeClaudeCode([
      call("read_project"),
      call("edit_timeline", { commands: placeClip() }),
      call("render_draft"),
      call("measure", { source: { kind: "draft" } }),
      {
        text: "Placed the clip and checked the draft.",
        ...call("view_frames", { source: { kind: "draft", frames: [15] } }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Put the clip on the timeline and check it.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });

    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.denied).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    expect(journal.history(PROJECT)).toHaveLength(1);
    expect(run.toolResults[2]!.text).toMatch(/^Draft r1: .*r1-.*\.mp4, 160x90, 30 frames/);
    const measured = JSON.parse(run.toolResults[3]!.text) as {
      loudness: { integratedLufs: number };
    };
    expect(measured.loudness.integratedLufs).toBeNumber();
    expect(
      Math.abs(measured.loudness.integratedLufs - DEFAULT_STYLE_PRESET.mix.integratedLufs),
    ).toBeLessThan(2);
    expect(run.toolResults[4]!.images).toHaveLength(1);
    expect(run.toolResults[4]!.images[0]!.mimeType).toBe("image/jpeg");
    journal.close();
  }, 30_000);

  test("the agent imports a file, undoes it, and can't import from outside the allowed folders", async () => {
    const { journal, tools } = setup();
    const second = join(dir, "second.mp4");
    copyFileSync(clip, second);
    const outside = resolve(dir, "..", "outside.mp4");
    const policy = createPolicy({ tools, projectId: PROJECT, roots: [dir] });
    const call = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const fake = createFakeClaudeCode([
      call("import_media", { paths: [second, clip] }),
      call("import_media", { paths: [outside] }),
      call("edit_timeline", {
        commands: [
          { type: "addAsset", asset: { id: id(5), name: "x", path: outside, media: "video" } },
        ],
      }),
      { text: "Imported and undone.", ...call("undo") },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Import second.mp4.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    const [imported, refused, refusedEdit, undone] = run.toolResults;
    expect(imported!.text).toStartWith("Added 1, reused 1, failed 0. Revision 1.");
    expect(imported!.text).toMatch(/second\.mp4 video 1(\.\d+)? s 160x90/);
    expect(imported!.text).toContain(`${CLIP} clip video (reused)`);
    expect(refused!.text).toContain(`Path not allowed: ${outside}`);
    expect(refusedEdit!.text).toContain("Path not allowed");
    expect(journal.history(PROJECT).map((e) => [e.label, e.actor, e.runId])).toEqual([
      ["import 1 file", "agent", "run-1"],
    ]);
    expect(undone!.text).toStartWith("Undid 1 step.");
    expect(journal.load(PROJECT).project.assets.map((a) => a.id)).toEqual([CLIP]);
    journal.close();
  }, 30_000);

  test("a cancelled call stops analysis instead of running on in the background", async () => {
    const { call, journal } = setup();
    const aborted = AbortSignal.abort();
    for (const [name, input] of [
      ["measure", { source: { kind: "asset", assetId: CLIP } }],
      ["read_transcript", { assetId: CLIP }],
      ["analyse_music", { assetId: CLIP }],
      ["view_frames", { source: { kind: "sheet", assetId: CLIP } }],
    ] as const) {
      const result = await call(name, input, aborted);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("cancelled");
    }
    journal.close();
  });

  test("every tool is named in the prompt, every tool name there exists, and tiers are declared", () => {
    const { tools } = setup();
    assertValidTools(tools);
    const names = tools.map((tool) => tool.name).sort();
    const snakeCase = [...new Set(VIDEO_AGENT_PROMPT.match(/\b[a-z]+(?:_[a-z]+)+\b/g))];
    expect(snakeCase.filter((word) => !names.includes(word))).toEqual([]);
    expect(names.filter((name) => !new RegExp(`\\b${name}\\b`).test(VIDEO_AGENT_PROMPT))).toEqual(
      [],
    );
    expect(Object.fromEntries(tools.map((tool) => [tool.name, tool.tier]))).toEqual({
      read_project: "auto",
      read_craft_doc: "auto",
      read_transcript: "budget",
      analyse_music: "auto",
      measure: "auto",
      view_frames: "auto",
      draft_look: "auto",
      compare_reference: "auto",
      place_icon: "auto",
      trace_shape: "auto",
      import_media: "auto",
      search_stock: "auto",
      fetch_stock: "auto",
      generate_image: "budget",
      edit_timeline: "auto",
      punch_in: "auto",
      motion_preset: "auto",
      make_captions: "auto",
      find_sounds: "auto",
      fetch_sounds: "auto",
      keep_sounds: "auto",
      remove_sounds: "auto",
      make_sound: "budget",
      place_sounds: "auto",
      score_tones: "auto",
      undo: "auto",
      render_draft: "auto",
      export_video: "auto",
    });
    for (const tool of tools) expect(tool.parameters.def.type).toBe("object");
  });

  test("long tools declare a time limit past the server default and their own deadline", () => {
    const { tools } = setup();
    const limits = new Map(tools.map((tool) => [tool.name, tool.timeoutMs]));
    expect(
      [...limits]
        .filter(([, ms]) => ms !== undefined)
        .map(([name]) => name)
        .sort(),
    ).toEqual([
      "analyse_music",
      "compare_reference",
      "draft_look",
      "edit_timeline",
      "export_video",
      "fetch_sounds",
      "fetch_stock",
      "find_sounds",
      "generate_image",
      "import_media",
      "keep_sounds",
      "make_sound",
      "measure",
      "place_sounds",
      "read_transcript",
      "render_draft",
      "score_tones",
      "trace_shape",
      "view_frames",
    ]);
    for (const ms of limits.values()) if (ms !== undefined) expect(ms).toBeGreaterThan(120_000);
    expect(limits.get("generate_image")).toBeGreaterThan(KIE_MAX_WAIT_MS);
    expect(limits.get("make_sound")).toBeGreaterThan(SOUND_WAIT_MS);
    expect(limits.get("read_transcript")).toBeGreaterThan(TRANSCRIPT_DEADLINE_MS);
  });

  test("taste extremes are applied, and measurements come back as notes, not errors", async () => {
    const quiet = {
      ...DEFAULT_STYLE_PRESET,
      mix: { ...DEFAULT_STYLE_PRESET.mix, integratedLufs: -40 },
    };
    const { call } = setup({ style: quiet });
    // A 1-frame shot and a -96 dB item are odd choices, not broken ones.
    const edit = await call("edit_timeline", { commands: placeClip(1) });
    expect(edit.isError).toBeUndefined();
    const measured = await call("measure", { source: { kind: "asset", assetId: CLIP } });
    expect(measured.isError).toBeUndefined();
    const notes = (JSON.parse(measured.content) as { notes: string[] }).notes;
    expect(notes.some((note) => note.includes("preset target is -40 LUFS"))).toBe(true);
    const doc = await call("read_craft_doc", { name: "sound-and-music" });
    expect(doc.content).toContain('Style preset mix: {"integratedLufs":-40');
    const captions = await call("read_craft_doc", { name: "captions" });
    expect(captions.content).toContain("Style preset caption: {");
    expect(captions.content).toContain('Style preset captionLook: {"role":');
    const art = await call("read_craft_doc", { name: "art-direction" });
    expect(art.content).toContain("# Art direction");
    expect(art.content).toContain("Style preset colour: {");
    const reading = (await call("read_craft_doc", { name: "reading-a-video" })).content;
    for (const block of ["Film", "Scene", "Element", "Group", "Sound", "Left over"])
      expect(reading).toContain(`- **${block}`);
    for (const rule of [
      "Only have a file path? `import_media` it first",
      "(`measured`, `seen` or `not read`), time, place in the frame and how sure you are",
      "If a block does not apply, skip it and say so",
      "Make no claim that sound matches picture",
      "and never drop it",
      "no score, no required redo",
    ])
      expect(reading).toContain(rule);
    const relay = await call("read_craft_doc", { name: "style-relay" });
    expect(relay.content).toContain("# Style: relay");
    expect(relay.content).toContain("Style preset shape: {");
    // This project has no look, so the doc itself must carry the shadow values.
    expect(relay.content).toContain(JSON.stringify(lookPreset("relay").shape.shadow));
  }, 30_000);

  test("broken input is an error that says what to do next", async () => {
    const { call } = setup();
    const empty = await call("render_draft", {});
    expect(empty).toEqual({
      content: `Sequence ${SEQ} is empty. Add items with edit_timeline.`,
      isError: true,
    });
    const ranged = await call("render_draft", { range: { inFrame: 0, outFrame: 5 } });
    expect(ranged).toEqual(empty);
    const missing = await call("view_frames", { source: { kind: "sheet", assetId: id(77) } });
    expect(missing.content).toBe(`No asset ${id(77)}. Check the ids in read_project.`);
    const bad = await call("edit_timeline", {
      commands: [{ type: "removeItem", sequenceId: SEQ, itemId: id(77) }],
    });
    expect(bad.isError).toBe(true);
  });

  test("edit_timeline sets a clip's blend mode and rejects an unknown one", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", { commands: placeClip() });
    const blend = (value: string) =>
      call("edit_timeline", {
        commands: [{ type: "setProperty", target: "item", id: id(30), key: "blend", value }],
      });
    expect((await blend("screen")).isError).toBeFalsy();
    const item = journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
    expect(item).toMatchObject({ blend: "screen" });
    expect((await blend("overlay")).isError).toBe(true);
  });

  test("a plan set with edit_timeline is read back by read_project", async () => {
    const { call } = setup();
    const value = {
      leads: "picture",
      tempoBpm: 120,
      parts: [{ startFrame: 0, endFrame: 30, energy: 1, mood: 0.5, tension: 0, note: "payoff" }],
    };
    const set = { type: "setProperty", target: "sequence", id: SEQ, key: "plan", value };
    expect((await call("edit_timeline", { commands: [set] })).isError).toBeFalsy();
    const { sequences } = JSON.parse((await call("read_project", {})).content as string);
    expect(sequences[0].plan).toEqual(value);
  });

  test("read_project says what each file sounds like, also when it was not measured", async () => {
    const { call, journal } = setup();
    const add = (n: number, media: "video" | "image", sound: object = {}): Command => ({
      type: "addAsset",
      asset: { id: id(n), name: `file ${n}`, path: join(dir, `file-${n}`), media, ...sound },
    });
    journal.apply(PROJECT, {
      baseRevision: 0,
      commands: [
        add(71, "video", { soundLufs: -9 }),
        add(72, "video", { soundLufs: null }),
        add(73, "image"),
      ],
      actor: "user",
      label: "Add files",
    });
    const { assets } = JSON.parse((await call("read_project", {})).content) as {
      assets: { id: string; sound?: string }[];
    };
    expect(assets.map((a) => [a.id, a.sound])).toEqual([
      [CLIP, "sound not measured"],
      [id(71), "own sound -9 LUFS"],
      [id(72), "silent"],
      [id(73), undefined],
    ]);
    for (const asset of assets) expect(asset).not.toHaveProperty("soundLufs");
    expect(assets[3]).not.toHaveProperty("sound");
    journal.close();
  });

  test("a failed FFmpeg pass tells the agent why, in one line", async () => {
    const run: Runner = async () => {
      throw new Error("ffmpeg exited 1: Invalid data found\nfull stderr here");
    };
    const { call } = setup({ run, getKey: async () => "test-key" });
    const transcript = await call("read_transcript", { assetId: CLIP });
    expect(transcript).toEqual({
      content:
        "Transcript failed (analysis_failed: ffmpeg exited 1: Invalid data found). Tell the user; other tools still work.",
      isError: true,
    });
    const measured = await call("measure", { source: { kind: "asset", assetId: CLIP } });
    const out = JSON.parse(measured.content) as Record<string, unknown>;
    const reason = "analysis_failed: ffmpeg exited 1: Invalid data found";
    expect([out.loudness, out.silences, out.cuts]).toEqual([reason, reason, reason]);
    const sheet = await call("view_frames", { source: { kind: "sheet", assetId: CLIP } });
    expect(sheet.content).toBe(`No contact sheet (${reason}). Try seconds instead.`);
  });

  test("measure compares a draft with its plan, and changes nothing without one", async () => {
    const { journal, call } = setup();
    const part = (startFrame: number, endFrame: number, energy: number) => ({
      startFrame,
      endFrame,
      energy,
      mood: 0,
      tension: 0,
    });
    const measure = async (source: object) => {
      const result = await call("measure", { source });
      expect(result.isError).toBeUndefined();
      return JSON.parse(result.content) as { plan?: { about: string; parts: string[] } };
    };
    const setPlan = (parts: object[]) =>
      call("edit_timeline", {
        commands: [
          {
            type: "setProperty",
            target: "sequence",
            id: SEQ,
            key: "plan",
            value: { leads: "picture", parts },
          },
        ],
      });
    await call("edit_timeline", { commands: placeClip() });
    const before = await measure({ kind: "draft" });
    expect(Object.keys(before)).toEqual(["durationS", "loudness", "silences", "cuts", "notes"]);
    expect((await setPlan([])).isError).toBeUndefined();
    expect(await measure({ kind: "draft" })).toEqual(before);

    await setPlan([part(0, 15, 0.2), part(15, 30, 0.8), part(30, 60, 0.3)]);
    const { plan, ...rest } = await measure({ kind: "draft" });
    expect(rest).toEqual(before);
    expect(plan!.about).toContain("not feeling");
    expect(plan!.parts).toHaveLength(3);
    expect(plan!.parts[0]).toMatch(/^f0-15: plan 0\.20; 0\.00 cuts\/s, .*movement \d+\.\d$/);
    expect(plan!.parts[1]).toMatch(/^f15-30: plan 0\.80, rises; .*activity /);
    expect(plan!.parts[2]).toBe("f30-60: plan 0.30; after the draft's end, not measured");
    expect(await measure({ kind: "asset", assetId: CLIP })).not.toHaveProperty("plan");
    journal.close();
  }, 30_000);

  test("undo reverts this run's steps and stops at the user's edit", async () => {
    const { journal, call } = setup();
    const edit = (actor: "user" | "agent", label: string, name: string, runId?: string) =>
      journal.apply(PROJECT, {
        baseRevision: journal.load(PROJECT).revision,
        commands: [
          { type: "setProperty", target: "project", id: PROJECT, key: "name", value: name },
        ],
        actor,
        label,
        ...(runId ? { runId } : {}),
      });
    edit("agent", "rename 1", "A", "run-1");
    edit("user", "user rename", "B");
    edit("agent", "rename 2", "C", "run-1");
    const undone = await call("undo", { steps: 5 });
    expect(undone.content).toBe('Undid 1 step. Revision 4. Stopped at "user rename" by the user.');
    expect(journal.load(PROJECT).project.name).toBe("B");
  });

  test("a fake model punches in on a jump cut with zero asks, and undo restores it", async () => {
    const { journal, tools } = setup();
    const asked: AskRequest[] = [];
    const policy = createPolicy({
      tools,
      projectId: PROJECT,
      roots: [dir],
      budget: { get: journal.budget, charge: journal.charge },
      ask: async (request) => {
        asked.push(request);
        return false;
      },
    });
    const call = (name: string, input: Record<string, unknown> = {}): FakeTurn => ({
      tool: { name: `mcp__ummea__${name}`, input },
    });
    const fake = createFakeClaudeCode([
      call("edit_timeline", { commands: placeClip() }),
      {
        text: "Punched in.",
        ...call("punch_in", { sequenceId: SEQ, trackId: id(20), cutFrames: [10, 20] }),
      },
    ]);
    const result = await runAgent({
      query: fake.query,
      executable: "C:/fake/claude.exe",
      env: {},
      cwd: dir,
      system: VIDEO_AGENT_PROMPT,
      prompt: "Punch in on the jump cuts.",
      tools,
      policy,
      model: "claude-sonnet-4-5",
    });
    const run = fake.runs[0]!;
    expect(result.ok).toBe(true);
    expect(asked).toEqual([]);
    expect(run.toolResults.filter((r) => r.isError)).toEqual([]);
    const item = () => {
      const placed = journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
      if (placed.kind !== "video") throw new Error("expected the video item");
      return placed;
    };
    const scaleX = item().keyframes!.filter((k) => k.property === "scaleXPermille");
    expect(scaleX.map((k) => [k.frame, k.value])).toEqual([
      [0, 1_000],
      [10, 1_100],
      [20, 1_000],
    ]);
    const undone = await tools
      .find((tool) => tool.name === "undo")!
      .execute({ steps: 1 }, { signal: new AbortController().signal });
    expect(String(undone)).toStartWith("Undid 1 step.");
    expect(item().keyframes ?? []).toEqual([]);
    journal.close();
  });

  test("motion_preset keys an entrance as one undo step, and errors name the fix", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", { commands: placeClip(30) });
    const done = await call("motion_preset", { sequenceId: SEQ, itemId: id(30), entrance: "slam" });
    expect(done.content).toStartWith("Done.");
    const item = () => journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
    const keys = (item() as { keyframes?: { property: string }[] }).keyframes ?? [];
    // slam never leaves full opacity, so it keys none.
    expect(keys.some((k) => k.property === "scaleXPermille")).toBe(true);
    expect(keys.some((k) => k.property === "opacityPermille")).toBe(false);
    const short = await call("motion_preset", {
      sequenceId: SEQ,
      itemId: id(30),
      entrance: "cursorDrag",
      exit: "cursorDrag",
    });
    expect(short).toMatchObject({ isError: true });
    expect(short.content).toContain('set entrance or exit to "none"');
    const missing = await call("motion_preset", { sequenceId: SEQ, itemId: id(77) });
    expect(missing.content).toContain("Check the ids in read_project");
    expect((await call("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect((item() as { keyframes?: unknown[] }).keyframes ?? []).toEqual([]);
    const noDraw = await call("motion_preset", { sequenceId: SEQ, itemId: id(30), stagger: 500 });
    expect(noDraw.content).toContain("set entrance or exit to drawOn");
    const line = {
      type: "line",
      points: [
        [100, 500],
        [900, 500],
      ],
    };
    await call("edit_timeline", {
      commands: [
        {
          type: "addTrack",
          sequenceId: SEQ,
          index: 0,
          track: { id: id(23), kind: "graphics", items: [] },
        },
        {
          type: "addItem",
          sequenceId: SEQ,
          trackId: id(23),
          index: 0,
          item: {
            id: id(33),
            kind: "graphics",
            range: { in: t(0), out: t(30) },
            transform,
            layers: [{ kind: "shape", geometry: line, stroke: "#ffffff", strokeWidthPermille: 10 }],
          },
        },
      ],
    });
    const graphic = () =>
      journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0] as Record<string, unknown>;
    const staggered = await call("motion_preset", {
      sequenceId: SEQ,
      itemId: id(33),
      entrance: "drawOn",
      exit: "none",
      stagger: 600,
    });
    expect(staggered.content).toStartWith("Done.");
    expect(graphic().drawStaggerPermille).toBe(600);
    expect((await call("undo", { steps: 1 })).content).toStartWith("Undid 1 step.");
    expect(graphic().drawStaggerPermille).toBeUndefined();
    expect(graphic().keyframes ?? []).toEqual([]);
    journal.close();
  });

  // Regression: the tool once forwarded a hand-picked slice of the preset and dropped the caption look.
  test("motion_preset moves a caption in the box of the run's style preset", async () => {
    const captionMoves = async (style: typeof DEFAULT_STYLE_PRESET) => {
      const { call, journal } = setup({ style });
      await call("edit_timeline", {
        commands: [
          {
            type: "addTrack",
            sequenceId: SEQ,
            index: 0,
            track: { id: id(22), kind: "caption", items: [] },
          },
          {
            type: "addItem",
            sequenceId: SEQ,
            trackId: id(22),
            index: 0,
            item: { id: id(32), kind: "caption", range: { in: t(0), out: t(60) }, text: "Hello" },
          },
        ],
      });
      const done = await call("motion_preset", {
        sequenceId: SEQ,
        itemId: id(32),
        entrance: "cursorDrag",
        exit: "none",
      });
      expect(done.content).toStartWith("Done.");
      const item = journal.load(PROJECT).project.sequences[0]!.tracks[0]!.items[0]!;
      journal.close();
      return ((item as { keyframes?: { property: string }[] }).keyframes ?? []).filter(
        (k) => k.property === "positionYPermille",
      );
    };
    const top = {
      ...DEFAULT_STYLE_PRESET,
      captionLook: { ...DEFAULT_STYLE_PRESET.captionLook, position: "top" as const },
    };
    const bottom = await captionMoves(DEFAULT_STYLE_PRESET);
    expect(bottom.length).toBeGreaterThan(0);
    expect(await captionMoves(top)).not.toEqual(bottom);
  });

  test("a punch-in with nothing to zoom says why instead of a bare empty edit", async () => {
    const { call, journal } = setup();
    await call("edit_timeline", { commands: placeClip(30) });
    const none = await call("punch_in", { sequenceId: SEQ, trackId: id(20), cutFrames: [10, 11] });
    expect(none).toMatchObject({ isError: true });
    expect(none.content).toStartWith("Nothing to zoom:");
    journal.close();
  });

  test("export_video writes the MP4 and its captions beside it, never overwriting", async () => {
    const folder = join(dir, "export-project");
    const { call, journal } = setup({ projectFolder: folder });
    const choose = spyOn(ffmpeg, "chooseEncoder").mockResolvedValue({
      encoder: "libx264",
      build: DEFAULT_BUILD,
      tools: await resolveTools(DEFAULT_BUILD, toolsDir),
      results: [],
    });
    try {
      expect((await call("edit_timeline", { commands: placeClip() })).isError).toBeUndefined();
      const bare = await call("export_video", { name: "plain" });
      expect(bare.content).toStartWith(
        `Exported ${join(folder, "exports", "plain.mp4")}, 160x90, 1 s, libx264`,
      );
      expect(bare.content).not.toContain("Captions");
      expect(existsSync(join(folder, "exports", "plain.srt"))).toBe(false);
      const captions: Command[] = [
        {
          type: "addTrack",
          sequenceId: SEQ,
          index: 2,
          track: { id: id(22), kind: "caption", items: [] },
        },
        {
          type: "addItem",
          sequenceId: SEQ,
          trackId: id(22),
          index: 0,
          item: {
            id: id(32),
            kind: "caption",
            range: { in: t(3), out: t(27) },
            text: "Hello there.",
          },
        },
      ];
      expect((await call("edit_timeline", { commands: captions })).isError).toBeUndefined();
      // An earlier export already holds the default name, so this one takes -2 and leaves it be.
      const earlier = join(folder, "exports", "Demo-160x90.mp4");
      writeFileSync(earlier, "earlier");
      const result = await call("export_video", {});
      const mp4 = join(folder, "exports", "Demo-160x90-2.mp4");
      const srt = join(folder, "exports", "Demo-160x90-2.srt");
      expect(result.content).toStartWith(`Exported ${mp4}`);
      expect(result.content).toContain(`Captions: ${srt}.`);
      expect(readFileSync(srt, "utf8")).toBe("1\n00:00:00,100 --> 00:00:00,900\nHello there.\n");
      expect(readFileSync(earlier, "utf8")).toBe("earlier");
    } finally {
      choose.mockRestore();
      journal.close();
    }
  }, 30_000);

  test("no video generation tool", () => {
    const { tools } = setup();
    const generators = tools.filter((t) =>
      /generat|video_gen|text_to_video|image_to_video/.test(t.name),
    );
    expect(generators.map((t) => t.name)).toEqual(["generate_image"]);
    const gen = generators[0]!;
    expect(Object.keys((gen.parameters as unknown as { shape: object }).shape).sort()).toEqual([
      "prompt",
      "quality",
      "referenceAssetId",
      "size",
    ]);
    expect(gen.description).not.toMatch(/video/i);
  });

  test("prompt and tool schemas stay under their ceilings", async () => {
    const { tools } = setup();
    const listed = await listTools(tools);
    expect(listed.map((tool) => tool.name)).toHaveLength(28);
    // Raised from 18,000 for TRANS-1, to 21,000 for CORE-4's split and ripple and to 21,500 for
    // CAPTION-1's caption word timings, to 23,000 for CAPTION-2's per-item caption look, to 23,500
    // for AUDIO-2's pitch and time settings, to 24,000 for AUDIO-4's analyse_music, to 26,000 for
    // AUDIO-5's place_sounds and score_tones (25,654 measured, next 500 up), to 27,000 for PROJECT-1's
    // import_media and asset commands (26,785 measured; owner's calls), to 28,000 for DELIVER-1's
    // export_video (27,502 measured, next 500 up), to 28,500 for LOOK-8's draft_look (28,174 measured),
    // to 31,000 for SHAPE-1's shape layers (30,587 measured), to 31,500 for GFX-2's text weight, width,
    // italic and outline (31,459 measured), to 32,500 for GFX-3's layer rotation and shadow (32,206
    // measured), to 33,000 for GFX-4's shape masks and wipes (32,672 measured), to 33,500 for FX-1's
    // lottie layers (33,060 measured), to 34,500 for LOOK-16's compare_reference (34,010 measured),
    // to 35,500 for LOOK-19's trace_shape (35,060 measured), to 36,500 for GFX-7's shape morphTo
    // (36,051 measured), to 37,500 for GFX-8's 3D turns and z points (37,267 measured), to 40,500
    // for FX-2's particle layers (40,161 measured), to 42,500 for FX-3's texture fills (42,139
    // measured), to 43,000 for STOCK-1's asset source (42,539 measured), to 43,500 for STOCK-2's
    // search_stock and fetch_stock (43,184 measured), to 44,500 for GEN-2's generate_image and kie
    // asset source (44,001 measured), to 45,500 for STYLE-1's motion patterns (45,193 measured), to 46,000 for FX-6's item tint (45,615
    // measured), to 46,500 for GFX-10's gradient fills (46,296 measured), to 47,000 for
    // GFX-11's cover-fit image fill (46,534 measured), to 47,500 for GFX-13's counting numbers (47,497 measured), to 48,000
    // for GFX-14's morphMatch (47,634 measured). GFX-15's follow fits: short names for shared parts save about 3,000. So do GFX-16's list of forms, GFX-17's paths and GFX-18's repeat (47,689 measured) and AGENT-6's ellipse note (47,785 measured) and AGENT-7's draft sheet (47,913 measured) and GFX-19's still masks (47,989 measured).
    // Raised to 48,500 for DETAIL-12's range on trace_shape (48,414 measured, with its region and range units). GFX-21's round and flowing gradients fit after trimming older descriptions (48,497 measured). So do GFX-22's outline colours, drawn-part start and polygon radius (48,496 measured). GFX-23's glow fits since a part used once is written in place (46,047 measured). GFX-24's fading stroke ends fit too (46,412 measured). FX-10's particles that form a layer fit since a number's looser shared limits are left out (47,624 measured).
    // Raised to 60,000 on the owner's call, so new abilities fit without cutting older descriptions.
    expect(JSON.stringify(listed).length).toBeLessThanOrEqual(60_000);
    expect(JSON.stringify(listed.find((tool) => tool.name === "edit_timeline"))).toContain(
      "rx, ry: permille of frame height; equal = circle",
    );
    for (const { inputSchema } of listed as unknown as { inputSchema: { $defs?: object } }[])
      for (const [, name] of JSON.stringify(inputSchema).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g))
        expect(inputSchema.$defs).toHaveProperty([name!]);
    // Raised from 6,000 on the owner's call.
    expect(VIDEO_AGENT_PROMPT.length).toBeLessThanOrEqual(8_000);
  });
});

describe("notesFor", () => {
  const style = DEFAULT_STYLE_PRESET;
  const base = { digest: "d", durationS: null, size: null };

  test("flags loudness off target and peaks over the preset", () => {
    const lufs = style.mix.integratedLufs - 3;
    const peak = style.mix.truePeakDbtp + 0.5;
    const notes = notesFor(
      style,
      { ...base, loudness: { integratedLufs: lufs, lraLu: 5, truePeakDbfs: peak, shortTerm: [] } },
      [],
      null,
    );
    expect(notes).toEqual([
      `Loudness ${lufs} LUFS; the preset target is ${style.mix.integratedLufs} LUFS.`,
      `Peak ${peak} dBFS is over the preset ${style.mix.truePeakDbtp} dBTP.`,
    ]);
  });

  test("reports mean shot length and long or short shots against the pacing preset", () => {
    const { shotMinS, shotMaxS } = style.pacing;
    const cuts = [shotMinS / 2, shotMinS / 2 + shotMaxS + 1];
    const duration = cuts[1]! + shotMinS;
    const notes = notesFor(style, base, cuts, duration);
    expect(notes[0]).toStartWith("Mean shot ");
    expect(notes).toContain(`1 shots run past ${shotMaxS} s; fine if the hold is the point.`);
    expect(notes).toContain(`1 shots are under ${shotMinS} s; fine for a burst.`);
    expect(notesFor(style, base, [], 10)).toEqual([]);
  });
});
