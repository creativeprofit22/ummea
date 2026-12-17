// Test runs only: parallel test files share the cores, so each FFmpeg gets a few threads.
process.env.UMMEA_FFMPEG_THREADS ??= "2";
