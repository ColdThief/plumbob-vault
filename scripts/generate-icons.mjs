import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Generates transparent-background Plumbob Vault app icons from build/icon-raw.jpg
 * (or build/icon-source.png) with zero external npm dependencies:
 * - build/icon-source.png (1024x1024 master transparent PNG)
 * - build/icon.png        (512x512 PNG for Electron window / Linux)
 * - build/icon.ico        (multi-res 16..256px Windows icon)
 * - build/icon.icns       (macOS iconset ic07..ic10 with Apple HIG 84% safe margin)
 * - public/icon.png       (256x256 PNG for renderer favicon / branding)
 *
 * Run via: node scripts/generate-icons.mjs
 */
const ROOT = process.cwd();
const BUILD_DIR = path.join(ROOT, 'build');
const PUBLIC_DIR = path.join(ROOT, 'public');
const RAW_JPG = path.join(BUILD_DIR, 'icon-raw.jpg');
const SRC_PNG = path.join(BUILD_DIR, 'icon-source.png');

function buildIcoBuffer(pngBuffersBySize) {
  const count = pngBuffersBySize.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const { size, buf } of pngBuffersBySize) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 = 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // height (0 = 256)
    entry.writeUInt8(0, 2); // color palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buf.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffersBySize.map((x) => x.buf)]);
}

function buildIcnsBuffer(chunks) {
  const bodyParts = [];
  for (const { type, buf } of chunks) {
    const chunkHeader = Buffer.alloc(8);
    chunkHeader.write(type, 0, 4, 'ascii');
    chunkHeader.writeUInt32BE(buf.length + 8, 4);
    bodyParts.push(chunkHeader, buf);
  }
  const body = Buffer.concat(bodyParts);
  const fileHeader = Buffer.alloc(8);
  fileHeader.write('icns', 0, 4, 'ascii');
  fileHeader.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([fileHeader, body]);
}

function renderAllPngsWindows(tmpDir) {
  const psScript = `
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

$rawPath = ${JSON.stringify(RAW_JPG)}
$srcPngPath = ${JSON.stringify(SRC_PNG)}
$tmpDir = ${JSON.stringify(tmpDir)}

function Get-Lum($color) {
  return 0.299 * $color.R + 0.587 * $color.G + 0.114 * $color.B
}

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $d = $r * 2.0
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Render-Padded([System.Drawing.Bitmap]$master, [int]$canvasSize, [double]$fillRatio, [string]$outPath) {
  $inner = [int][Math]::Round($canvasSize * $fillRatio)
  $offset = [int][Math]::Floor(($canvasSize - $inner) / 2.0)
  $bmp = New-Object System.Drawing.Bitmap($canvasSize, $canvasSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($master, (New-Object System.Drawing.Rectangle($offset, $offset, $inner, $inner)))
  $g.Dispose()
  $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

if (Test-Path $rawPath) {
  $raw = New-Object System.Drawing.Bitmap($rawPath)
  $w = $raw.Width
  $h = $raw.Height
  $midX = [int]($w / 2)
  $midY = [int]($h / 2)

  $top = 0
  while ($top -lt $midY -and (Get-Lum($raw.GetPixel($midX, $top))) -gt 155) { $top++ }
  $bottom = $h - 1
  while ($bottom -gt $midY -and (Get-Lum($raw.GetPixel($midX, $bottom))) -gt 155) { $bottom-- }
  $left = 0
  while ($left -lt $midX -and (Get-Lum($raw.GetPixel($left, $midY))) -gt 155) { $left++ }
  $right = $w - 1
  while ($right -gt $midX -and (Get-Lum($raw.GetPixel($right, $midY))) -gt 155) { $right-- }

  # Inset slightly (3px) so zero white background fringe leaks into the dark bezel edge
  $inset = 3
  $boxLeft = [Math]::Max(0, $left + $inset)
  $boxTop = [Math]::Max(0, $top + $inset)
  $boxRight = [Math]::Min($w - 1, $right - $inset)
  $boxBottom = [Math]::Min($h - 1, $bottom - $inset)
  $boxSize = [Math]::Min($boxRight - $boxLeft + 1, $boxBottom - $boxTop + 1)

  # Measure diagonal distance to dark corner arc to fit the painted corner radius
  $diag = 0
  $maxDiag = [int]($boxSize * 0.35)
  while ($diag -lt $maxDiag -and (Get-Lum($raw.GetPixel($boxLeft + $diag, $boxTop + $diag))) -gt 155) { $diag++ }
  $estRadius = ($diag + 2.0) / (1.0 - [Math]::Sqrt(0.5))
  $estRadius = [Math]::Max($boxSize * 0.19, [Math]::Min($boxSize * 0.26, $estRadius))

  $outSize = 1024
  $radius1024 = [float]($estRadius * ($outSize / [double]$boxSize))

  # Step 1: High-quality resize of cropped bezel square to 1024x1024
  $scaled = New-Object System.Drawing.Bitmap($outSize, $outSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $gs = [System.Drawing.Graphics]::FromImage($scaled)
  $gs.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $gs.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $gs.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $srcRect = New-Object System.Drawing.Rectangle($boxLeft, $boxTop, $boxSize, $boxSize)
  $dstRect = New-Object System.Drawing.Rectangle(0, 0, $outSize, $outSize)
  $gs.DrawImage($raw, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
  $gs.Dispose()
  $raw.Dispose()

  # Step 2: Paint using TextureBrush inside an anti-aliased rounded-rect GraphicsPath
  $master = New-Object System.Drawing.Bitmap($outSize, $outSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $gm = [System.Drawing.Graphics]::FromImage($master)
  $gm.Clear([System.Drawing.Color]::Transparent)
  $gm.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $gm.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $gm.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $brush = New-Object System.Drawing.TextureBrush($scaled)
  $clipPath = New-RoundedRectPath 1.5 1.5 ($outSize - 3.0) ($outSize - 3.0) $radius1024
  $gm.FillPath($brush, $clipPath)
  $clipPath.Dispose()
  $brush.Dispose()
  $gm.Dispose()
  $scaled.Dispose()

  $master.Save($srcPngPath, [System.Drawing.Imaging.ImageFormat]::Png)
  Write-Output ("BOUNDS: w=$w h=$h left=$left right=$right top=$top bottom=$bottom boxSize=$boxSize diag=$diag r1024=" + [Math]::Round($radius1024))
} else {
  $master = New-Object System.Drawing.Bitmap($srcPngPath)
}

foreach ($s in @(16, 24, 32, 48, 64, 128, 256, 512)) {
  Render-Padded $master $s 0.94 (Join-Path $tmpDir "win-$s.png")
}
foreach ($s in @(128, 256, 512, 1024)) {
  Render-Padded $master $s 0.84 (Join-Path $tmpDir "mac-$s.png")
}

$master.Dispose()
`;

  const psFile = path.join(tmpDir, 'render-icons.ps1');
  fs.writeFileSync(psFile, psScript, 'utf8');
  const res = cp.spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFile],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) {
    throw new Error(`Icon render failed:\n${res.stdout}\n${res.stderr}`);
  }
  if (res.stdout.trim()) {
    console.log(res.stdout.trim());
  }
}

function main() {
  if (!fs.existsSync(RAW_JPG) && !fs.existsSync(SRC_PNG)) {
    throw new Error(`Missing source icon: expected ${RAW_JPG} or ${SRC_PNG}`);
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });

  if (process.platform !== 'win32') {
    throw new Error(
      'scripts/generate-icons.mjs currently renders from build/icon-raw.jpg on Windows; generated icons in build/ and public/ are committed for cross-platform builds.'
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plumbob-icons-'));
  try {
    renderAllPngsWindows(tmpDir);

    // High-res PNGs
    fs.copyFileSync(path.join(tmpDir, 'win-512.png'), path.join(BUILD_DIR, 'icon.png'));
    fs.copyFileSync(path.join(tmpDir, 'win-256.png'), path.join(PUBLIC_DIR, 'icon.png'));

    // Multi-resolution Windows .ico (16..256px)
    const icoSizes = [16, 24, 32, 48, 64, 128, 256];
    const icoEntries = icoSizes.map((size) => ({
      size,
      buf: fs.readFileSync(path.join(tmpDir, `win-${size}.png`)),
    }));
    fs.writeFileSync(path.join(BUILD_DIR, 'icon.ico'), buildIcoBuffer(icoEntries));

    // macOS .icns (ic07=128, ic08=256, ic09=512, ic10=1024)
    const icnsEntries = [
      { type: 'ic07', buf: fs.readFileSync(path.join(tmpDir, 'mac-128.png')) },
      { type: 'ic08', buf: fs.readFileSync(path.join(tmpDir, 'mac-256.png')) },
      { type: 'ic09', buf: fs.readFileSync(path.join(tmpDir, 'mac-512.png')) },
      { type: 'ic10', buf: fs.readFileSync(path.join(tmpDir, 'mac-1024.png')) },
    ];
    fs.writeFileSync(path.join(BUILD_DIR, 'icon.icns'), buildIcnsBuffer(icnsEntries));

    const summary = {
      ok: true,
      outputs: {
        'build/icon-source.png': fs.statSync(SRC_PNG).size,
        'build/icon.png': fs.statSync(path.join(BUILD_DIR, 'icon.png')).size,
        'build/icon.ico': fs.statSync(path.join(BUILD_DIR, 'icon.ico')).size,
        'build/icon.icns': fs.statSync(path.join(BUILD_DIR, 'icon.icns')).size,
        'public/icon.png': fs.statSync(path.join(PUBLIC_DIR, 'icon.png')).size,
      },
    };
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
