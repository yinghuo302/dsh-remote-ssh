import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const number = '(?:0|[1-9][0-9]*)';
const stablePattern = new RegExp(`^(${number})\\.(${number})\\.(${number})$`);
const devPattern = new RegExp(`^(${number})\\.(${number})\\.(${number})-dev\\.(${number})$`);

export function parseVersion(version, dev = false) {
  const match = typeof version === 'string' && (dev ? devPattern : stablePattern).exec(version);
  if (!match || version.length > 100) throw new Error(`Invalid ${dev ? 'development' : 'stable'} version: ${version}`);
  const parts = match.slice(1).map(BigInt);
  if (parts.some(part => part > 9007199254740991n)) throw new Error(`Version component exceeds npm semver limit: ${version}`);
  return parts;
}

function compareCore(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

export function deriveNextVersion(release) {
  const [major, minor, patch] = parseVersion(release);
  return `${major}.${minor}.${patch + 1n}-dev.0`;
}

export function validateArguments(release, next = deriveNextVersion(release)) {
  const r = parseVersion(release);
  const n = parseVersion(next, true);
  if (compareCore(n, r) <= 0) throw new Error('NEXT must be greater than RELEASE');
  return { release: r, next: n };
}

export function validateDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid date');
  const [year, month, day] = date.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year === 0 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) throw new Error('Invalid date');
}

function sections(changelog) {
  if (typeof changelog !== 'string' || !changelog.trim()) throw new Error('Empty changelog');
  const headings = [];
  let offset = 0;
  let fence = null;
  for (const match of changelog.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0];
    if (!line) continue;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && /^ {0,3}(?:`+|~+)\s*$/.test(line)) fence = null;
    } else if (!fence) {
      const heading = /^##[ \t]+([^\r\n]*)/.exec(line);
      if (heading) headings.push({ heading: heading[1].trim(), start: offset, bodyStart: offset + line.length });
    }
    offset += line.length;
  }
  return headings.map((item, index) => ({ ...item, end: headings[index + 1]?.start ?? changelog.length }));
}

function hasContent(body) {
  return body.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).some(line => line.trim() && !/^\s*#{1,6}(?:\s|$)/.test(line) && !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line));
}

function headingVersion(section) {
  const match = /^(?:\[([^\]]+)\]|(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?))(?=\s|$|[-—])/.exec(section.heading);
  return match ? match[1] || match[2] : null;
}

function releaseSections(all, release) {
  return all.filter(section => headingVersion(section) === release);
}

export function prepareChangelog(changelog, release, date) {
  parseVersion(release);
  validateDate(date);
  const all = sections(changelog);
  const unreleased = all.filter(section => section.heading === '[Unreleased]');
  if (unreleased.length !== 1) throw new Error('Expected exactly one Unreleased section');
  if (releaseSections(all, release).length) throw new Error('Release already exists in changelog');
  for (const item of all) {
    const previous = headingVersion(item);
    if (previous && stablePattern.test(previous) && compareCore(parseVersion(release), parseVersion(previous)) <= 0) throw new Error('Release must be newer than changelog history');
  }
  const section = unreleased[0];
  const body = changelog.slice(section.bodyStart, section.end);
  if (!hasContent(body)) throw new Error('Unreleased section is empty');
  const newline = changelog.includes('\r\n') ? '\r\n' : '\n';
  return changelog.slice(0, section.start) + `## [Unreleased]${newline}${newline}## [${release}] - ${date}${newline}` + body + changelog.slice(section.end);
}

export function checkChangelog(changelog, release) {
  parseVersion(release);
  const matches = releaseSections(sections(changelog), release);
  if (matches.length !== 1) throw new Error('Expected exactly one release section');
  const section = matches[0];
  const match = /^\[[^\]]+\] - (\d{4}-\d{2}-\d{2})$/.exec(section.heading);
  if (!match) throw new Error('Invalid release heading');
  validateDate(match[1]);
  if (!hasContent(changelog.slice(section.bodyStart, section.end))) throw new Error('Release section is empty');
}

// Compute all outputs before the CLI performs any writes.
export function planRelease(command, release, next, date, files) {
  if (!['prepare', 'advance', 'check'].includes(command)) throw new Error('Unknown command');
  const versions = validateArguments(release, next);
  if (command === 'prepare') validateDate(date);
  const pkg = JSON.parse(files.package);
  if (!pkg || typeof pkg !== 'object' || typeof pkg.version !== 'string') throw new Error('Invalid package');
  if (command === 'prepare') {
    const isDev = devPattern.test(pkg.version);
    const current = parseVersion(pkg.version, isDev);
    const comparison = compareCore(versions.release, current);
    if (comparison < 0 || (!isDev && comparison === 0)) throw new Error('Release must advance current version');
    const changelog = prepareChangelog(files.changelog, release, date);
    pkg.version = release;
    return { package: formatJson(pkg, files.package), changelog };
  }
  if (pkg.version !== release) throw new Error('Current version must equal RELEASE');
  if (command === 'check') {
    checkChangelog(files.changelog, release);
    return {};
  }
  pkg.version = next;
  return { package: formatJson(pkg, files.package) };
}

function formatJson(value, original) {
  const indent = /\n([ \t]+)\S/.exec(original)?.[1] ?? '  ';
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(value, null, indent).replaceAll('\n', newline) + (original.endsWith('\n') ? newline : '');
}

export function main(args, directory = process.cwd()) {
  const [command, release, date] = args;
  if ((command === 'prepare' && args.length !== 3) || (['advance', 'check', 'validate', 'derive'].includes(command) && args.length !== 2) || !['prepare', 'advance', 'check', 'validate', 'derive'].includes(command)) throw new Error('Usage: prepare RELEASE DATE | advance RELEASE | check RELEASE | validate RELEASE | derive RELEASE');
  const next = deriveNextVersion(release);
  validateArguments(release, next);
  if (command === 'derive') { console.log(next); return; }
  if (command === 'validate') return;
  const paths = { package: resolve(directory, 'package.json'), changelog: resolve(directory, 'CHANGELOG.md') };
  const files = { package: readFileSync(paths.package, 'utf8') };
  if (command !== 'advance') files.changelog = readFileSync(paths.changelog, 'utf8');
  const outputs = planRelease(command, release, next, date, files);
  for (const [key, content] of Object.entries(outputs)) writeFileSync(paths[key], content);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
