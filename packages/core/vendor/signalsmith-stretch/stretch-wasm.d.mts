export interface StretchModule {
  HEAP8: Int8Array;
  _setBuffers(channels: number, length: number): number;
  _blockSamples(): number;
  _intervalSamples(): number;
  _inputLatency(): number;
  _outputLatency(): number;
  _reset(): void;
  _presetDefault(channels: number, sampleRate: number): void;
  _presetCheaper(channels: number, sampleRate: number): void;
  _configure(channels: number, blockSamples: number, intervalSamples: number, split: boolean): void;
  _setTransposeFactor(multiplier: number, tonalityLimit: number): void;
  _setTransposeSemitones(semitones: number, tonalityLimit: number): void;
  _setFormantFactor(multiplier: number, compensate: boolean): void;
  _setFormantSemitones(semitones: number, compensate: boolean): void;
  _setFormantBase(freq: number): void;
  _seek(inputSamples: number, playbackRate: number): void;
  _process(inputSamples: number, outputSamples: number): void;
  _flush(outputSamples: number): void;
}
declare function SignalsmithStretch(options?: object): Promise<StretchModule>;
export default SignalsmithStretch;
