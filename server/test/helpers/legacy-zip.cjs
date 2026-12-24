// Builds a zip with legacy's own zipHelpers (the oracle for test/http/zip.test.ts):
//   node legacy-zip.cjs <dir> <out.zip>                              zipDirectoryPipe(dir)
//   node legacy-zip.cjs --entries '<json [{path,isFile,name?}]>' <out.zip>   zipDirectoriesPipe(entries)
const fs = require('fs')
const path = require('path')
const zipHelpers = require(path.join(__dirname, '../../../legacy/server/utils/zipHelpers.js'))

const args = process.argv.slice(2)
const out = args[args.length - 1]
const res = fs.createWriteStream(out)
res.attachment = () => {} // the header is the route's business here; only the bytes are compared
const done = args[0] === '--entries' ? zipHelpers.zipDirectoriesPipe(JSON.parse(args[1]), 'x.zip', res) : zipHelpers.zipDirectoryPipe(args[0], 'x.zip', res)
done.then(
  () => process.exit(0),
  (error) => {
    console.error(error)
    process.exit(1)
  }
)
