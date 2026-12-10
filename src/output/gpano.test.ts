import { describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import { injectGPano } from './gpano';

describe('injectGPano', () => {
  it('adds an XMP APP1 segment and keeps the JPEG decodable', () => {
    const w = 64;
    const h = 32;
    const data = new Uint8Array(w * h * 4).fill(128);
    const src = new Uint8Array(jpeg.encode({ width: w, height: h, data: Buffer.from(data) }, 80).data);
    const out = injectGPano(src, w, h);
    const text = new TextDecoder().decode(out);
    expect(text).toContain('http://ns.adobe.com/xap/1.0/');
    expect(text).toContain('GPano:ProjectionType="equirectangular"');
    expect(text).toContain(`GPano:FullPanoWidthPixels="${w}"`);
    const decoded = jpeg.decode(out);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    // APP1 sits right after APP0 (JFIF) when present.
    const app0Len = (src[4]! << 8) | src[5]!;
    expect([out[4 + app0Len], out[5 + app0Len]]).toEqual([0xff, 0xe1]);
  });
});
