import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { portraitSprite } from "../dist/artist/render.js";

function portrait({ green = false } = {}) {
  const width = 100;
  const height = 140;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const body =
        (x - 50) ** 2 + (y - 36) ** 2 < 27 ** 2 ||
        (y >= 52 && Math.abs(x - 50) < Math.min(49, 30 + (y - 52) * 0.42));
      pixels[offset] = body ? 185 : 0;
      pixels[offset + 1] = body ? 120 : 255;
      pixels[offset + 2] = body ? 105 : 0;
      pixels[offset + 3] = green || body ? 255 : 0;
    }
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

function solid(alpha = 255, width = 100, height = 140) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 80, g: 90, b: 100, alpha: alpha / 255 },
    },
  })
    .png()
    .toBuffer();
}

async function clearFraction(source) {
  const { data, info } = await sharp(source)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let clear = 0;
  for (let index = 3; index < data.length; index += 4)
    if ((data[index] ?? 255) < 10) clear++;
  return clear / (info.width * info.height);
}

test("portrait sprites accept a usable transparent silhouette and retain alpha", async () => {
  const source = await portrait();
  assert.ok((await clearFraction(source)) < 0.4);
  const sprite = await portraitSprite(source);
  assert.ok(sprite);
  const info = await sharp(sprite).metadata();
  assert.equal(info.format, "webp");
  assert.equal(info.hasAlpha, true);
});

test("portrait sprites reject opaque, empty, and token-sized alpha canvases", async () => {
  assert.equal(await portraitSprite(await solid()), undefined);
  assert.equal(await portraitSprite(await solid(0)), undefined);
  const paddedBackdrop = await sharp({
    create: {
      width: 100,
      height: 140,
      channels: 4,
      background: "transparent",
    },
  })
    .composite([{ input: await solid(255, 98, 138), left: 1, top: 1 }])
    .png()
    .toBuffer();
  assert.equal(await portraitSprite(paddedBackdrop), undefined);
  const token = await sharp({
    create: {
      width: 100,
      height: 140,
      channels: 4,
      background: "transparent",
    },
  })
    .composite([
      {
        input: await sharp({
          create: { width: 12, height: 12, channels: 4, background: "red" },
        })
          .png()
          .toBuffer(),
        left: 44,
        top: 64,
      },
    ])
    .png()
    .toBuffer();
  assert.equal(await portraitSprite(token), undefined);
});

test("portrait sprites key a green fallback into the same usable silhouette", async () => {
  assert.ok(await portraitSprite(await portrait({ green: true }), true));
  assert.equal(
    await portraitSprite(await portrait({ green: true })),
    undefined,
  );
});
