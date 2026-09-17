// Bumps the version, commits, tags and pushes. GitHub Actions then builds the DMGs
// and attaches them to the release. Usage: npm run release -- patch|minor|major|1.2.3
import { execSync } from 'node:child_process'

const bump = process.argv[2] ?? 'patch'
const run = (cmd) => execSync(cmd, { stdio: 'inherit' })
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim()

if (out('git status --porcelain')) {
  console.error('Working tree not clean. Commit or stash first.')
  process.exit(1)
}
run(`npm version ${bump} -m "chore: release v%s"`)
const version = out('node -p "require(\'./package.json\').version"')
run('git push --follow-tags')
console.log(`\nTagged v${version}. Watch the build: gh run watch  (or the Actions tab). The release appears under Releases when done.`)
