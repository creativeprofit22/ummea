// Test runs only: parallel test files share the cores, so each FFmpeg gets a few threads.
process.env.UMMEA_FFMPEG_THREADS ??= "2";
// So results don't depend on this PC's graphics card; tests of the card name the software one.
process.env.UMMEA_GPU ??= "off";
