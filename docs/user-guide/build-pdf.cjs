// Builds the A-to-Z user guide. Usage: electron build-pdf.cjs <output.pdf>
// The shared builder (docs/guide-tools/build-guide.cjs) does the work; this keeps the old command working.
const path = require('path');
process.argv.splice(process.argv.length - 1, 0, __dirname);
require(path.join(__dirname, '..', 'guide-tools', 'build-guide.cjs'));
