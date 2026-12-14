// Offline rendering checks; no browser, API calls, or additional dependencies.
// Run: node tests/check_dashboard_states.mjs
import { build } from '../admin_dashboard/node_modules/esbuild/lib/main.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const admin = fileURLToPath(new URL('../admin_dashboard/', import.meta.url));
const result = await build({
  stdin: {
    resolveDir: admin, loader: 'tsx',
    contents: `
      import assert from 'node:assert/strict';
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { MemoryRouter } from 'react-router-dom';
      import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
      import Dashboard from './src/pages/Dashboard';
      import { getApiErrorMessage } from './src/lib/apiError';

      function render(failures = [], superadmin = false, reports = [], rejected = []) {
        const client = new QueryClient({defaultOptions: {queries: {retry: false, retryOnMount: false, refetchOnMount: false, staleTime: Infinity}}});
        client.setQueryData(['auth', 'user'], {id: 1, is_superadmin: superadmin});
        client.setQueryData(['jobs', undefined], []);
        client.setQueryData(['ip-users'], []);
        const day = offset => new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA', {timeZone:'Asia/Kolkata'});
        client.setQueryData(['ip-attendance', {date_from:day(-6), date_to:day(0), limit:1}], {missing_reports: reports});
        client.setQueryData(['jobs', 'pending-approval'], []);
        client.setQueryData(['jobs', 'own', 'pending_approval'], []);
        client.setQueryData(['jobs', 'own', 'creation_rejected'], rejected);
        client.setQueryData(['jobs', 'summary-counts'], {not_started: 0, working: 0, paused: 0, done: 0, waiting_approval: 0, total: 0});
        client.setQueryData(['admin', 'waiting-counts'], {purchase_orders: 1, vendor_bills: 2});
        client.setQueryData(['analytics', 'payout', {period: 'month'}], {total_jobs: 7, total_payout: 7000});
        client.setQueryData(['analytics', 'ip-performance'], [{ip_id: 1, ip_name: 'Test Partner', job_count: 3}]);
        for (const key of failures) {
          client.getQueryCache().find({queryKey: key, exact: true}).setState({
            data: undefined, status: 'error', error: new Error('Offline'), fetchStatus: 'idle',
          });
        }
        const html = renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter><Dashboard /></MemoryRouter></QueryClientProvider>);
        client.clear();
        return html;
      }

      const unavailable = render([['jobs', undefined], ['ip-users']]);
      assert.match(unavailable, /Could not load:/);
      assert.match(unavailable, /Try again/);
      assert.match(unavailable, /Active sites could not be loaded/);
      assert.doesNotMatch(unavailable, /Nothing needs your attention|No active sites yet/);
      const empty = render();
      assert.match(empty, /Nothing needs your attention/);
      assert.match(empty, /No active sites yet/);
      assert.match(empty, /New job/);
      const partial = render([['analytics', 'payout', {period: 'month'}]], true);
      assert.match(partial, /Payout figures could not be loaded/);
      assert.match(partial, /Test Partner/);
      assert.match(partial, /purchase-orders#bills/);
      assert.match(partial, /purchase-orders#orders/);
      assert.doesNotMatch(empty, /purchase-orders#bills/);
      // Missing reports are information only (SPEC 7.7, A14); a rejected own job needs attention.
      const reportsOnly = render([], false, [{phone: '123'}]);
      assert.doesNotMatch(reportsOnly, /filter=report_missing/);
      const attention = render([], false, [], [{id: 9, name: 'Rejected job', status: 'creation_rejected', rejection_reason: 'No rate'}]);
      assert.match(attention, /Your rejected jobs to fix/);
      assert.doesNotMatch(attention, /Nothing needs your attention/);
      const message = detail => getApiErrorMessage({response: {status: 422, data: {detail}}}, 'Try again');
      assert.equal(message('Upload the handover document first'), 'Upload the handover document first');
      assert.equal(message('SQLAlchemy Error: secret query'), 'Try again');
      console.log('Dashboard empty, error, partial-data and safe validation checks passed');
    `,
  },
  alias: { '@': admin + 'src' },
  loader: { ".css": "empty" },
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  define: { 'import.meta.env': JSON.stringify({}) }, logLevel: 'silent',
});
const check = spawnSync(process.execPath, ['--input-type=commonjs'], {
  input: result.outputFiles[0].text, encoding: 'utf8',
});
process.stdout.write(check.stdout);
process.stderr.write(check.stderr);
if (check.status !== 0) process.exitCode = 1;
