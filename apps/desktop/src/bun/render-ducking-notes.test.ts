// Ducking that cannot be measured or calibrated is a note on the render, never an error.
import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as ffmpeg from "./ffmpeg";
import { render } from "./render";
import {
  SILENCE,
  VOICE,
  id,
  project,
  toolsDir,
  useDuckingFixtures,
  workDir,
} from "./render-ducking-fixtures";

useDuckingFixtures();

test("no speech over the music is a note, not an error", async () => {
  const result = await render(project(14, SILENCE, 60), id(10), {
    quality: "draft",
    outPath: join(workDir(), "silent.mp4"),
    toolsDir,
    log: () => {},
  });
  expect(result.notes).toEqual(["Ducking not measured: no speech over music."]);
}, 60_000);

test("an unreadable ducking tap is a note, not an error", async () => {
  const real = ffmpeg.runFfmpeg;
  // Each measure pass deletes its tap file once written, so reading it fails.
  const spy = spyOn(ffmpeg, "runFfmpeg").mockImplementation(async (exe, args, options) => {
    await real(exe, args, options);
    if (options.label?.startsWith("loudness measure"))
      for (const arg of args) if (arg.endsWith(".f32")) rmSync(arg, { force: true });
  });
  try {
    const result = await render(project(14, VOICE, 60), id(10), {
      quality: "draft",
      outPath: join(workDir(), "untapped.mp4"),
      toolsDir,
      log: () => {},
    });
    expect(result.notes).toEqual(["Ducking not calibrated: the level tap could not be read."]);
  } finally {
    spy.mockRestore();
  }
}, 60_000);
