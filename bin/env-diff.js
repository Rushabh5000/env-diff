#!/usr/bin/env node
'use strict';

const fs   = require('fs');
const path = require('path');

const VERSION = '1.0.0';

// ─── ANSI ─────────────────────────────────────────────────────────────────────
const isTTY  = process.stdout.isTTY;
const c      = (code, t) => isTTY ? `\x1b[${code}m${t}\x1b[0m` : t;
const bold   = t => c('1',  t);
const dim    = t => c('2',  t);
const red    = t => c('31', t);
const green  = t => c('32', t);
const yellow = t => c('33', t);
const cyan   = t => c('36', t);

// Secret-looking keys to redact in diff output
const SECRET_KEY_PATTERN = /(SECRET|PASSWORD|TOKEN|KEY|PRIVATE|CREDENTIAL|DSN|API)/i;

function isSecret(key) {
  return SECRET_KEY_PATTERN.test(key);
}

function redact(val) {
  if (!val) return val;
  if (val.length <= 6) return '***';
  return val.slice(0, 3) + '***' + val.slice(-2);
}

// ─── .env parser ──────────────────────────────────────────────────────────────
function parseEnvFile(filePath) {
  const result = {};
  let content;
  try { content = fs.readFileSync(filePath, 'utf8'); }
  catch (e) { return { error: e.message }; }

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // Optional `export ` prefix
    const stripped = trimmed.replace(/^export\s+/, '');
    const eq = stripped.indexOf('=');
    if (eq === -1) continue;
    const key = stripped.slice(0, eq).trim();
    let   val = stripped.slice(eq + 1).trim();
    // Strip surrounding quotes
    if ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    // Strip inline comment after value (only for unquoted)
    const hashIdx = val.indexOf(' #');
    if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
    result[key] = val;
  }
  return { vars: result };
}

// ─── Diff ─────────────────────────────────────────────────────────────────────
function diffEnvs(a, b) {
  const result = { missing: [], extra: [], changed: [], same: [] };
  const aKeys = new Set(Object.keys(a));
  const bKeys = new Set(Object.keys(b));

  for (const key of aKeys) {
    if (!bKeys.has(key)) {
      result.missing.push({ key, value: a[key] });  // missing from b
    } else if (a[key] !== b[key]) {
      result.changed.push({ key, from: a[key], to: b[key] });
    } else {
      result.same.push({ key, value: a[key] });
    }
  }

  for (const key of bKeys) {
    if (!aKeys.has(key)) {
      result.extra.push({ key, value: b[key] });  // extra in b
    }
  }

  return result;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args        = process.argv.slice(2);
const VALUE_FLAGS = new Set(['--label-a', '--label-b']);

function getFlag(f) { const i = args.indexOf(f); return i !== -1 ? args[i + 1] : null; }
function hasFlag(f) { return args.includes(f); }

const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('-')) {
    if (VALUE_FLAGS.has(args[i])) i++;
  } else positional.push(args[i]);
}

if (hasFlag('--version') || hasFlag('-v')) {
  console.log(`env-diff v${VERSION}`); process.exit(0);
}

if (hasFlag('--help') || hasFlag('-h') || positional.length < 2) {
  console.log(`
${bold('env-diff')} — Compare two .env files for missing, extra, and changed keys, zero deps

${bold('USAGE')}
  env-diff <file-a> <file-b> [options]

${bold('OPTIONS')}
  --label-a <name>   Label for the first file (default: filename)
  --label-b <name>   Label for the second file (default: filename)
  --show-values      Show values (default: keys only for secrets)
  --no-redact        Show full values even for SECRET/PASSWORD/etc. (DANGEROUS)
  --strict           Exit 1 if any missing or extra keys
  --keys-only        Show only keys, no diff details (useful for piping)
  --json             Output as JSON
  --quiet            Suppress identical keys section
  --version          Show version

${bold('EXAMPLES')}
  env-diff .env.example .env
  env-diff .env.prod .env.staging --label-a prod --label-b staging
  env-diff .env.example .env --strict     # CI: fail if .env is missing keys
  env-diff a.env b.env --json
`);
  process.exit(positional.length < 2 ? 1 : 0);
}

const fileA = path.resolve(positional[0]);
const fileB = path.resolve(positional[1]);
const labelA = getFlag('--label-a') || path.basename(fileA);
const labelB = getFlag('--label-b') || path.basename(fileB);
const showValues = hasFlag('--show-values');
const noRedact   = hasFlag('--no-redact');
const strict     = hasFlag('--strict');
const keysOnly   = hasFlag('--keys-only');
const asJson     = hasFlag('--json');
const quiet      = hasFlag('--quiet');

if (!fs.existsSync(fileA)) { console.error(red(`\nFile not found: ${fileA}\n`)); process.exit(1); }
if (!fs.existsSync(fileB)) { console.error(red(`\nFile not found: ${fileB}\n`)); process.exit(1); }

const parsedA = parseEnvFile(fileA);
const parsedB = parseEnvFile(fileB);
if (parsedA.error) { console.error(red(`Failed to read ${fileA}: ${parsedA.error}`)); process.exit(1); }
if (parsedB.error) { console.error(red(`Failed to read ${fileB}: ${parsedB.error}`)); process.exit(1); }

const result = diffEnvs(parsedA.vars, parsedB.vars);

function fmtVal(key, val) {
  if (!showValues && isSecret(key)) return dim('(hidden)');
  if (!noRedact && isSecret(key))   return dim(redact(val));
  return val;
}

if (asJson) {
  const json = {
    missing: result.missing.map(m => ({ key: m.key, value: noRedact || !isSecret(m.key) ? m.value : redact(m.value) })),
    extra:   result.extra.map(e => ({ key: e.key, value: noRedact || !isSecret(e.key) ? e.value : redact(e.value) })),
    changed: result.changed.map(c => ({ key: c.key,
                                        from: noRedact || !isSecret(c.key) ? c.from : redact(c.from),
                                        to:   noRedact || !isSecret(c.key) ? c.to   : redact(c.to) })),
    same: result.same.map(s => s.key),
  };
  console.log(JSON.stringify(json, null, 2));
  process.exit((strict && (result.missing.length + result.extra.length > 0)) ? 1 : 0);
}

if (keysOnly) {
  for (const m of result.missing) console.log(`- ${m.key}`);
  for (const e of result.extra)   console.log(`+ ${e.key}`);
  for (const c of result.changed) console.log(`~ ${c.key}`);
  process.exit((strict && (result.missing.length + result.extra.length > 0)) ? 1 : 0);
}

console.log(`\n${bold('env-diff')}  ${cyan(labelA)}  →  ${cyan(labelB)}`);
console.log(dim(`  ${red(`-${result.missing.length}`)}  ${green(`+${result.extra.length}`)}  ${yellow(`~${result.changed.length}`)}  ${dim(`=${result.same.length}`)}\n`));

if (result.missing.length) {
  console.log(red(`  Missing in ${labelB}  (${result.missing.length})`));
  for (const { key, value } of result.missing) {
    console.log(`    ${red('-')} ${bold(key)}  ${dim('=')}  ${fmtVal(key, value)}`);
  }
  console.log();
}

if (result.extra.length) {
  console.log(green(`  Extra in ${labelB}  (${result.extra.length})`));
  for (const { key, value } of result.extra) {
    console.log(`    ${green('+')} ${bold(key)}  ${dim('=')}  ${fmtVal(key, value)}`);
  }
  console.log();
}

if (result.changed.length) {
  console.log(yellow(`  Changed  (${result.changed.length})`));
  for (const { key, from, to } of result.changed) {
    console.log(`    ${yellow('~')} ${bold(key)}`);
    console.log(`        ${red('-')} ${fmtVal(key, from)}`);
    console.log(`        ${green('+')} ${fmtVal(key, to)}`);
  }
  console.log();
}

if (!quiet && result.same.length) {
  console.log(dim(`  ${result.same.length} key(s) identical: ${result.same.map(s => s.key).slice(0, 8).join(', ')}${result.same.length > 8 ? '...' : ''}\n`));
}

if (result.missing.length === 0 && result.extra.length === 0 && result.changed.length === 0) {
  console.log(green('  ✓ Files have identical keys and values\n'));
}

const exitCode = strict && (result.missing.length + result.extra.length > 0) ? 1 : 0;
process.exit(exitCode);
