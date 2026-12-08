/** Heuristics aligned with coworker/imagegen/detect.py — text-to-image ids. */
const IMAGE_GEN_MARKERS = [
  "qwen-image",
  "dall-e",
  "dalle",
  "gpt-image",
  "flux",
  "wanx",
  "wan2.",
  "stable-diffusion",
  "sdxl",
  "imagen-",
  "imagen3",
  "imagen4",
  "midjourney",
  "ideogram",
  "recraft",
  "black-forest",
  "kolors",
];

export function isImageGenModel(id: string): boolean {
  const bare = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  const name = bare.toLowerCase();
  return IMAGE_GEN_MARKERS.some((m) => name.includes(m));
}
