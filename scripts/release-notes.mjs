import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function releaseNotes(changelog, tag) {
  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error('Invalid release tag: ' + tag)
  const version = tag.slice(1)
  const sections = []
  let sectionLines = []
  let fence = null
  for (const line of changelog.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && /^ {0,3}(?:`+|~+)\s*$/.test(line)) fence = null
    }
    if (!fence && /^##\s+/.test(line)) {
      if (sectionLines.length) sections.push(sectionLines.join('\n'))
      sectionLines = []
    }
    sectionLines.push(line)
  }
  if (sectionLines.length) sections.push(sectionLines.join('\n'))
  const section = sections.find((value) => {
    const heading = value.split(/\r?\n/, 1)[0]
    const match = /^##\s+(?:\[([^\]]+)\]|([^\s]+))\s*(?:—|-)\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(heading)
    return match && (match[1] || match[2]) === version && Number.isFinite(Date.parse(match[3] + 'T00:00:00Z')) && new Date(match[3] + 'T00:00:00Z').toISOString().slice(0, 10) === match[3]
  })
  if (!section) throw new Error('Missing dated CHANGELOG section for ' + tag)
  const body = section.replace(/^.*\r?\n/, '').replace(/(?:\r?\n)---\s*$/, '').trim()
  if (!body) throw new Error('Empty CHANGELOG section for ' + tag)
  return body + '\n'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [tag, output] = process.argv.slice(2)
    if (!tag || !output) throw new Error('Usage: node scripts/release-notes.mjs <tag> <output>')
    writeFileSync(output, releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), tag))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
