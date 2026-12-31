const fs = require('fs');
fs.mkdirSync('dist', { recursive: true });
for (const f of ['node_modules/web-tree-sitter/web-tree-sitter.wasm', 'node_modules/tree-sitter-java/tree-sitter-java.wasm']) fs.copyFileSync(f, 'dist/' + f.split('/').pop());
