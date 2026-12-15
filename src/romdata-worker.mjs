// Fil de travail : lit une ROM et en tire ce dont le panneau en direct a besoin (noms des lieux, types, taux de capture,
// où se trouve le code du combat pour Noir/Blanc…). Code de Souldew (server/lib/romloc.mjs romData).
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';

process.env.SLS_DATA_DIR = process.env.SLS_DATA_DIR || workerData.dataDir;
const { romData } = await import('../vendor/souldew/server/lib/romloc.mjs');
try {
  const b = readFileSync(workerData.file);
  const u8 = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  const r = romData(u8, workerData.sharedDir);
  parentPort.postMessage({ ok: true, result: r });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e?.stack || e) });
}
