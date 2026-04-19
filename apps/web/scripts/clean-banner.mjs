/**
 * Remove Gemini's bottom-right sparkle watermark from a generated banner
 * and save at 1500×500 (X/Twitter header size).
 *
 * Strategy: copy a clean patch from a mid-left low-detail region (same Y
 * band, pure dark grid background) and composite it over the watermark.
 * Then resize to 1500×500 with cover fit.
 */

import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const SRC = process.argv[2];
const OUT = process.argv[3] ?? resolve(process.cwd(), "public/brand/x-banner.png");
if (!SRC) {
	console.error("Usage: node clean-banner.mjs <source.png> [out.png]");
	process.exit(1);
}

const meta = await sharp(SRC).metadata();
const { width: W, height: H } = meta;
console.log(`[clean] source ${W}×${H}`);

// Watermark box — bottom-right. Gemini sparkle is ~4% of width, sits
// ~2% from each edge. Take a generous cover to be safe.
const coverW = Math.round(W * 0.08);
const coverH = Math.round(H * 0.14);
const coverX = W - coverW - Math.round(W * 0.005);
const coverY = H - coverH - Math.round(H * 0.01);

// Patch source — mid-left, same vertical band. Left 40% of the canvas is
// pure dark background with faint grid in the reference image, so this
// patch will tile seamlessly over the watermark area.
const patchX = Math.round(W * 0.15);
const patchY = coverY;
const patchW = coverW;
const patchH = coverH;

console.log(
	`[clean] covering ${coverW}×${coverH} at (${coverX}, ${coverY}) with patch from (${patchX}, ${patchY})`,
);

const patch = await sharp(SRC)
	.extract({ left: patchX, top: patchY, width: patchW, height: patchH })
	.toBuffer();

// Feather-blur the patch edges slightly so it blends
const patchFeathered = await sharp(patch).blur(0.4).toBuffer();

const cleaned = await sharp(SRC)
	.composite([{ input: patchFeathered, left: coverX, top: coverY }])
	.toBuffer();

// Resize to X banner 1500×500 with cover fit (center-crop if needed)
await sharp(cleaned)
	.resize(1500, 500, { fit: "cover", position: "center" })
	.png({ compressionLevel: 9, adaptiveFiltering: true })
	.toFile(OUT);

const stat = await fs.stat(OUT);
console.log(`[clean] ✓ ${OUT} — ${(stat.size / 1024).toFixed(1)} KB, 1500×500`);
