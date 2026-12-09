// Usage: node scripts/i18n-extract.cjs <appDir> <out.json>
// Lists UI strings; translate the new ones and add them to <appDir>/public/hi.json.
// Collects user-facing English strings: JSX text, UI attributes, and string/template
// literals that look like prose. Templates become "{0}"-style patterns.
const path = require('path');
const fs = require('fs');
const appDir = path.resolve(process.argv[2]);
const ts = require(path.join(appDir, 'node_modules/typescript'));
const out = new Set();

const SKIP_ATTR = new Set(['className', 'class', 'href', 'to', 'src', 'id', 'key', 'type', 'name', 'variant', 'size', 'side', 'align', 'role', 'htmlFor', 'autoComplete', 'inputMode', 'accept', 'method', 'target', 'rel', 'path', 'element', 'mode', 'orientation', 'asChild', 'dataKey', 'stroke', 'fill', 'layout', 'defaultValue', 'value', 'pattern', 'icon', 'color', 'tone', 'status']);
const SKIP_CALLS = /^(cn|clsx|cva|twMerge|require|import|fetch|get|post|put|patch|delete|navigate|useQuery|useMutation|setSearchParams|getItem|setItem|removeItem|querySelector|addEventListener|console\.\w+|format|parse|split|join|replace|includes|startsWith|endsWith|test|match|localeCompare|toLocaleString|toLocaleDateString|toLocaleTimeString|Intl\.\w+|Error|URLSearchParams|append|has|set|delete|invalidateQueries)$/;

function looksLikeUI(s) {
  const t = s.trim();
  if (t.length < 2 || !/[A-Za-z]/.test(t)) return false;
  if (/^(https?:|\/|\.|#|@|data:|bg-|text-|var\(|rgb|hsl)/.test(t)) return false;
  if (/^[a-z0-9_.\-\/:]+$/.test(t)) return false;         // identifiers, keys, paths
  if (/^[A-Z0-9_]+$/.test(t)) return false;              // CONSTANTS
  if (/[a-z]+:[a-z\-\[]/.test(t) && !/ [A-Z]/.test(t)) return false; // tailwind variants
  if (/\b(flex|grid|px-|py-|rounded|border|items-|gap-|w-|h-|text-(xs|sm|lg)|font-)/.test(t)) return false;
  if (/^[\w.]+\(.*\)$/.test(t)) return false;
  return /^[A-Z]/.test(t) || / /.test(t);
}

function add(s) { const t = s.replace(/\s+/g, ' ').trim(); if (looksLikeUI(t)) out.add(t); }

function calleeName(call) { return call.expression.getText().split('.').slice(-1)[0] === call.expression.getText() ? call.expression.getText() : call.expression.getText().replace(/^.*\.(\w+)$/, '$1'); }

function templateText(node) {
  if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  let s = node.head.text; node.templateSpans.forEach((sp, i) => { s += `{${i}}` + sp.literal.text; });
  return s;
}

function visit(node, sf) {
  if (ts.isJsxText(node)) add(node.text);
  else if (ts.isJsxAttribute(node)) {
    const n = node.name.getText(sf);
    if (SKIP_ATTR.has(n) || /^(on[A-Z]|data-)/.test(n)) return;
  } else if (ts.isCallExpression(node)) {
    if (SKIP_CALLS.test(calleeName(node))) return;
  } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
  else if (ts.isPropertyAssignment(node)) {
    const k = node.name.getText(sf).replace(/['"]/g, '');
    if (/^(className|queryKey|path|href|to|url|endpoint|key|id|color|bg|icon|variant|tone|type|method|accessorKey|value)$/.test(k)) return;
  } else if (ts.isBinaryExpression(node) && /^(===|!==|==|!=)$/.test(node.operatorToken.getText(sf))) return;
  else if (ts.isCaseClause(node)) { node.statements.forEach(s => visit(s, sf)); return; }
  else if (ts.isElementAccessExpression(node)) { visit(node.expression, sf); return; }
  else if (ts.isStringLiteral(node)) { add(node.text); return; }
  else if (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    const p = templateText(node);
    if (/^[\s{}0-9]*$/.test(p.replace(/\{\d+\}/g, ''))) { ts.forEachChild(node, c => visit(c, sf)); return; }
    add(p);
  }
  ts.forEachChild(node, c => visit(c, sf));
}

(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(jsx?|tsx?)$/.test(f.name) && !/\.(check|test|spec|d)\.[jt]sx?$/.test(f.name) && !p.includes('/components/ui/')) {
      const sf = ts.createSourceFile(p, fs.readFileSync(p, 'utf8'), ts.ScriptTarget.Latest, true, /x$/.test(p) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      visit(sf, sf);
    }
  }
})(path.join(appDir, 'src'));

fs.writeFileSync(process.argv[3], JSON.stringify([...out].sort(), null, 1));
console.log(out.size);
