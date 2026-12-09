
import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { bomAPI, type SODetail } from '@/api/bom';
import { StatusBadge, type Status } from '@/components/StatusBadge';
import { PageHeader } from '@/components/PageHeader';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    CardDescription,
} from "@/components/ui/card";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from "@/components/ui/dialog";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Download, Loader2, RefreshCw, Box, Eye, Search } from 'lucide-react';
import { toast } from "sonner";
import { getApiErrorMessage, sanitizeErrorText } from "@/lib/apiError";

const BOMHistory: React.FC = () => {
    const queryClient = useQueryClient();
    const [selectedSO, setSelectedSO] = useState<SODetail | null>(null);
    const [isDetailsOpen, setIsDetailsOpen] = useState(false);
    const [downloadingId, setDownloadingId] = useState<number | null>(null);
    const [search, setSearch] = useState('');
    const [confirmStatus, setConfirmStatus] = useState<'pending' | 'completed' | null>(null);

    const handleDownload = async (soId: number, salesOrder: string) => {
        setDownloadingId(soId);
        try {
            await bomAPI.downloadRepairOrder(soId, salesOrder);
        } catch {
            toast.error('The order file did not download. Check your connection and press Download again.');
        } finally {
            setDownloadingId(null);
        }
    };

    const { data: history, isLoading, isError, refetch } = useQuery({
        queryKey: ['bom-history'],
        queryFn: () => bomAPI.getHistory(100, 0),
    });

    const visible = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return history;
        return history?.filter((item) =>
            [item.sales_order, item.odoo_repair_order_name, item.repair_reference, item.customer_name, item.project_name, item.sr_poc]
                .some((v) => v?.toLowerCase().includes(q)),
        );
    }, [history, search]);

    const refreshStatesMutation = useMutation({
        mutationFn: () => bomAPI.refreshHistory(100, 0),
        onSuccess: (updated) => {
            queryClient.setQueryData(['bom-history'], updated);
            setSelectedSO((selected) => updated.find((item) => item.id === selected?.id) ?? selected);
            toast.success('Order statuses are up to date');
        },
        onError: (error: unknown) => {
            toast.error(getApiErrorMessage(error, 'Could not check for new statuses. Try again in a minute.'));
        },
    });

    const updateStatusMutation = useMutation({
        mutationFn: ({ id, status }: { id: number; status: 'pending' | 'completed' }) =>
            bomAPI.updateStatus(id, status),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['bom-history'] });
            toast.success("Order updated");
            setIsDetailsOpen(false);
        },
        onError: (error: unknown) => {
            toast.error(getApiErrorMessage(error, "The order was not changed. Try again."));
        }
    });

    const retrySyncMutation = useMutation({
        mutationFn: (id: number) => bomAPI.retrySync(id),
        onSuccess: (updated) => {
            queryClient.invalidateQueries({ queryKey: ['bom-history'] });
            setSelectedSO(updated);
            toast.success('Order sent again');
        },
        onError: (error: unknown) => {
            toast.error(getApiErrorMessage(error, 'The order still did not go through. Try again later or ask the office team.'));
        },
    });

    const handleStatusUpdate = (status: 'pending' | 'completed') => {
        if (selectedSO) {
            updateStatusMutation.mutate({ id: selectedSO.id, status });
        }
    };

    const getStatusVariant = (status: string): Status => {
        switch (status) {
            case 'pending': return 'warning';
            case 'completed': return 'success';
            default: return 'neutral';
        }
    };

    const statusLabel = (item: SODetail) => {
        if (item.odoo_sync_status === 'failed') return 'Not sent to the office system';
        const raw = item.odoo_repair_order_state || item.status;
        const labels: Record<string, string> = { pending: 'Waiting', completed: 'Done', draft: 'New', done: 'Done', cancel: 'Cancelled' };
        return labels[raw] || raw.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
    };

    const formatDateOnly = (dateString?: string) => {
        if (!dateString) return 'N/A';

        if (/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
            const [year, month, day] = dateString.split('-').map(Number);
            return new Date(year, month - 1, day).toLocaleDateString();
        }

        return new Date(dateString).toLocaleDateString();
    };

    const emptyText = search.trim()
        ? 'No orders match your search. Check the spelling or clear the search.'
        : 'No material orders yet. Orders you send from Order materials appear here.';

    const getRepairOrderName = (item: SODetail) =>
        item.odoo_repair_order_name || item.repair_reference || item.sales_order;

    return (
        <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-5 sm:gap-6 lg:gap-8">
            <PageHeader
                title="Past material orders"
                description="Materials ordered for jobs. Search by job or customer."
                actions={
                    <Button
                        variant="outline"
                        onClick={() => refreshStatesMutation.mutate()}
                        disabled={isLoading || refreshStatesMutation.isPending}
                    >
                        <RefreshCw className={`size-4 ${refreshStatesMutation.isPending ? 'animate-spin' : ''}`} />
                        Check for new statuses
                    </Button>
                }
            />

            <Card>
                <CardHeader>
                    <CardTitle>All past material orders</CardTitle>
                    <CardDescription>
                        {history ? `Showing ${visible?.length ?? 0} of ${history.length}` : 'Newest first'}
                    </CardDescription>
                    <div className="relative mt-2 w-full sm:max-w-sm">
                        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Search by job, customer or order number"
                            aria-label="Search material orders"
                            className="pl-9"
                        />
                    </div>
                </CardHeader>
                <CardContent>
                    {isError && (
                        <div role="alert" className="mb-4 flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between">
                            <span>
                                {history ? 'The list could not be updated, so you are seeing the last list that loaded.' : 'The orders could not be loaded. Check your connection, then try again.'}
                            </span>
                            <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
                        </div>
                    )}
                    <div className="rounded-md border md:hidden">
                        {isLoading ? (
                            <div className="flex h-24 items-center justify-center">
                                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                            </div>
                        ) : !visible?.length ? (
                            <div className="p-8 text-center text-muted-foreground">{emptyText}</div>
                        ) : (
                            <div className="divide-y">
                                {visible.map((item) => (
                                    <BOMMobileCard
                                        key={item.id}
                                        item={item}
                                        downloadingId={downloadingId}
                                        getStatusVariant={getStatusVariant}
                                        statusLabel={statusLabel(item)}
                                        onDownload={handleDownload}
                                        onDetails={() => {
                                            setSelectedSO(item);
                                            setIsDetailsOpen(true);
                                        }}
                                    />
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="hidden rounded-md border md:block md:overflow-x-auto">
                        <Table>
                            <TableHeader className="bg-muted/60">
                                <TableRow>
                                    <TableHead>Order</TableHead>
                                    <TableHead>Customer / job</TableHead>
                                    <TableHead>Site contact</TableHead>
                                    <TableHead>Date</TableHead>
                                    <TableHead className="text-right">Items</TableHead>
                                    <TableHead>Status</TableHead>
                                    <TableHead className="text-right">Open</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {isLoading ? (
                                    <TableRow>
                                        <TableCell colSpan={7} className="text-center h-24">
                                            <div className="flex justify-center items-center">
                                                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                                            </div>
                                        </TableCell>
                                    </TableRow>
                                ) : !visible?.length ? (
                                    <TableRow>
                                        <TableCell colSpan={7} className="text-center h-24 text-muted-foreground">
                                            {emptyText}
                                        </TableCell>
                                    </TableRow>
                                ) : (
                                    visible.map((item) => (
                                        <TableRow key={item.id}>
                                            <TableCell className="font-mono font-medium tabular-nums">
                                                <div>{getRepairOrderName(item)}</div>
                                                {getRepairOrderName(item) !== item.sales_order && (
                                                    <div className="text-xs font-normal text-muted-foreground">Sales order: {item.sales_order}</div>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                <div>{item.customer_name || '-'}</div>
                                                {item.project_name && <div className="text-xs text-muted-foreground">{item.project_name}</div>}
                                            </TableCell>
                                            <TableCell>{item.sr_poc || '-'}</TableCell>
                                            <TableCell>{new Date(item.created_date).toLocaleDateString()}</TableCell>
                                            <TableCell className="text-right">
                                                <Badge variant="outline" className="gap-1 font-mono tabular-nums">
                                                    <Box className="h-3 w-3" />
                                                    {item.site_requisites.length}
                                                </Badge>
                                            </TableCell>
                                            <TableCell>
                                                <StatusBadge status={item.odoo_sync_status === 'failed' ? 'danger' : getStatusVariant(item.odoo_repair_order_state || item.status)}>
                                                    {statusLabel(item)}
                                                </StatusBadge>
                                            </TableCell>
                                            <TableCell className="text-right">
                                                <div className="flex items-center justify-end gap-2">
                                                    <Button
                                                        variant="outline"
                                                        size="sm"
                                                        disabled={downloadingId === item.id}
                                                        onClick={() => handleDownload(item.id, item.sales_order)}
                                                    >
                                                        {downloadingId === item.id ? (
                                                            <Loader2 className="h-4 w-4 animate-spin" />
                                                        ) : (
                                                            <Download className="h-4 w-4 mr-2" />
                                                        )}
                                                        Download
                                                    </Button>
                                                    <Button
                                                        variant="ghost"
                                                        size="sm"
                                                        onClick={() => {
                                                            setSelectedSO(item);
                                                            setIsDetailsOpen(true);
                                                        }}
                                                    >
                                                        <Eye className="h-4 w-4 mr-2" />
                                                        View
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ))
                                )}
                            </TableBody>
                        </Table>
                    </div>
                </CardContent>
            </Card>

            {/* Details Modal */}
            <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
                <DialogContent className="flex max-h-[calc(100svh-1rem)] flex-col p-0 sm:max-w-3xl">
                    <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                    <DialogHeader>
                        <DialogTitle>Order {selectedSO ? getRepairOrderName(selectedSO) : ''}</DialogTitle>
                        <DialogDescription>
                            See what was ordered. Mark the order as done when everything has arrived.
                        </DialogDescription>
                    </DialogHeader>

                    {selectedSO && (
                        <div className="flex flex-col gap-6 py-4">
                            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 text-sm">
                                <div>
                                    <span className="text-muted-foreground">Customer</span>
                                    <p className="font-medium">{selectedSO.customer_name || 'N/A'}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Site contact</span>
                                    <p className="font-medium">{selectedSO.sr_poc || 'N/A'}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Status</span>
                                    <p><StatusBadge status={selectedSO.odoo_sync_status === 'failed' ? 'danger' : getStatusVariant(selectedSO.odoo_repair_order_state || selectedSO.status)}>{statusLabel(selectedSO)}</StatusBadge></p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Sent on</span>
                                    <p>{new Date(selectedSO.created_date).toLocaleString()}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Needed by</span>
                                    <p className="font-medium">{formatDateOnly(selectedSO.expected_delivery)}</p>
                                </div>
                                <div>
                                    <span className="text-muted-foreground">Delivery address</span>
                                    <p className="font-medium">{selectedSO.delivery_address || 'N/A'}</p>
                                </div>
                                <details className="md:col-span-2 xl:col-span-3">
                                    <summary className="cursor-pointer text-muted-foreground">More details</summary>
                                    <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                                        <div>
                                            <span className="text-muted-foreground">Order number</span>
                                            <p className="font-mono font-medium tabular-nums">{getRepairOrderName(selectedSO) || 'N/A'}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">Sales order (SO)</span>
                                            <p className="font-mono font-medium tabular-nums">{selectedSO.sales_order}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">Project</span>
                                            <p className="font-medium">{selectedSO.project_name || 'N/A'}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">Contact on the sales order</span>
                                            <p className="font-medium">{selectedSO.so_poc || 'N/A'}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">Sales order status</span>
                                            <p className="font-medium">{selectedSO.so_status || 'N/A'}</p>
                                        </div>
                                        <div>
                                            <span className="text-muted-foreground">Delivery order (DO) number</span>
                                            <p className="font-mono font-medium tabular-nums">{selectedSO.do_number || 'N/A'}</p>
                                        </div>
                                    </div>
                                </details>
                            </div>

                            {selectedSO.odoo_sync_error && (
                                <div className="rounded-md border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
                                    <p className="font-semibold">This order did not reach the office system</p>
                                    <p className="mt-1 break-words">{sanitizeErrorText(selectedSO.odoo_sync_error)} Press the button to send it again.</p>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="mt-3 gap-2"
                                        disabled={retrySyncMutation.isPending}
                                        onClick={() => retrySyncMutation.mutate(selectedSO.id)}
                                    >
                                        <RefreshCw className={`h-4 w-4 ${retrySyncMutation.isPending ? 'animate-spin' : ''}`} />
                                        Send again
                                    </Button>
                                </div>
                            )}

                            <div className="rounded-md border md:hidden">
                                <div className="divide-y">
                                    {selectedSO.site_requisites.map((req) => (
                                        <article key={req.id} className="p-4">
                                            <div className="flex items-start justify-between gap-3">
                                                <h4 className="min-w-0 break-words text-sm font-semibold">{req.product_name}</h4>
                                                <Badge variant="outline" className="shrink-0">How many: <span className="font-mono tabular-nums">{req.quantity}</span></Badge>
                                            </div>
                                            <div className="mt-3 grid grid-cols-1 gap-2 text-sm">
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">What is wrong</p>
                                                    <p>{req.component_status || '-'}</p>
                                                </div>
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Who is responsible</p>
                                                    {req.responsible_department ? (
                                                        <Badge variant="outline" className="capitalize">{req.responsible_department}</Badge>
                                                    ) : (
                                                        <p>-</p>
                                                    )}
                                                </div>
                                                <div>
                                                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Notes</p>
                                                    <p className="break-words text-muted-foreground">{req.issue_description || '-'}</p>
                                                </div>
                                            </div>
                                        </article>
                                    ))}
                                </div>
                            </div>

                            <div className="hidden rounded-md border md:block md:overflow-x-auto">
                                <Table>
                                    <TableHeader className="bg-muted/60">
                                        <TableRow>
                                            <TableHead>Item</TableHead>
                                            <TableHead className="text-right">How many</TableHead>
                                            <TableHead>What is wrong</TableHead>
                                            <TableHead>Who is responsible</TableHead>
                                            <TableHead>Notes</TableHead>
                                        </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                        {selectedSO.site_requisites.map((req) => (
                                            <TableRow key={req.id}>
                                                <TableCell className="font-medium">{req.product_name}</TableCell>
                                                <TableCell className="text-right font-mono tabular-nums">{req.quantity}</TableCell>
                                                <TableCell>{req.component_status || '-'}</TableCell>
                                                <TableCell>
                                                    {req.responsible_department ? (
                                                        <Badge variant="outline" className="capitalize">
                                                            {req.responsible_department}
                                                        </Badge>
                                                    ) : '-'}
                                                </TableCell>
                                                <TableCell className="text-muted-foreground text-sm">
                                                    {req.issue_description || '-'}
                                                </TableCell>
                                            </TableRow>
                                        ))}
                                    </TableBody>
                                </Table>
                            </div>

                            <div className="flex flex-col sm:flex-row sm:items-center gap-4 bg-muted/50 p-4 rounded-lg">
                                <span className="font-medium text-sm">
                                    {selectedSO.status === 'completed' ? 'This order is marked done.' : 'Is this order done?'}
                                </span>
                                <Button
                                    variant="outline"
                                    disabled={updateStatusMutation.isPending}
                                    onClick={() => setConfirmStatus(selectedSO.status === 'completed' ? 'pending' : 'completed')}
                                >
                                    {selectedSO.status === 'completed' ? 'Reopen order' : 'Mark as done'}
                                </Button>
                                {updateStatusMutation.isPending && (
                                    <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                                )}
                            </div>
                        </div>
                    )}

                    </div>
                    <DialogFooter className="gap-2 border-t p-4 sm:p-6">
                        <Button
                            variant="outline"
                            className="w-full sm:w-auto"
                            disabled={downloadingId === selectedSO?.id}
                            onClick={() => selectedSO && handleDownload(selectedSO.id, selectedSO.sales_order)}
                        >
                            {downloadingId === selectedSO?.id ? (
                                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                            ) : (
                                <Download className="h-4 w-4 mr-2" />
                            )}
                            Download order file
                        </Button>
                        <Button variant="outline" className="w-full sm:w-auto" onClick={() => setIsDetailsOpen(false)}>Close</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <AlertDialog open={confirmStatus !== null} onOpenChange={(open) => !open && setConfirmStatus(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {confirmStatus === 'completed' ? 'Mark this order as done?' : 'Reopen this order?'}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {confirmStatus === 'completed'
                                ? 'Do this only when all the materials have arrived. You can reopen it later.'
                                : 'The order will go back to waiting.'}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Not yet</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={() => {
                                if (confirmStatus) handleStatusUpdate(confirmStatus);
                                setConfirmStatus(null);
                            }}
                        >
                            Yes, {confirmStatus === 'completed' ? 'mark as done' : 'reopen'}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
};

const BOMMobileCard: React.FC<{
    item: SODetail;
    downloadingId: number | null;
    getStatusVariant: (status: string) => Status;
    statusLabel: string;
    onDownload: (soId: number, salesOrder: string) => void;
    onDetails: () => void;
}> = ({ item, downloadingId, getStatusVariant, statusLabel, onDownload, onDetails }) => (
    <article className="p-4">
        <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
                <h3 className="truncate font-mono text-sm font-semibold tabular-nums">{item.odoo_repair_order_name || item.repair_reference || item.sales_order}</h3>
                {(item.odoo_repair_order_name || item.repair_reference) && (
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">Sales order: <span className="font-mono tabular-nums">{item.sales_order}</span></p>
                )}
                {(item.customer_name || item.project_name) && (
                    <p className="mt-1 truncate text-xs font-medium">{[item.customer_name, item.project_name].filter(Boolean).join(' · ')}</p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                    {new Date(item.created_date).toLocaleDateString()} · {item.sr_poc || 'No site contact'}
                </p>
            </div>
            <StatusBadge status={item.odoo_sync_status === 'failed' ? 'danger' : getStatusVariant(item.odoo_repair_order_state || item.status)} className="shrink-0">
                {statusLabel}
            </StatusBadge>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
            <div>
                <p className="text-muted-foreground">Items</p>
                <p className="mt-0.5 font-mono font-medium tabular-nums">{item.site_requisites.length}</p>
            </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
            <Button
                variant="outline"
                size="sm"
                disabled={downloadingId === item.id}
                onClick={() => onDownload(item.id, item.sales_order)}
            >
                {downloadingId === item.id ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                    <Download className="mr-2 h-4 w-4" />
                )}
                Download
            </Button>
            <Button variant="ghost" size="sm" onClick={onDetails}>
                <Eye className="mr-2 h-4 w-4" />
                View
            </Button>
        </div>
    </article>
);

export default BOMHistory;
