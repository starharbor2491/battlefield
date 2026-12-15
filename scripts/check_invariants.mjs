#!/usr/bin/env node
/**
 * Deterministic static architecture & hygiene guardrails for Battlefield: Iron Horizon.
 * Exits non-zero with exact file:line diagnostics on any violation.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const violations = [];

function walk(dir, extFilter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full, extFilter));
    } else if (!extFilter || extFilter(full)) {
      out.push(full);
    }
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file);
}

function fail(rule, file, line, detail) {
  const loc = line ? `${rel(file)}:${line}` : rel(file);
  violations.push(`[${rule}] ${loc} — ${detail}`);
}

const tsFiles = walk(path.join(ROOT, 'src'), (f) => f.endsWith('.ts'));
const htmlPath = path.join(ROOT, 'index.html');
const cssPath = path.join(ROOT, 'src/styles/main.css');
const pkgPath = path.join(ROOT, 'package.json');

const htmlText = fs.readFileSync(htmlPath, 'utf8');
const cssText = fs.readFileSync(cssPath, 'utf8');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const htmlIds = new Set([...htmlText.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const allTsText = tsFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

// 1. Scan every TypeScript source file
for (const file of tsFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  const r = rel(file);

  // Multiline air-vehicle check outside Config.ts (catches single/double quotes, multiline ||, !==, and array.includes)
  if (r !== 'src/game/Config.ts') {
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (
      /(===|!==)\s*['"]helicopter['"]\s*(\|\||&&)\s*[^;{}]{0,80}(===|!==)\s*['"]jet['"]|(===|!==)\s*['"]jet['"]\s*(\|\||&&)\s*[^;{}]{0,80}(===|!==)\s*['"]helicopter['"]|\[\s*['"](jet|helicopter)['"]\s*,\s*['"](helicopter|jet)['"]\s*\]\.includes\(/.test(
        stripped
      )
    ) {
      fail('NO_RAW_AIR_VEHICLE_CHECK', file, 1, 'Use isAirVehicle(type) from ./Config instead of duplicating jet/helicopter checks');
    }
  }

  lines.forEach((ln, idx) => {
    const lineNo = idx + 1;

    // NO_TS_SUPPRESS (must run on ALL lines including comments, because TS directives live in comments!)
    if (/@ts-(ignore|expect-error|nocheck)\b/.test(ln)) {
      fail('NO_TS_SUPPRESS', file, lineNo, ln.trim());
    }

    const isCommentLine = /^\s*(\/\/|\*|\/\*)/.test(ln);

    // NO_ANY (code lines only)
    if (!isCommentLine && (/:\s*any\b|\bas\s+any\b|<[^>\n]*\bany\b|\bany\[\]/.test(ln))) {
      fail('NO_ANY', file, lineNo, ln.trim());
    }

    // NO_RAW_CANVAS_CAST outside babylon.ts
    if (r !== 'src/game/babylon.ts' && /as\s+unknown\s+as\s+CanvasRenderingContext2D/.test(ln)) {
      fail('NO_RAW_CANVAS_CAST', file, lineNo, 'Use getCanvas2DContext(tex) from ./babylon');
    }

    // NO_BROWSER_STORAGE
    if (!isCommentLine && /\b(localStorage|sessionStorage)\.(setItem|removeItem|clear)\b|\bdocument\.cookie\s*=/.test(ln)) {
      fail('NO_BROWSER_STORAGE', file, lineNo, 'Game must remain 100% stateless with zero storage/cookie writes');
    }

    // NO_MISSING_DOM_IDS
    for (const m of ln.matchAll(/document\.getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (!htmlIds.has(m[1])) {
        fail('NO_MISSING_DOM_IDS', file, lineNo, `DOM ID #${m[1]} missing from index.html`);
      }
    }

    // NO_STALE_CLAIMS
    if (/^\s*(\/\/|\*)/.test(ln) && /\b(5 Physical Animated Flagpoles|5 objectives|32-Combatant|32P Battle|<450ms)\b/.test(ln)) {
      fail('NO_STALE_CLAIMS', file, lineNo, `Outdated comment claim: ${ln.trim()}`);
    }

    if (!isCommentLine) {
      // NO_FORCED_HUD_REFLOW inside HUDController.ts
      if (
        r === 'src/game/HUDController.ts' &&
        /(\.(offsetWidth|offsetHeight|offsetTop|offsetLeft|clientWidth|clientHeight|clientTop|clientLeft|scrollWidth|scrollHeight|scrollTop|scrollLeft)\b|\bgetBoundingClientRect\s*\(|\bgetClientRects\s*\(|\bgetComputedStyle\s*\()/.test(
          ln
        )
      ) {
        fail('NO_FORCED_HUD_REFLOW', file, lineNo, 'Avoid synchronous layout reflow reads in HUDController; use requestAnimationFrame or cached dimensions');
      }

      // NO_CONSOLE_LOG in production src/
      if (/\bconsole\.log\(/.test(ln)) {
        fail('NO_CONSOLE_LOG', file, lineNo, 'Remove stray console.log() from production source');
      }

      // NO_TRIG_ANGLE_WRAP outside Config.ts
      if (r !== 'src/game/Config.ts' && /Math\.atan2\(\s*Math\.sin\(/.test(ln)) {
        fail('NO_TRIG_ANGLE_WRAP', file, lineNo, 'Use wrapAnglePi() from ./Config instead of Math.atan2(Math.sin(...), Math.cos(...))');
      }

      // NO_GPU_CANVAS_READBACK: getImageData() without a nearby non-comment software canvas { willReadFrequently: true } causes multi-second Skia GPU stalls
      if (/\.getImageData\(/.test(ln)) {
        const ctxWindow = lines
          .slice(Math.max(0, idx - 20), idx)
          .filter((wln) => !/^\s*(\/\/|\*|\/\*)/.test(wln))
          .join('\n')
          .replace(/\/\/.*$/gm, '');
        if (!/getContext\(\s*['"]2d['"]\s*,\s*\{[^}]*willReadFrequently\s*:\s*true/.test(ctxWindow)) {
          fail('NO_GPU_CANVAS_READBACK', file, lineNo, 'getImageData() requires a local CPU 2D canvas with { willReadFrequently: true } to avoid GPU readback stalls');
        }
      }
    }
  });
}

// 2. Pure domain modules must stay decoupled from Babylon WebGL runtime
for (const pureRel of [
  'src/game/Config.ts',
  'src/game/CombatInvariants.ts',
  'src/game/P2PProtocol.ts',
  'src/game/GamePhaseMachine.ts',
]) {
  const full = path.join(ROOT, pureRel);
  const text = fs.readFileSync(full, 'utf8');
  if (/from\s+['"](\.\/babylon|@babylonjs\/)/.test(text)) {
    fail('PURE_MODULE_DECOUPLED', full, 1, 'Pure logic module must not import Babylon.js runtime');
  }
}

// 3. XSS Regression Lock: pushKillFeed and pushScoreEvent must never assign innerHTML/outerHTML/insertAdjacentHTML
{
  const hudPath = path.join(ROOT, 'src/game/HUDController.ts');
  const hudText = fs.readFileSync(hudPath, 'utf8');
  for (const methodName of ['pushScoreEvent', 'pushKillFeed']) {
    const re = new RegExp(`public ${methodName}\\([\\s\\S]*?\\n  \\}`, 'm');
    const match = hudText.match(re);
    if (!match) {
      fail('XSS_FEED_LOCK', hudPath, 1, `Expected method ${methodName} not found`);
    } else if (/(\.(innerHTML|outerHTML)\s*[\+]?=|\binsertAdjacentHTML\s*\()/.test(match[0])) {
      fail('XSS_FEED_LOCK', hudPath, 1, `${methodName} must use DOM nodes + textContent, never innerHTML/outerHTML/insertAdjacentHTML`);
    }
  }
}

// 4. Dead CSS classes in src/styles/main.css
{
  const cssClasses = new Set([...cssText.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  for (const cls of cssClasses) {
    if (!htmlText.includes(cls) && !allTsText.includes(cls)) {
      fail('NO_DEAD_CSS_CLASS', cssPath, 0, `CSS class .${cls} is not referenced in index.html or src/`);
    }
  }
}

// 5. Unused runtime dependencies in package.json
for (const dep of Object.keys(pkg.dependencies ?? {})) {
  if (!allTsText.includes(dep)) {
    fail('NO_UNUSED_DEPS', pkgPath, 0, `Dependency "${dep}" is never imported in src/`);
  }
}

// 6. Zero hardcoded ephemeral devbox / agent paths in tracked repo files
const trackedScanFiles = [
  htmlPath,
  cssPath,
  ...tsFiles,
  ...walk(path.join(ROOT, 'scripts'), (f) => !f.endsWith('check_invariants.mjs')),
  ...walk(path.join(ROOT, '.github')),
];
for (const file of trackedScanFiles) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((ln, idx) => {
    if (/\/home\/antigravity\/|\.gemini\/jetski/.test(ln)) {
      fail('NO_EPHEMERAL_PATHS', file, idx + 1, 'Hardcoded ephemeral devbox path committed in repo');
    }
  });
}

if (violations.length > 0) {
  console.error(`INVARIANT GUARD FAILED (${violations.length} violation${violations.length === 1 ? '' : 's'}):`);
  for (const v of violations) console.error('  ✗', v);
  process.exit(1);
}

console.log(
  `INVARIANT GUARD PASSED (${tsFiles.length} TS files, ${htmlIds.size} HTML IDs, ${Object.keys(pkg.dependencies ?? {}).length} deps checked)`
);
