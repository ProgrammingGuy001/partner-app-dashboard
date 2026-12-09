import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, ShoppingCart, Building2, FolderOpen, MapPin, CircleAlert, UserCircle2, BadgeCheck } from 'lucide-react';
import { bomAPI, type BOMTreeNode as BOMTreeNodeType, type SOLookupDetails } from '@/api/bom';
import { useRequisite } from '@/context/RequisiteContext';
import BOMTreeNode from '@/components/BOMTreeNode';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/PageHeader';
import { getApiErrorMessage } from '@/lib/apiError';

const SiteRequisite: React.FC = () => {
    const navigate = useNavigate();
    const { state, setSO, addItem, removeItem } = useRequisite();

    const [salesOrderInput, setSalesOrderInput] = useState(state.salesOrder);
    const [searchInput, setSearchInput] = useState('');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [bomData, setBomData] = useState<BOMTreeNodeType[]>([]);
    const [soDetails, setSODetails] = useState<SOLookupDetails | null>(state.soDetails);
    const [detailsError, setDetailsError] = useState('');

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

    const loadItems = useCallback(async (so: string) => {
        const cab = 'ALL';

        setLoading(true);
        setError('');
        setSODetails(null);
        setDetailsError('');

        try {
            const [bomResult, detailsResult] = await Promise.allSettled([
                bomAPI.getBOMItems(so, cab),
                bomAPI.lookupSO(so),
            ]);

            if (bomResult.status === 'rejected') {
                throw bomResult.reason;
            }

            const resolvedDetails = detailsResult.status === 'fulfilled' ? detailsResult.value : null;
            setSO(so, cab, resolvedDetails);
            setBomData(bomResult.value);

            if (resolvedDetails) {
                setSODetails(resolvedDetails);
            } else if (detailsResult.status === 'rejected') {
                const msg = getApiErrorMessage(detailsResult.reason, 'Sales order details could not be fetched from Odoo.');
                setDetailsError(msg);
            }
        } catch (err: unknown) {
            const msg = getApiErrorMessage(err, 'Could not load the item list.');
            setError(`${msg} Check the sales order number and try again.`);
        } finally {
            setLoading(false);
        }
    }, [setSO]);

    const handleFetchBOM = (e: React.FormEvent) => {
        e.preventDefault();
        const so = salesOrderInput.trim();
        if (!so) {
            setError('Type a sales order number first.');
            return;
        }
        void loadItems(so);
    };

    // Coming back from the next step: reload the item list so the picked items stay visible.
    useEffect(() => {
        if (state.salesOrder && state.bucket.length > 0) void loadItems(state.salesOrder);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const filteredBomData = React.useMemo(() => {
        if (!searchInput.trim() || !bomData.length) return bomData;
        const searchLower = searchInput.toLowerCase();
        
        const filterTree = (nodes: BOMTreeNodeType[]): BOMTreeNodeType[] => {
            const result: BOMTreeNodeType[] = [];
            for (const node of nodes) {
                if (node.product_name.toLowerCase().includes(searchLower)) {
                    result.push(node);
                } else {
                    const filteredChildren = filterTree(node.children || []);
                    if (filteredChildren.length > 0) {
                        result.push({ ...node, children: filteredChildren });
                    }
                }
            }
            return result;
        };
        
        return filterTree(bomData);
    }, [bomData, searchInput]);

    const selectedProducts = React.useMemo(
        () => new Set(state.bucket.map((item) => item.product_name)),
        [state.bucket],
    );

    const handleToggleItem = (node: BOMTreeNodeType, selected: boolean) => {
        if (selected) {
            addItem({ product_name: node.product_name, quantity: 1 });
        } else {
            removeItem(node.product_name);
        }
    };

    return (
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 sm:gap-6">
            <PageHeader
                title="Order materials"
                description="Step 1 of 3: Pick items"
                actions={
                    <Button
                        type="button"
                        onClick={() => navigate('/dashboard/site-requisite/review')}
                        disabled={state.bucket.length === 0}
                        className="relative h-10 px-5"
                    >
                        <ShoppingCart className="size-4 mr-2" />
                        Next: check your list
                        {state.bucket.length > 0 && (
                            <Badge className="absolute -top-2 -right-2 h-5 w-5 flex items-center justify-center p-0 text-xs">
                                {state.bucket.length}
                            </Badge>
                        )}
                    </Button>
                }
            />

            <Card>
                <CardContent className="pt-6">
                    <form onSubmit={handleFetchBOM} className="flex flex-col items-stretch gap-4 sm:flex-row sm:items-end">
                        <div className="flex-1 w-full space-y-2">
                            <Label htmlFor="salesOrder">Sales order (SO) number</Label>
                            <Input
                                id="salesOrder"
                                placeholder="Type the sales order number"
                                value={salesOrderInput}
                                onChange={(e) => setSalesOrderInput(e.target.value)}
                                required
                            />
                        </div>
                        <Button type="submit" disabled={loading} className="h-10 px-6 w-full sm:w-auto">
                            <Search className="w-4 h-4 mr-2" />
                            {loading ? 'Finding items...' : 'Find items'}
                        </Button>
                    </form>

                    {error && (
                        <div className="mt-4 p-3 bg-destructive/10 border border-destructive/20 rounded-md text-sm text-destructive font-medium">
                            {error}
                        </div>
                    )}

                    {detailsError && (
                        <div className="mt-4 flex items-start gap-3 rounded-md border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
                            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                            <div>
                                <p className="font-semibold">Items found, but customer details are missing</p>
                                <p className="mt-1">{detailsError} Press Find items again. You need the customer details before you can send the order.</p>
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>

            {soDetails && (
                <Card>
                    <CardHeader className="bg-muted/30 border-b py-3 px-5">
                        <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                            Customer and order
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="pt-4 pb-4 px-5">
                        <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
                            {soDetails.customer_name && (
                                <div className="flex items-start gap-2">
                                    <Building2 className="w-4 h-4 text-primary/70 shrink-0 mt-0.5" />
                                    <div>
                                        <p className="text-xs text-muted-foreground uppercase tracking-wide">Customer</p>
                                        <p className="font-medium">{soDetails.customer_name}</p>
                                    </div>
                                </div>
                            )}
                            {soDetails.project_name && (
                                <div className="flex items-start gap-2">
                                    <FolderOpen className="w-4 h-4 text-primary/70 shrink-0 mt-0.5" />
                                    <div>
                                        <p className="text-xs text-muted-foreground uppercase tracking-wide">Project</p>
                                        <p className="font-medium">{soDetails.project_name}</p>
                                    </div>
                                </div>
                            )}
                            {soDetails.client_order_ref && (
                                <div className="flex items-start gap-2">
                                    <UserCircle2 className="w-4 h-4 text-primary/70 shrink-0 mt-0.5" />
                                    <div>
                                        <p className="text-xs text-muted-foreground uppercase tracking-wide">Contact on the order</p>
                                        <p className="font-medium">{soDetails.client_order_ref}</p>
                                    </div>
                                </div>
                            )}
                            {soDetails.order_state && (
                                <div className="flex items-start gap-2">
                                    <BadgeCheck className="w-4 h-4 text-primary/70 shrink-0 mt-0.5" />
                                    <div>
                                        <p className="text-xs text-muted-foreground uppercase tracking-wide">Order status</p>
                                        <p className="font-medium">{formatOrderState(soDetails.order_state)}</p>
                                    </div>
                                </div>
                            )}
                            {(soDetails.address_line_1 || soDetails.city) && (
                                <div className="flex items-start gap-2">
                                    <MapPin className="w-4 h-4 text-primary/70 shrink-0 mt-0.5" />
                                    <div>
                                        <p className="text-xs text-muted-foreground uppercase tracking-wide">Delivery address</p>
                                        <p className="font-medium">
                                            {[soDetails.address_line_1, soDetails.address_line_2, soDetails.city, soDetails.state, soDetails.pincode]
                                                .filter(Boolean).join(', ')}
                                        </p>
                                    </div>
                                </div>
                            )}
                        </div>
                    </CardContent>
                </Card>
            )}

            {bomData.length > 0 && (
                <Card className="mb-8">
                    <CardHeader className="bg-muted/30 border-b flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <CardTitle className="text-lg">Item list</CardTitle>
                            <p className="mt-1 text-xs text-muted-foreground">Tick every item you need to order. You can fill in the details on the next step.</p>
                        </div>
                        <div className="w-full sm:w-64">
                            <Input
                                placeholder="Search items..."
                                value={searchInput}
                                onChange={(e) => setSearchInput(e.target.value)}
                                className="h-9"
                            />
                        </div>
                    </CardHeader>
                    <CardContent className="pt-6">
                        <div className="space-y-2 overflow-x-hidden">
                            {filteredBomData.length > 0 ? (
                                filteredBomData.map((item, index) => (
                                    <BOMTreeNode
                                        key={`${item.product_name}-${index}`}
                                        node={item}
                                        selectedProducts={selectedProducts}
                                        onToggle={handleToggleItem}
                                    />
                                ))
                            ) : (
                                <div className="text-center py-6 text-muted-foreground text-sm">
                                    No items match your search. Try a shorter word.
                                </div>
                            )}
                        </div>
                    </CardContent>
                    {state.bucket.length > 0 && (
                        <div className="flex items-center justify-between gap-4 border-t bg-muted/20 px-5 py-4">
                            <p className="text-sm font-medium text-muted-foreground">
                                {state.bucket.length} item{state.bucket.length === 1 ? '' : 's'} picked
                            </p>
                            <Button type="button" onClick={() => navigate('/dashboard/site-requisite/review')}>
                                Next: check your list
                            </Button>
                        </div>
                    )}
                </Card>
            )}

        </div>
    );
};

export default SiteRequisite;
