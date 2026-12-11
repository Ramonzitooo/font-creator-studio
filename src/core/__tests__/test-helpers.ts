import assert from 'node:assert/strict';

/** Verifica aproximação numérica dentro de uma tolerância absoluta explícita. */
export function assertClose(
  actual: number,
  expected: number,
  tolerance = 1e-4,
  message?: string
): void {
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tolerance,
    message ?? `Esperado ${expected} (±${tolerance}), obtido ${actual} (diferença ${diff})`
  );
}
