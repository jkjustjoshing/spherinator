/**
 * Inject Google Photo Sphere (GPano) XMP metadata into a JPEG so Google
 * Photos, Facebook and most 360° viewers recognize it as a photo sphere.
 */
const XMP_NS = 'http://ns.adobe.com/xap/1.0/\0';

export function gpanoXmp(width: number, height: number): string {
  const attrs = {
    ProjectionType: 'equirectangular',
    UsePanoramaViewer: 'True',
    FullPanoWidthPixels: width,
    FullPanoHeightPixels: height,
    CroppedAreaImageWidthPixels: width,
    CroppedAreaImageHeightPixels: height,
    CroppedAreaLeftPixels: 0,
    CroppedAreaTopPixels: 0,
    PoseHeadingDegrees: 0,
    InitialViewHeadingDegrees: 0,
    InitialViewPitchDegrees: 0,
  };
  const a = Object.entries(attrs)
    .map(([k, v]) => ` GPano:${k}="${v}"`)
    .join('');
  return (
    '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    `<rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/"${a}/>` +
    '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>'
  );
}

/** Returns a new JPEG with an XMP APP1 segment after SOI (and APP0/JFIF if present). */
export function injectGPano(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const payload = new TextEncoder().encode(XMP_NS + gpanoXmp(width, height));
  const segLen = payload.length + 2;
  if (segLen > 0xffff) throw new Error('XMP too large');
  let at = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4]! << 8) | jpeg[5]!);
  const out = new Uint8Array(jpeg.length + 4 + payload.length);
  out.set(jpeg.subarray(0, at), 0);
  out.set([0xff, 0xe1, segLen >> 8, segLen & 0xff], at);
  out.set(payload, at + 4);
  out.set(jpeg.subarray(at), at + 4 + payload.length);
  return out;
}
