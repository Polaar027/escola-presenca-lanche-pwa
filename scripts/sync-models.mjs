import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const REQUIRED_FILES = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model.bin',
  'face_landmark_68_tiny_model-weights_manifest.json',
  'face_landmark_68_tiny_model.bin',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model.bin',
];

function resolveModelSourceDir() {
  const direct = path.join(projectRoot, 'node_modules', '@vladmandic', 'face-api', 'model');
  if (fs.existsSync(direct)) {
    return direct;
  }
  const require = createRequire(import.meta.url);
  try {
    const pkgJsonPath = require.resolve('@vladmandic/face-api/package.json');
    const resolved = path.join(path.dirname(pkgJsonPath), 'model');
    if (fs.existsSync(resolved)) {
      return resolved;
    }
  } catch {
    // Handled below
  }
  throw new Error(
    'Could not locate @vladmandic/face-api/model directory. Run "npm.cmd install" first.',
  );
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function validateManifestReferences(destDir) {
  const destSet = new Set(REQUIRED_FILES);
  for (const file of REQUIRED_FILES) {
    if (!file.endsWith('.json')) continue;
    const raw = fs.readFileSync(path.join(destDir, file), 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error(`Invalid model manifest JSON in ${file}`);
    }
    for (const group of parsed) {
      for (const relPath of group.paths ?? []) {
        if (!destSet.has(relPath)) {
          throw new Error(`Manifest ${file} references missing shard "${relPath}"`);
        }
      }
    }
  }
}

function main() {
  const sourceDir = resolveModelSourceDir();
  const destDir = path.join(projectRoot, 'public', 'models');
  fs.mkdirSync(destDir, { recursive: true });

  let copied = 0;
  let unchanged = 0;

  for (const fileName of REQUIRED_FILES) {
    const srcPath = path.join(sourceDir, fileName);
    const destPath = path.join(destDir, fileName);

    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing required model file: ${srcPath}`);
    }
    const srcStat = fs.statSync(srcPath);
    if (srcStat.size === 0) {
      throw new Error(`Source model file is empty: ${srcPath}`);
    }

    const srcHash = sha256File(srcPath);
    const isSame =
      fs.existsSync(destPath) &&
      fs.statSync(destPath).size === srcStat.size &&
      sha256File(destPath) === srcHash;

    if (isSame) {
      unchanged += 1;
    } else {
      fs.copyFileSync(srcPath, destPath);
      copied += 1;
    }
  }

  validateManifestReferences(destDir);
  console.log(
    `[sync-models] OK: ${REQUIRED_FILES.length} files verified in public/models (${copied} copied, ${unchanged} unchanged).`,
  );
}

main();
