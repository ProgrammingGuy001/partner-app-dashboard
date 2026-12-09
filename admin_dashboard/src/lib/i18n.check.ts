/**
 * Self-check for the Hindi dictionary lookup. No test framework — Node strips the types.
 *   node src/lib/i18n.check.ts
 */
import { loadDict, tr } from './i18n.ts';

const ok = (cond: boolean, label: string) => {
  if (!cond) throw new Error(`FAIL: ${label}`);
};

loadDict({ Jobs: 'जॉब', Pending: 'बाकी', 'Job #{0}': 'जॉब #{0}', 'Status: {0}': 'स्थिति: {0}', 'Step {0} of {1}': '{1} में से चरण {0}' });

ok(tr('Jobs') === 'जॉब', 'exact match');
ok(tr('  Jobs ') === '  जॉब ', 'surrounding whitespace kept');
ok(tr('Job #42') === 'जॉब #42', 'numbers stay as is');
ok(tr('Status: Pending') === 'स्थिति: बाकी', 'placeholder value translated too');
ok(tr('Step 2 of 3') === '3 में से चरण 2', 'placeholders reorder');
ok(tr('Acme Builders') === null, 'unknown text untouched');
ok(tr('42') === null, 'bare numbers untouched');
console.log('i18n ok');
