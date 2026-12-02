export const SAMPLE = {
  id: "10a6707ae9424f48d36712cbafb506ee435af229f1b42b9542af26cc9ac8faa4",
  name: "Included sample · flagged research replay",
  size: 140585449,
  map: "inferno",
  folder: "Included sample",
  sample: true,
};
export async function sampleFile(signal) {
  const parts = [];
  for (let i = 1; i <= 3; i++) {
    const response = await fetch(`/samples/flagged-${i}.bin`, { signal });
    if (!response.ok)
      throw Error("The included sample could not load. Please try again.");
    parts.push(await response.blob());
  }
  const stream = new Blob(parts).stream().pipeThrough(new DecompressionStream("gzip"));
  const bytes = await new Response(stream).arrayBuffer();
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  if (hash !== SAMPLE.id)
    throw Error("The sample integrity check failed. Please reload and try again.");
  return new File([bytes], "AimGuard-flagged-sample.dem");
}
