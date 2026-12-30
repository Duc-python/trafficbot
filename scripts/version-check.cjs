const { version } = require('../package.json')

if (!version) {
  console.error('Root package.json is missing a version')
  process.exit(1)
}

console.log(`Version check passed: ${version}`)
