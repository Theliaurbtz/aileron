// Mises à jour d'Aileron : vérifier un zip de nouvelle version, chercher la dernière version en ligne (si une adresse
// est réglée), et remplacer le dossier de l'appli une fois celle-ci fermée (script PowerShell sous Windows).
// Les sauvegardes et réglages ne sont jamais dans le dossier de l'appli (ils sont dans %APPDATA%\Aileron) : ils restent.
import { readFileSync, writeFileSync, mkdirSync, createWriteStream } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { zipEntry } from './saves.mjs';

/** Dépôt GitHub public où chercher les nouvelles versions ('propriétaire/nom'), vide = pas de recherche en ligne. */
export const UPDATE_REPO = 'Theliaurbtz/aileron';
const ASSET = /^Aileron-(\d+\.\d+\.\d+)-windows-x64\.zip$/i;

/** Compare deux versions « a.b.c » : >0 si a est plus récente. */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/**
 * Regarde un zip : est-ce bien Aileron pour Windows, et quelle version ?
 * → { ok: true, version } ou { ok: false, error } (en français).
 */
export function inspectZip(buf) {
  let pkg;
  let exe = false;
  try {
    const raw = zipEntry(buf, (n) => {
      if (/^Aileron\.exe$/i.test(n)) exe = true;
      return /^resources\/app\/package\.json$/i.test(n);
    });
    // (Aileron.exe peut venir après package.json dans le zip : on le cherche à part)
    if (!exe) zipEntry(buf, (n) => (/^Aileron\.exe$/i.test(n) ? ((exe = true), false) : false));
    pkg = raw ? JSON.parse(raw.toString('utf8')) : null;
  } catch {
    return { ok: false, error: 'Ce fichier n\'est pas un zip lisible.' };
  }
  if (!pkg || !exe || String(pkg.productName || pkg.name).toLowerCase() !== 'aileron') {
    return { ok: false, error: 'Ce zip ne contient pas Aileron pour Windows (Aileron-x.y.z-windows-x64.zip).' };
  }
  return { ok: true, version: String(pkg.version || '') };
}

/**
 * La dernière version publiée sur GitHub. `fetchJson(url)` est injecté (tests).
 * → { version, url, size, notes } ou null si aucune version n'est publiée.
 */
export async function latestRelease(fetchJson, repo = UPDATE_REPO) {
  if (!repo) return null;
  const rel = await fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
  const asset = (rel?.assets || []).find((a) => ASSET.test(a.name));
  if (!asset) return null;
  return {
    version: asset.name.match(ASSET)[1],
    url: asset.browser_download_url,
    size: asset.size || 0,
    notes: String(rel.body || '').slice(0, 2000),
    page: rel.html_url || '',
  };
}

/** Télécharge `url` dans un fichier temporaire en suivant l'avancement (0..1). */
export async function download(fetchFn, url, onProgress = () => {}) {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`téléchargement refusé (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const dir = join(tmpdir(), 'aileron-maj');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, basename(new URL(url).pathname) || 'aileron.zip');
  const out = createWriteStream(file);
  let got = 0;
  for await (const chunk of res.body) {
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    if (total) onProgress(got / total);
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  return file;
}

/**
 * Le script qui fait la mise à jour une fois l'appli fermée : attend la fin d'Aileron, décompresse le zip à côté du
 * dossier de l'appli, échange les deux dossiers (retour en arrière si ça échoue) et relance Aileron.
 * Les chemins arrivent en paramètres (jamais recopiés dans le texte), donc accents et apostrophes ne gênent pas.
 */
export const UPDATE_SCRIPT = String.raw`param([string]$App, [string]$Zip, [string]$Log, [int]$ParentPid, [string]$Exe = 'Aileron.exe')
$ErrorActionPreference = 'Stop'
function Say($t) { Add-Content -LiteralPath $Log -Value ("{0:HH:mm:ss} {1}" -f (Get-Date), $t) -Encoding UTF8 }
$sep = [IO.Path]::DirectorySeparatorChar
$old = $null
$stage = $null
try {
  Say "Mise à jour : $Zip -> $App"
  try { Wait-Process -Id $ParentPid -Timeout 60 -ErrorAction SilentlyContinue } catch {}
  # les autres processus d'Aileron (GPU, rendu) peuvent finir un peu après
  for ($i = 0; $i -lt 40; $i++) {
    $left = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($App + $sep, [StringComparison]::OrdinalIgnoreCase) })
    if ($left.Count -eq 0) { break }
    Start-Sleep -Milliseconds 500
  }
  $parent = Split-Path -Path $App -Parent
  $leaf = Split-Path -Path $App -Leaf
  $stage = Join-Path $parent ($leaf + '.nouveau')
  $old = Join-Path $parent ($leaf + '.ancien')
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
  New-Item -ItemType Directory -Path $stage | Out-Null
  $tar = if ($env:SystemRoot) { Join-Path $env:SystemRoot 'System32\tar.exe' } else { (Get-Command tar -ErrorAction SilentlyContinue).Source }
  $done = $false
  if ($tar -and (Test-Path -LiteralPath $tar)) {
    & $tar -xf $Zip -C $stage
    $done = ($LASTEXITCODE -eq 0) -and (Test-Path -LiteralPath (Join-Path $stage $Exe))
  }
  if (-not $done) {
    Say 'tar indisponible ou en échec : Expand-Archive'
    Remove-Item -LiteralPath $stage -Recurse -Force
    Expand-Archive -LiteralPath $Zip -DestinationPath $stage -Force
  }
  if (-not (Test-Path -LiteralPath (Join-Path $stage $Exe))) { throw "$Exe absent du zip" }
  $moved = $false
  for ($i = 0; $i -lt 20 -and -not $moved; $i++) {
    try { Move-Item -LiteralPath $App -Destination $old; $moved = $true } catch { Start-Sleep -Milliseconds 500 }
  }
  if (-not $moved) { throw "le dossier $App est encore utilisé (fenêtre de l'Explorateur ou antivirus ?)" }
  try { Move-Item -LiteralPath $stage -Destination $App } catch { Move-Item -LiteralPath $old -Destination $App; throw }
  Say 'Nouvelle version en place, relance.'
  Start-Process -FilePath (Join-Path $App $Exe) -WorkingDirectory $App
  try { Remove-Item -LiteralPath $old -Recurse -Force } catch { Say "Ancien dossier laissé : $old" }
  try { Remove-Item -LiteralPath $Zip -Force } catch {}
  Say 'Terminé.'
} catch {
  Say ("ÉCHEC : " + $_)
  try { if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force } } catch {}
  if ((-not (Test-Path -LiteralPath (Join-Path $App $Exe))) -and $old -and (Test-Path -LiteralPath (Join-Path $old $Exe))) {
    Move-Item -LiteralPath $old -Destination $App
  }
  if (Test-Path -LiteralPath (Join-Path $App $Exe)) { Start-Process -FilePath (Join-Path $App $Exe) -WorkingDirectory $App }
}
`;

/**
 * Prépare la mise à jour depuis un zip déjà vérifié : copie le zip hors du dossier de l'appli, écrit le script.
 * → { cmd, args } à lancer détaché juste avant de quitter.
 */
export function prepareUpdate({ zip, appDir, log, pid, exe = 'Aileron.exe', shell = 'powershell.exe' }) {
  const dir = join(tmpdir(), 'aileron-maj');
  mkdirSync(dir, { recursive: true });
  let src = zip;
  if (dirname(zip) !== dir) {
    src = join(dir, `nouvelle-version-${Date.now()}.zip`);
    writeFileSync(src, readFileSync(zip));
  }
  const script = join(dir, 'mise-a-jour.ps1');
  // BOM : Windows PowerShell 5 lit alors le script en UTF-8 (accents des messages)
  writeFileSync(script, '﻿' + UPDATE_SCRIPT.replace(/\r?\n/g, '\r\n'), 'utf8');
  return {
    cmd: shell,
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-App', appDir, '-Zip', src, '-Log', log, '-ParentPid', String(pid), '-Exe', exe],
  };
}
