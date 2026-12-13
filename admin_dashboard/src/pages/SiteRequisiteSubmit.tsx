import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Send, CheckCircle, AlertCircle, Loader2, Building2, FolderOpen, MapPin, UserCircle2, BadgeCheck } from 'lucide-react';
import { bomAPI } from '@/api/bom';
import { useRequisite } from '@/context/RequisiteContext';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { getApiErrorMessage } from '@/lib/apiError';

const SiteRequisiteSubmit: React.FC = () => {
    const navigate = useNavigate();
    const { state, clear, setSODetails } = useRequisite();
    const { bucket, salesOrder, cabinetPosition, soDetails } = state;

    const [srPoc, setSrPoc] = useState('');
    const [expectedDelivery, setExpectedDelivery] = useState('');
    const [doNumber, setDoNumber] = useState('');
    const [loading, setLoading] = useState(false);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [detailsError, setDetailsError] = useState('');
    const [error, setError] = useState('');
    const [pocError, setPocError] = useState('');
    const [success, setSuccess] = useState(false);
    // One key per send attempt: a double click or a retry after a failed send reuses it, so
    // the server returns the first order. Edited items start a new attempt.
    const requestId = useRef<string | null>(null);
    useEffect(() => {
        requestId.current = null;
    }, [bucket, salesOrder, cabinetPosition, srPoc, expectedDelivery, doNumber]);

    const formatOrderState = (value?: string) => {
        const normalized = (value || '').trim().toLowerCase();
        if (!normalized) return '';
        const labels: Record<string, string> = {
            draft: 'Quotation',
            sent: 'Quotation Sent',
            sale: 'Confirmed',
            done: 'Locked',
            cancel: 'Cancelled',
        };
        return labels[normalized] || normalized.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
    };

    const fetchSODetails = useCallback(async () => {
        if (!salesOrder) return null;

        setDetailsLoading(true);
        setDetailsError('');

        try {
            const details = await bomAPI.lookupSO(salesOrder);
            setSODetails(details);
            return details;
        } catch (err: unknown) {
            const msg = getApiErrorMessage(err, 'Customer details could not be loaded.');
            setDetailsError(msg);
            return null;
        } finally {
            setDetailsLoading(false);
        }
    }, [salesOrder, setSODetails]);

    useEffect(() => {
        if (salesOrder && !soDetails) {
            void fetchSODetails();
        } else if (soDetails) {
            setDetailsError('');
        }
    }, [fetchSODetails, salesOrder, soDetails]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (bucket.length === 0) {
            setError('Your list is empty. Go back to step 1 and pick at least one item.');
            return;
        }

        if (!salesOrder || !cabinetPosition) {
            setError('The sales order is missing. Go back to step 1 and find the order again.');
            return;
        }

        const itemWithoutStatus = bucket.find((item) => !item.component_status?.trim());
        if (itemWithoutStatus) {
            setError(`Choose what is wrong with "${itemWithoutStatus.product_name}" (damaged or missing) in the list above.`);
            return;
        }

        if (!srPoc.trim()) {
            setPocError('Type the name of the site contact so the team knows who to call.');
            return;
        }

        setLoading(true);
        setError('');
        setPocError('');

        try {
            const resolvedDetails = await fetchSODetails();
            if (!resolvedDetails) {
                setError('Customer details could not be loaded. Press "Try again" and then send the order.');
                return;
            }

            requestId.current ??= crypto.randomUUID();
            // Built outside the call: RequisiteSubmitPayload (api/bom.ts) has no client_request_id yet.
            const payload = {
                sales_order: salesOrder,
                cabinet_position: cabinetPosition,
                sr_poc: srPoc || undefined,
                expected_delivery: expectedDelivery || undefined,
                do_number: doNumber || undefined,
                items: bucket,
                client_request_id: requestId.current,
            };
            await bomAPI.submitRequisite(payload);

            setSuccess(true);
            toast.success('Material order sent');

            setTimeout(() => {
                clear();
                navigate('/dashboard/bom');
            }, 2000);
        } catch (err: unknown) {
            const msg = getApiErrorMessage(err, 'The order was not sent. Your list is still here, so press Send material order to try again.');
            setError(msg);
            toast.error(msg);
        } finally {
            setLoading(false);
        }
    };

    if (success) {
        return (
            <div className="flex items-center justify-center p-6 min-h-[60vh]">
                <Card className="shadow-md p-2 max-w-md w-full text-center">
                    <CardContent className="pt-8 pb-4 px-6 flex flex-col items-center">
                        <div className="w-20 h-20 bg-success/10 rounded-full flex items-center justify-center mb-6">
                            <CheckCircle className="w-10 h-10 text-success" />
                        </div>
                        <h2 className="text-2xl font-bold text-foreground mb-3">Material order sent</h2>
                        <p className="text-muted-foreground mb-8">
                            Your order was received. Taking you to your material orders...
                        </p>
                        <Button onClick={() => { clear(); navigate('/dashboard/bom'); }} size="lg" className="w-full">
                            See material orders
                        </Button>
                    </CardContent>
                </Card>
            </div>
        );
    }

    return (
        <div className="mx-auto w-full max-w-4xl pb-8 sm:pb-10">
            <div className="mb-6 border-b pb-5 sm:mb-8 sm:pb-6">
                <h2 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-primary"><Send className="h-6 w-6" />Step 3 of 3: Send</h2>
                <p className="mt-1 text-sm text-muted-foreground">Check the details and send the material order. Nothing is sent until you press the button.</p>
            </div>

            {error && (
                <div className="mb-6 flex items-start gap-3 bg-destructive/10 border border-destructive/20 text-destructive p-4 rounded-md">
                    <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                    <div className="text-sm">
                        <p className="font-semibold mb-1">The order was not sent</p>
                        <p>{error}</p>
                    </div>
                </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2">
                    <Card>
                        <CardContent className="p-4 sm:p-6">
                            <h2 className="text-xl font-semibold mb-6">Order details</h2>
                            <form onSubmit={handleSubmit} className="space-y-5">
                                <div className="rounded-lg border bg-muted/30 p-4">
                                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                                        <div>
                                            <p className="text-sm font-semibold text-foreground">Customer details</p>
                                            <p className="text-xs text-muted-foreground mt-1">
                                                These are filled in automatically from the sales order.
                                            </p>
                                        </div>
                                        {detailsLoading ? (
                                            <div className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                                Loading...
                                            </div>
                                        ) : soDetails ? (
                                            <div className="text-xs font-semibold text-success">
                                                Loaded
                                            </div>
                                        ) : (
                                            <Button type="button" variant="outline" size="sm" onClick={() => void fetchSODetails()}>
                                                Try again
                                            </Button>
                                        )}
                                    </div>

                                    {detailsError ? (
                                        <div className="mt-4 flex items-start gap-3 rounded-md border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
                                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                            <div>
                                                <p className="font-semibold">Customer details are missing</p>
                                                <p className="mt-1">{detailsError}</p>
                                            </div>
                                        </div>
                                    ) : soDetails ? (
                                        <div className="mt-4 grid grid-cols-1 gap-4 text-sm md:grid-cols-2">
                                            <div className="flex items-start gap-3 rounded-lg border bg-muted/30 px-4 py-3">
                                                <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Customer</p>
                                                    <p className="font-medium text-foreground">{soDetails.customer_name || 'N/A'}</p>
                                                </div>
                                            </div>
                                            <div className="flex items-start gap-3 rounded-lg border bg-muted/30 px-4 py-3">
                                                <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Project</p>
                                                    <p className="font-medium text-foreground">{soDetails.project_name || 'N/A'}</p>
                                                </div>
                                            </div>
                                            <div className="flex items-start gap-3 rounded-lg border bg-muted/30 px-4 py-3">
                                                <UserCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Customer reference</p>
                                                    <p className="font-medium text-foreground">{soDetails.client_order_ref || 'N/A'}</p>
                                                </div>
                                            </div>
                                            <div className="flex items-start gap-3 rounded-lg border bg-muted/30 px-4 py-3">
                                                <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Order status</p>
                                                    <p className="font-medium text-foreground">{formatOrderState(soDetails.order_state) || 'N/A'}</p>
                                                </div>
                                            </div>
                                            <div className="flex items-start gap-3 rounded-lg border bg-muted/30 px-4 py-3 md:col-span-2">
                                                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary/70" />
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Delivery address</p>
                                                    <p className="font-medium text-foreground">
                                                        {[soDetails.address_line_1, soDetails.address_line_2, soDetails.city, soDetails.state, soDetails.pincode]
                                                            .filter(Boolean)
                                                            .join(', ') || 'N/A'}
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    ) : null}
                                </div>

                                <div className="space-y-2">
                                    <Label>Sales order (SO) <span className="text-destructive">*</span></Label>
                                    <Input value={salesOrder} disabled className="bg-muted opacity-70" />
                                </div>

                                <div className="space-y-2">
                                    <Label htmlFor="sr-poc">Site contact <span className="text-destructive">*</span></Label>
                                    <Input
                                        id="sr-poc"
                                        type="text"
                                        value={srPoc}
                                        onChange={(e) => { setSrPoc(e.target.value); setPocError(''); }}
                                        placeholder="Name or email of who to call at the site"
                                        aria-invalid={!!pocError}
                                    />
                                    {pocError && <p role="alert" className="text-xs text-destructive">{pocError}</p>}
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    <div className="space-y-2">
                                        <Label>Needed by (optional)</Label>
                                        <Input
                                            type="date"
                                            value={expectedDelivery}
                                            onChange={(e) => setExpectedDelivery(e.target.value)}
                                        />
                                    </div>
                                    <div className="space-y-2">
                                        <Label>Delivery order (DO) number (optional)</Label>
                                        <Input
                                            type="text"
                                            value={doNumber}
                                            onChange={(e) => setDoNumber(e.target.value)}
                                            placeholder="Only if you already have one"
                                        />
                                    </div>
                                </div>

                                <div className="border-t pt-4">
                                    <Button
                                        type="submit"
                                        disabled={loading || detailsLoading || bucket.length === 0 || !soDetails}
                                        size="lg"
                                        className="w-full"
                                    >
                                        {loading ? (
                                            <>
                                                <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                                                Sending...
                                            </>
                                        ) : (
                                            <>
                                                <Send className="w-4 h-4 mr-2" />
                                                Send material order
                                            </>
                                        )}
                                    </Button>
                                </div>
                            </form>
                        </CardContent>
                    </Card>
                </div>

                <div className="lg:col-span-1">
                    <Card className="lg:sticky lg:top-6">
                        <CardContent className="p-4 sm:p-6">
                            <h2 className="text-xl font-semibold mb-5">Your order</h2>
                            <div className="space-y-3 mb-6 bg-secondary/30 p-4 rounded-md border">
                                <div className="flex items-center justify-between gap-3 text-sm">
                                    <span className="text-muted-foreground">Items</span>
                                    <span className="font-mono text-lg font-semibold tabular-nums">{bucket.length}</span>
                                </div>
                                <div className="flex justify-between items-center text-sm pt-2 border-t">
                                    <span className="text-muted-foreground">Sales order</span>
                                    <span className="min-w-0 truncate font-mono font-medium tabular-nums">{salesOrder || 'N/A'}</span>
                                </div>
                            </div>

                            <div>
                                <h3 className="text-sm font-semibold mb-3">Items you are sending</h3>
                                <div className="max-h-[300px] overflow-y-auto space-y-2 pr-1">
                                    {bucket.map((item, index) => (
                                        <div key={item.product_name} className="text-xs bg-muted/40 p-3 rounded-md border">
                                            <div className="flex justify-between items-start mb-1 gap-2">
                                                <span className="font-medium break-words leading-tight">
                                                    {index + 1}. {item.product_name}
                                                </span>
                                                <div className="bg-background border px-1.5 py-0.5 rounded font-mono text-xs font-bold tabular-nums shrink-0">
                                                    x{item.quantity}
                                                </div>
                                            </div>
                                            {item.component_status && (
                                                <div className="text-xs text-muted-foreground">
                                                    Problem: <span className="text-foreground">{item.component_status}</span>
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </CardContent>
                    </Card>
                </div>
            </div>
        </div>
    );
};

export default SiteRequisiteSubmit;
