import { expect, test } from "bun:test";
import { Fft, RealFft } from "./fft";

test("the FFT matches a naive DFT on random input", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  for (const n of [8, 1024]) {
    const re = Float64Array.from({ length: n }, random);
    const im = Float64Array.from({ length: n }, random);
    const wantRe = new Float64Array(n);
    const wantIm = new Float64Array(n);
    for (let k = 0; k < n; k++)
      for (let t = 0; t < n; t++) {
        const angle = (-2 * Math.PI * k * t) / n;
        wantRe[k]! += re[t]! * Math.cos(angle) - im[t]! * Math.sin(angle);
        wantIm[k]! += re[t]! * Math.sin(angle) + im[t]! * Math.cos(angle);
      }
    new Fft(n).forward(re, im);
    for (let k = 0; k < n; k++) {
      expect(Math.abs(re[k]! - wantRe[k]!)).toBeLessThan(1e-9);
      expect(Math.abs(im[k]! - wantIm[k]!)).toBeLessThan(1e-9);
    }
  }
  expect(() => new Fft(12)).toThrow();
});

test("the real FFT matches the complex FFT on real input", () => {
  let seed = 11;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  for (const n of [8, 2048]) {
    const input = Float64Array.from({ length: n }, random);
    const re = Float64Array.from(input);
    const im = new Float64Array(n);
    new Fft(n).forward(re, im);
    const outRe = new Float64Array(n / 2 + 1);
    const outIm = new Float64Array(n / 2 + 1);
    new RealFft(n).forward(input, outRe, outIm);
    for (let k = 0; k <= n / 2; k++) {
      expect(Math.abs(outRe[k]! - re[k]!)).toBeLessThan(1e-9);
      expect(Math.abs(outIm[k]! - im[k]!)).toBeLessThan(1e-9);
    }
  }
});
