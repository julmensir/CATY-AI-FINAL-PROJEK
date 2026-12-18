const vm = require('vm');
const fs = require('fs');
try {
    const code = fs.readFileSync('index.js', 'utf-8');
    new vm.Script(code, { syntaxOnly: true });
    console.log('SYNTAX OK');
} catch (err) {
    console.error('SYNTAX ERROR:', err.message);
}
