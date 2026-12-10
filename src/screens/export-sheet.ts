/** "Export fixture" sheet: zip of frames + poses + meta, for the stitching harness. */
import type { CaptureSession } from '../capture/session';
import { type ExportContext, buildFixtureZip, fixtureName } from '../fixture/export';
import { downloadFile } from './sheets';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let exportFile: File | null = null;
let token = 0;

export async function openExport(sess: CaptureSession, ctx: ExportContext): Promise<void> {
  const my = ++token;
  const status = $('export-status');
  const share = $<HTMLButtonElement>('share-btn');
  const download = $<HTMLButtonElement>('download-btn');
  $('done-banner').classList.remove('show');
  $('export-sheet').classList.add('show');
  share.hidden = true;
  download.hidden = true;
  exportFile = null;
  status.textContent = `Packaging ${sess.frames.size} frames…`;
  try {
    const zip = await buildFixtureZip(sess, ctx);
    if (my !== token) return;
    exportFile = new File([zip as Uint8Array<ArrayBuffer>], `${fixtureName(sess.createdAt)}.zip`, {
      type: 'application/zip',
    });
    const mb = (exportFile.size / 1e6).toFixed(1);
    status.textContent = `${exportFile.name} (${mb} MB)`;
    // navigator.share needs a fresh user gesture, so it gets its own button.
    share.hidden = !(navigator.canShare?.({ files: [exportFile] }) ?? false);
    download.hidden = false;
  } catch (err) {
    if (my === token) status.textContent = `Export failed: ${String(err)}`;
  }
}

export function closeExport(): void {
  token++;
  exportFile = null;
  $('export-sheet').classList.remove('show');
}

export function initExportSheet(): void {
  $('share-btn').addEventListener('click', () => {
    if (!exportFile) return;
    navigator.share({ files: [exportFile], title: exportFile.name }).catch((err: unknown) => {
      if ((err as Error).name !== 'AbortError') $('export-status').textContent = `Share failed: ${String(err)}`;
    });
  });
  $('download-btn').addEventListener('click', () => exportFile && downloadFile(exportFile));
  $('export-close-btn').addEventListener('click', closeExport);
}
