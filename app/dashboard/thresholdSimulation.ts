export function simulateLightsOn(previousOn: boolean, ambient: number, threshold: number): boolean {
  if (ambient < threshold) return true;
  if (ambient > threshold + 100) return false;
  return previousOn;
}
