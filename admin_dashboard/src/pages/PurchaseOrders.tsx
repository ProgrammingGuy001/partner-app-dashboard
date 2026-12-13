import { Link, useLocation } from 'react-router-dom';
import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Loader2, Search, ShoppingCart, XCircle } from 'lucide-react';
import { toast } from 'sonner';

import {
  authAPI,
  purchaseOrderAPI,
  type PurchaseVendor,
} from '@/api/services';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageHeader } from '@/components/PageHeader';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getApiErrorMessage, sanitizeErrorText } from '@/lib/apiError';

const errorDetail = getApiErrorMessage;

const ODOO_ORDER_STATE: Record<string, string> = {
  draft: 'Draft in Odoo',
  sent: 'Sent to the vendor from Odoo',
  'to approve': 'Waiting for approval in Odoo',
  purchase: 'Confirmed in Odoo',
  done: 'Locked in Odoo',
  cancel: 'Cancelled in Odoo',
};
const ODOO_INVOICE_STATUS: Record<string, string> = {
  no: 'Nothing to bill yet',
  'to invoice': 'Waiting for bill',
  invoiced: 'Billed',
};
const ODOO_BILL_STATE: Record<string, string> = {
  draft: 'Draft bill',
  posted: 'Bill posted',
  cancel: 'Bill cancelled',
};
const plain = (map: Record<string, string>, raw: string) => map[raw] ?? raw.replaceAll('_', ' ');

export default function PurchaseOrders() {
  const queryClient = useQueryClient();
  const refreshRequests = () => {
    void queryClient.invalidateQueries({ queryKey: ['purchase-order-requests'] });
    void queryClient.invalidateQueries({ queryKey: ['admin', 'waiting-counts'] });
  };
  const [vendorSearch, setVendorSearch] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [vendor, setVendor] = useState<PurchaseVendor | null>(null);
  const [salesOrder, setSalesOrder] = useState('');
  const [pocName, setPocName] = useState('');
  const [serviceType, setServiceType] = useState<'b2b' | 'b2c'>('b2b');
  const [quantity, setQuantity] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [listSearch, setListSearch] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'order' | 'bill'; id: number } | null>(null);
  const [rejecting, setRejecting] = useState<{ kind: 'order' | 'bill'; id: number } | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const { data: currentUser } = useQuery({
    queryKey: ['auth', 'user'],
    queryFn: () => authAPI.getCurrentUser(),
  });
  const { data: requests = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['purchase-order-requests'],
    queryFn: () => purchaseOrderAPI.list(),
  });
  const { data: vendors = [], isFetching: isSearching } = useQuery({
    queryKey: ['purchase-vendors', submittedSearch],
    queryFn: () => purchaseOrderAPI.searchVendors(submittedSearch),
    enabled: submittedSearch.length >= 2,
  });

  const { hash } = useLocation();
  const queue = hash === '#bills' ? 'Pending vendor bills' : hash === '#orders' ? 'Pending purchase orders' : null;
  const shown = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return requests.filter((r) => {
      if (hash === '#bills' && r.bill_status !== 'pending') return false;
      if (hash === '#orders' && r.status !== 'pending') return false;
      return !q || [r.sales_order, r.po_number, r.vendor_name, r.poc_name, r.product_name, r.odoo_purchase_order_name]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [requests, listSearch, hash]);

  const createRequest = useMutation({
    mutationFn: () => purchaseOrderAPI.create({
      vendor_id: vendor!.id,
      sales_order: salesOrder.trim(),
      poc_name: pocName.trim(),
      service_type: serviceType,
      quantity: Number(quantity),
      unit_price: Number(unitPrice),
    }),
    onSuccess: () => {
      refreshRequests();
      setVendor(null);
      setVendorSearch('');
      setSubmittedSearch('');
      setSalesOrder('');
      setPocName('');
      setQuantity('');
      setUnitPrice('');
      toast.success('Sent. A manager needs to approve it.');
    },
    onError: (error) => toast.error(errorDetail(error, 'The request was not sent. Check the details and try again.')),
  });

  const approveRequest = useMutation({
    mutationFn: (id: number) => purchaseOrderAPI.approve(id),
    onSuccess: (request) => {
      refreshRequests();
      toast.success(`Purchase order ${request.odoo_purchase_order_name} approved`);
    },
    onError: (error) => toast.error(errorDetail(error, 'The purchase order was not approved. Try again, or ask the office team.')),
  });

  const requestBill = useMutation({
    mutationFn: (id: number) => purchaseOrderAPI.requestBill(id),
    onSuccess: () => {
      refreshRequests();
      toast.success('Bill request sent. A manager needs to approve it.');
    },
    onError: (error) => toast.error(errorDetail(error, 'The bill request was not sent. Try again.')),
  });

  const approveBill = useMutation({
    mutationFn: (id: number) => purchaseOrderAPI.approveBill(id),
    onSuccess: (request) => {
      refreshRequests();
      toast.success(`Bill ${request.odoo_vendor_bill_name} created`);
    },
    onError: (error) => toast.error(errorDetail(error, 'The bill was not created. Try again, or ask the office team.')),
  });

  const rejectRequest = useMutation({
    mutationFn: ({ kind, id, reason }: { kind: 'order' | 'bill'; id: number; reason: string }) =>
      kind === 'bill' ? purchaseOrderAPI.rejectBill(id, reason) : purchaseOrderAPI.reject(id, reason),
    onSuccess: () => {
      refreshRequests();
      setRejecting(null);
      setRejectReason('');
      toast.success('Rejected');
    },
    onError: (error) => toast.error(errorDetail(error, 'The request was not rejected. Try again.')),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!vendor) return toast.error('Search for the vendor and tap their name in the list.');
    if (!salesOrder.trim() || !pocName.trim()) return toast.error('Fill in the sales order number and contact name.');
    if (!(Number(quantity) > 0) || !(Number(unitPrice) > 0)) {
      return toast.error('Area and price must be more than zero.');
    }
    createRequest.mutate();
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <PageHeader
        title={queue ?? 'Purchase orders'}
        actions={queue && <Button asChild variant="outline"><Link to="/dashboard/purchase-orders">All requests</Link></Button>}
        description={queue ? undefined : 'Ask to pay an installation vendor (purchase order, PO). A manager approves each request.'}
      />

      {!queue && <Card>
        <CardHeader><CardTitle>Ask for a new purchase order</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={submit} className="grid gap-5 md:grid-cols-2">
            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="vendor-search">Vendor</Label>
              <div className="flex gap-2">
                <Input
                  id="vendor-search"
                  value={vendorSearch}
                  onChange={(event) => {
                    setVendorSearch(event.target.value);
                    setVendor(null);
                  }}
                  placeholder="Type the vendor name, then press the search button"
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={vendorSearch.trim().length < 2 || isSearching}
                  onClick={() => setSubmittedSearch(vendorSearch.trim())}
                >
                  {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  <span className="sr-only">Search vendors</span>
                </Button>
              </div>
              {submittedSearch && !vendor && (
                <div className="max-h-44 overflow-y-auto rounded-md border">
                  {vendors.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="block w-full border-b px-3 py-2 text-left text-sm last:border-0 hover:bg-muted/90"
                      onClick={() => {
                        setVendor(item);
                        setVendorSearch(item.name);
                      }}
                    >
                      {item.name}
                    </button>
                  ))}
                  {!isSearching && vendors.length === 0 && <p className="p-3 text-sm text-muted-foreground">No vendor found. Check the spelling and search again.</p>}
                </div>
              )}
              {vendor && <p className="text-sm text-success">Vendor chosen: {vendor.name}</p>}
            </div>

            <div className="space-y-2">
              <Label htmlFor="sales-order">Sales order (SO) number</Label>
              <Input id="sales-order" value={salesOrder} onChange={(e) => setSalesOrder(e.target.value)} placeholder="Sales order number" maxLength={100} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="poc-name">Site contact name</Label>
              <Input id="poc-name" value={pocName} onChange={(e) => setPocName(e.target.value)} placeholder="Who to call at the site" maxLength={255} required />
            </div>
            <div className="space-y-2">
              <Label>Type of installation</Label>
              <Select value={serviceType} onValueChange={(value) => setServiceType(value as 'b2b' | 'b2c')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="b2b">Business customer installation</SelectItem>
                  <SelectItem value="b2c">Home customer installation</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="quantity">Area (sq ft)</Label>
              <Input id="quantity" type="number" min="0.01" step="0.01" value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="unit-price">Price per sq ft</Label>
              <Input id="unit-price" type="number" min="0.01" step="0.01" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} required />
            </div>
            <div className="flex items-end justify-between gap-3">
              <p className="text-sm text-muted-foreground">Total: <span className="font-mono tabular-nums">₹{((Number(quantity) || 0) * (Number(unitPrice) || 0)).toFixed(2)}</span></p>
              <Button type="submit" disabled={createRequest.isPending}>
                {createRequest.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShoppingCart className="mr-2 h-4 w-4" />}
                Send for approval
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>}

      <Card>
        <CardHeader>{!queue && <CardTitle>{(currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops) ? 'All requests' : 'My requests'}</CardTitle>}
          <div className="relative mt-2 w-full sm:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={listSearch} onChange={(e) => setListSearch(e.target.value)} placeholder="Search by job, vendor or PO number" aria-label="Search requests" className="pl-9" />
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {isError && (
            <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
              <span>{requests.length ? 'The list could not be updated. You are seeing the last list that loaded.' : 'Requests could not be loaded. Check your connection, then try again.'}</span>
              <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
            </div>
          )}
          {isLoading ? <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading requests" /> : isError && !requests.length ? null : shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">{listSearch.trim() ? 'No requests match your search. Check the spelling or clear the search.' : queue ? 'Nothing waiting for approval.' : 'No requests yet. Use the form above to ask for one.'}</p>
          ) : shown.map((request) => (
            <article key={request.id} className="flex flex-col gap-3 rounded-md border p-4 lg:flex-row lg:items-center">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">{request.product_name}</p>
                  <Badge variant={request.status === 'approved' ? 'default' : request.status === 'rejected' ? 'destructive' : 'secondary'}>{request.status === 'approved' ? 'Approved' : request.status === 'rejected' ? 'Rejected' : 'Waiting for approval'}</Badge>
                </div>
                <p className="text-sm text-muted-foreground">PO number: <span className="font-mono tabular-nums">{request.po_number || '-'}</span> · Sales order: <span className="font-mono tabular-nums">{request.sales_order || '-'}</span> · Contact: {request.poc_name || '-'}</p>
                <p className="text-sm text-muted-foreground">{request.vendor_name} · <span className="font-mono tabular-nums">{request.quantity}</span> sq ft × <span className="font-mono tabular-nums">₹{request.unit_price}</span> = <span className="font-mono tabular-nums">₹{(request.quantity * request.unit_price).toFixed(2)}</span></p>
                <p className="text-xs text-muted-foreground">Requested by {request.requested_by_email || 'admin'} on {new Date(request.requested_at).toLocaleString()}</p>
                {request.status === 'rejected' && (
                  <p className="mt-1 text-sm text-destructive">
                    Rejected{request.rejected_by_email ? ` by ${request.rejected_by_email}` : ''}. Reason: {request.reject_reason}
                  </p>
                )}
                {request.odoo_purchase_order_name && (
                  <p className="mt-1 text-sm text-success">
                    Purchase order: <span className="font-mono tabular-nums">{request.odoo_purchase_order_name}</span>
                    {request.odoo_purchase_order_state ? ` · ${plain(ODOO_ORDER_STATE, request.odoo_purchase_order_state)}` : ''}
                    {request.odoo_invoice_status ? ` · ${plain(ODOO_INVOICE_STATUS, request.odoo_invoice_status)}` : ''}
                  </p>
                )}
                {request.bill_status !== 'not_requested' && (
                  <p className="mt-1 text-sm text-muted-foreground">
                    Bill request: {request.bill_status === 'pending' ? 'waiting for approval' : request.bill_status === 'approved' ? 'approved' : 'rejected'}
                    {request.bill_requested_by_email ? ` by ${request.bill_requested_by_email}` : ''}
                  </p>
                )}
                {request.bill_status === 'rejected' && (
                  <p className="mt-1 text-sm text-destructive">
                    Bill rejected{request.bill_rejected_by_email ? ` by ${request.bill_rejected_by_email}` : ''}. Reason: {request.bill_reject_reason}
                  </p>
                )}
                {request.odoo_vendor_bill_name && (
                  <p className="mt-1 text-sm text-success">
                    Vendor bill: <span className="font-mono tabular-nums">{request.odoo_vendor_bill_name}</span>
                    {request.odoo_vendor_bill_state ? ` · ${plain(ODOO_BILL_STATE, request.odoo_vendor_bill_state)}` : ''}
                  </p>
                )}
                {request.odoo_sync_error && <p className="mt-1 text-sm text-destructive">Last problem: {sanitizeErrorText(request.odoo_sync_error)}</p>}
                {request.bill_sync_error && <p className="mt-1 text-sm text-destructive">Last bill problem: {sanitizeErrorText(request.bill_sync_error)}</p>}
                {request.odoo_status_error && <p className="mt-1 text-sm text-destructive">Billing status could not be checked: {sanitizeErrorText(request.odoo_status_error)}</p>}
              </div>
              <div className="flex flex-col items-start gap-2 lg:items-end">
                {(currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops) && request.status === 'pending' && (
                  <Button onClick={() => setConfirm({ kind: 'order', id: request.id })} disabled={approveRequest.isPending}>
                    <CheckCircle2 className="mr-2 h-4 w-4" /> Approve purchase order
                  </Button>
                )}
                {(currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops) && request.status === 'pending' && (
                  <Button variant="outline" onClick={() => setRejecting({ kind: 'order', id: request.id })} disabled={rejectRequest.isPending}>
                    <XCircle className="mr-2 h-4 w-4" /> Reject purchase order
                  </Button>
                )}
                {request.status === 'approved'
                  && request.bill_status === 'not_requested'
                  && !request.odoo_vendor_bill_id
                  && ['purchase', 'done'].includes(request.odoo_purchase_order_state || '')
                  && request.odoo_invoice_status === 'to invoice' && (
                    <Button variant="outline" onClick={() => requestBill.mutate(request.id)} disabled={requestBill.isPending}>
                      Ask for the vendor bill
                    </Button>
                  )}
                {request.bill_status === 'pending' && (currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops) && (
                  <Button onClick={() => setConfirm({ kind: 'bill', id: request.id })} disabled={approveBill.isPending}>
                    <CheckCircle2 className="mr-2 h-4 w-4" /> Approve bill
                  </Button>
                )}
                {request.bill_status === 'pending' && (currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops) && (
                  <Button variant="outline" onClick={() => setRejecting({ kind: 'bill', id: request.id })} disabled={rejectRequest.isPending}>
                    <XCircle className="mr-2 h-4 w-4" /> Reject bill
                  </Button>
                )}
                {request.bill_status === 'pending' && !(currentUser?.is_superadmin || currentUser?.is_dev || currentUser?.is_city_ops) && (
                  <p className="text-xs text-muted-foreground">Waiting for a manager to approve the bill</p>
                )}
                {request.status === 'approved'
                  && request.bill_status === 'not_requested'
                  && request.odoo_purchase_order_state === 'draft' && (
                    <p className="max-w-56 text-right text-xs text-muted-foreground">Confirm this purchase order in Odoo before asking for its bill.</p>
                  )}
              </div>
            </article>
          ))}
        </CardContent>
      </Card>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.kind === 'bill' ? 'Approve this bill?' : 'Approve this purchase order?'}</AlertDialogTitle>
            <AlertDialogDescription>
              This creates the record in Odoo, the company accounting system. You cannot undo it from here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (confirm) (confirm.kind === 'bill' ? approveBill : approveRequest).mutate(confirm.id);
              setConfirm(null);
            }}>Yes, approve</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={rejecting !== null} onOpenChange={(open) => { if (!open) { setRejecting(null); setRejectReason(''); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{rejecting?.kind === 'bill' ? 'Reject this bill request?' : 'Reject this purchase order request?'}</AlertDialogTitle>
            <AlertDialogDescription>
              Nothing is created in Odoo. The person who asked will see your reason.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reject-reason">Reason for rejecting</Label>
            <Textarea id="reject-reason" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} maxLength={500} placeholder="For example: wrong vendor or wrong price" />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction
              disabled={rejectReason.trim().length < 3 || rejectRequest.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (rejecting) rejectRequest.mutate({ ...rejecting, reason: rejectReason.trim() });
              }}
            >
              {rejectRequest.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Yes, reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
