import React, { useState } from 'react';
import { ChevronDown, ShoppingCart, Trash2, Edit2, X, Check } from 'lucide-react';
import { useRequisite, qtyMessage, statusMessage } from '@/context/RequisiteContext';
import type { BucketItem } from '@/api/bom';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from '@/components/ui/dialog';

const DEPARTMENTS = [
    { value: '', label: 'None' },
    { value: 'design', label: 'Design' },
    { value: 'engineering', label: 'Engineering' },
    { value: 'quality', label: 'Quality' },
    { value: 'sale', label: 'Sales' },
    { value: 'fulfillment', label: 'Fulfillment' },
    { value: 'other', label: 'Other' },
];

const FieldError: React.FC<{ id?: string; text: string }> = ({ id, text }) =>
    text ? <p id={id} role="alert" className="mt-1 text-xs text-destructive">{text}</p> : null;

const SiteRequisiteBucket: React.FC<{ confirmed?: boolean; showErrors?: boolean }> = ({ confirmed = false, showErrors = false }) => {
    const { state, removeItem, updateItem } = useRequisite();
    const { bucket, salesOrder, cabinetPosition } = state;

    const [editingItem, setEditingItem] = useState<string | null>(null);
    const [editForm, setEditForm] = useState<Partial<BucketItem>>({
        quantity: 1,
        responsible_department: '',
    });
    const [itemToRemove, setItemToRemove] = useState<string | null>(null);

    const handleEdit = (item: BucketItem) => {
        setEditingItem(item.product_name);
        setEditForm({
            quantity: item.quantity,
            responsible_department: item.responsible_department || '',
        });
    };

    const handleSaveEdit = (productName: string) => {
        if (qtyMessage(editForm.quantity)) return;
        updateItem(productName, {
            quantity: editForm.quantity,
            responsible_department: editForm.responsible_department || undefined,
        });
        setEditingItem(null);
    };

    const handleCancelEdit = () => {
        setEditingItem(null);
        setEditForm({ quantity: 1, responsible_department: '' });
    };

    return (
        <>
            <div className="mx-auto w-full max-w-6xl pb-8 sm:pb-10">
                <div className="mb-6 border-b pb-5 sm:mb-8 sm:pb-6">
                    <h2 className={`flex items-center gap-2 text-2xl font-bold tracking-tight ${confirmed ? 'text-muted-foreground' : 'text-primary'}`}>
                        {confirmed ? <Check className="h-6 w-6 text-success" /> : <ShoppingCart className="h-6 w-6" />}
                        {confirmed ? 'Step 2 of 3: List checked' : 'Step 2 of 3: Check your list'}
                    </h2>
                    {salesOrder && cabinetPosition && (
                        <p className="mt-2 inline-block max-w-full truncate rounded-full border bg-secondary/50 px-3 py-1 text-sm font-medium text-muted-foreground">
                            Sales order: <span className="font-mono text-foreground tabular-nums">{salesOrder}</span>
                        </p>
                    )}
                </div>

                {bucket.length > 0 && (
                    <Card className="overflow-hidden">
                        <div className="divide-y md:hidden">
                            {bucket.map((item, index) => (
                                <BucketMobileCard
                                    key={item.product_name}
                                    item={item}
                                    index={index}
                                    isEditing={editingItem === item.product_name}
                                    editForm={editForm}
                                    setEditForm={setEditForm}
                                    onEdit={() => handleEdit(item)}
                                    onSave={() => handleSaveEdit(item.product_name)}
                                    onCancel={handleCancelEdit}
                                    onRemove={() => setItemToRemove(item.product_name)}
                                    onUpdate={(updates) => updateItem(item.product_name, updates)}
                                    showErrors={showErrors}
                                />
                            ))}
                        </div>

                        <div className="hidden overflow-x-auto md:block">
                            <Table>
                                <TableHeader className="bg-secondary/40">
                                    <TableRow>
                                        <TableHead className="w-[50px]">#</TableHead>
                                        <TableHead className="min-w-[200px]">Item</TableHead>
                                        <TableHead className="w-[120px] text-right">How many</TableHead>
                                        <TableHead className="w-[180px]">What is wrong?</TableHead>
                                        <TableHead className="w-[140px]">Who is responsible</TableHead>
                                        <TableHead className="min-w-[200px]">Notes</TableHead>
                                        <TableHead className="text-right w-[140px]">Edit or remove</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {bucket.map((item, index) => (
                                        <TableRow
                                            key={item.product_name}
                                            className={editingItem === item.product_name ? 'bg-primary/5' : ''}
                                        >
                                            <TableCell className="font-mono text-muted-foreground tabular-nums">{index + 1}</TableCell>
                                            <TableCell className="font-medium">{item.product_name}</TableCell>
                                            <TableCell className="text-right">
                                                {editingItem === item.product_name ? (
                                                    <>
                                                    <Input
                                                        type="number"
                                                        min="0.01"
                                                        step="0.01"
                                                        value={editForm.quantity}
                                                        onChange={(e) => setEditForm({ ...editForm, quantity: e.target.value === '' ? undefined : parseFloat(e.target.value) })}
                                                        className="ml-auto w-20 h-8 text-right font-mono tabular-nums"
                                                        aria-invalid={!!qtyMessage(editForm.quantity)}
                                                    />
                                                    <FieldError text={qtyMessage(editForm.quantity)} />
                                                    </>
                                                ) : (
                                                    <span className="font-mono font-medium tabular-nums">{item.quantity}</span>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                <select
                                                    value={item.component_status || ''}
                                                    onChange={(e) => updateItem(item.product_name, { component_status: e.target.value || undefined })}
                                                    className="h-9 w-full rounded-md border border-input bg-card px-3 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                                                    aria-label={`What is wrong with ${item.product_name}`}
                                                    aria-invalid={showErrors && !!statusMessage(item)}
                                                >
                                                    <option value="">Choose...</option>
                                                    {item.component_status && !['damaged', 'missing'].includes(item.component_status) && (
                                                        <option value={item.component_status}>{item.component_status}</option>
                                                    )}
                                                    <option value="damaged">Damaged</option>
                                                    <option value="missing">Missing</option>
                                                </select>
                                                {showErrors && <FieldError text={statusMessage(item)} />}
                                            </TableCell>
                                            <TableCell>
                                                {editingItem === item.product_name ? (
                                                    <div className="relative">
                                                        <select
                                                            value={editForm.responsible_department || ''}
                                                            onChange={(e) => setEditForm({ ...editForm, responsible_department: e.target.value })}
                                                            className="h-9 w-full appearance-none rounded-md border border-input bg-card px-3 pr-7 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                                                        >
                                                            {DEPARTMENTS.map((d) => (
                                                                <option key={d.value} value={d.value}>{d.label}</option>
                                                            ))}
                                                        </select>
                                                        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                                                    </div>
                                                ) : (
                                                    item.responsible_department
                                                        ? <Badge variant="outline" className="capitalize">{item.responsible_department}</Badge>
                                                        : <span className="text-muted-foreground/50 italic text-sm">—</span>
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                <textarea
                                                    value={item.issue_description || ''}
                                                    onChange={(e) => updateItem(item.product_name, { issue_description: e.target.value || undefined })}
                                                    rows={2}
                                                    className="flex min-h-[56px] w-full rounded-md border border-input bg-background px-3 py-2 text-base md:text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                                    placeholder="Say what happened (optional)"
                                                    aria-label={`Notes for ${item.product_name}`}
                                                />
                                            </TableCell>
                                            <TableCell className="text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    {editingItem === item.product_name ? (
                                                        <>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={() => handleSaveEdit(item.product_name)}
                                                                className="h-8 w-8 text-success hover:text-success hover:bg-success/10"
                                                                title="Save changes" aria-label="Save changes"
                                                            >
                                                                <Check className="w-4 h-4" />
                                                            </Button>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={handleCancelEdit}
                                                                className="h-8 w-8"
                                                                title="Cancel" aria-label="Cancel"
                                                            >
                                                                <X className="w-4 h-4" />
                                                            </Button>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={() => handleEdit(item)}
                                                                className="h-8 w-8 text-primary hover:text-primary hover:bg-primary/10"
                                                                title="Edit" aria-label={`Edit ${item.product_name}`}
                                                            >
                                                                <Edit2 className="w-4 h-4" />
                                                            </Button>
                                                            <Button
                                                                variant="ghost"
                                                                size="icon"
                                                                onClick={() => setItemToRemove(item.product_name)}
                                                                className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                                                                title="Remove" aria-label={`Remove ${item.product_name}`}
                                                            >
                                                                <Trash2 className="w-4 h-4" />
                                                            </Button>
                                                        </>
                                                    )}
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>

                        <div className="border-t bg-secondary/30 px-4 py-4 sm:px-6">
                            <div className="text-sm text-muted-foreground font-medium">
                                Items in your list: <span className="ml-1 font-mono font-bold text-foreground tabular-nums">{bucket.length}</span>
                            </div>
                        </div>
                    </Card>
                )}
            </div>

            <Dialog open={itemToRemove !== null} onOpenChange={(open) => !open && setItemToRemove(null)}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Take this item off your list?</DialogTitle>
                        <DialogDescription>
                            <span className="font-medium">"{itemToRemove}"</span> will be taken off this order. You can pick it again in step 1.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setItemToRemove(null)}>Keep it</Button>
                        <Button
                            variant="destructive"
                            onClick={() => {
                                if (itemToRemove) {
                                    removeItem(itemToRemove);
                                    setItemToRemove(null);
                                }
                            }}
                        >
                            Take it off
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
};

const BucketMobileCard: React.FC<{
    item: BucketItem;
    index: number;
    isEditing: boolean;
    editForm: Partial<BucketItem>;
    setEditForm: React.Dispatch<React.SetStateAction<Partial<BucketItem>>>;
    onEdit: () => void;
    onSave: () => void;
    onCancel: () => void;
    onRemove: () => void;
    onUpdate: (updates: Partial<BucketItem>) => void;
    showErrors: boolean;
}> = ({
    item,
    index,
    isEditing,
    editForm,
    setEditForm,
    onEdit,
    onSave,
    onCancel,
    onRemove,
    onUpdate,
    showErrors,
}) => (
    <article className={`p-4 ${isEditing ? 'bg-primary/5' : ''}`}>
        <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
                <p className="text-xs font-medium text-muted-foreground">Item {index + 1}</p>
                <h3 className="mt-1 break-words text-sm font-semibold">{item.product_name}</h3>
            </div>
            <div className="flex shrink-0 gap-1">
                {isEditing ? (
                    <>
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onSave}
                            className="h-8 w-8 text-success hover:bg-success/10 hover:text-success"
                            title="Save changes" aria-label="Save changes"
                        >
                            <Check className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" onClick={onCancel} className="h-8 w-8" title="Cancel" aria-label="Cancel">
                            <X className="h-4 w-4" />
                        </Button>
                    </>
                ) : (
                    <>
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onEdit}
                            className="h-8 w-8 text-primary hover:bg-primary/10 hover:text-primary"
                            title="Edit" aria-label="Edit"
                        >
                            <Edit2 className="h-4 w-4" />
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={onRemove}
                            className="h-8 w-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                            title="Remove" aria-label="Remove"
                        >
                            <Trash2 className="h-4 w-4" />
                        </Button>
                    </>
                )}
            </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 text-sm">
            <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">How many</p>
                {isEditing ? (
                    <>
                    <Input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={editForm.quantity}
                        onChange={(e) => setEditForm({ ...editForm, quantity: e.target.value === '' ? undefined : parseFloat(e.target.value) })}
                        className="mt-1 h-9"
                        aria-invalid={!!qtyMessage(editForm.quantity)}
                    />
                    <FieldError text={qtyMessage(editForm.quantity)} />
                    </>
                ) : (
                    <p className="mt-1 font-mono font-medium tabular-nums">{item.quantity}</p>
                )}
            </div>

            <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">What is wrong?</p>
                <select
                    value={item.component_status || ''}
                    onChange={(e) => onUpdate({ component_status: e.target.value || undefined })}
                    className="mt-1 h-9 w-full rounded-md border border-input bg-card px-3 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                    aria-label={`What is wrong with ${item.product_name}`}
                >
                    <option value="">Choose...</option>
                    {item.component_status && !['damaged', 'missing'].includes(item.component_status) && (
                        <option value={item.component_status}>{item.component_status}</option>
                    )}
                    <option value="damaged">Damaged</option>
                    <option value="missing">Missing</option>
                </select>
                {showErrors && <FieldError text={statusMessage(item)} />}
            </div>

            <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Who is responsible</p>
                {isEditing ? (
                    <div className="relative mt-1">
                        <select
                            value={editForm.responsible_department || ''}
                            onChange={(e) => setEditForm({ ...editForm, responsible_department: e.target.value })}
                            className="h-9 w-full appearance-none rounded-md border border-input bg-card px-3 pr-8 text-base md:text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50"
                        >
                            {DEPARTMENTS.map((d) => (
                                <option key={d.value} value={d.value}>{d.label}</option>
                            ))}
                        </select>
                        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    </div>
                ) : item.responsible_department ? (
                    <Badge variant="outline" className="mt-1 capitalize">{item.responsible_department}</Badge>
                ) : (
                    <p className="mt-1 italic text-muted-foreground/60">None</p>
                )}
            </div>

            <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Notes</p>
                <textarea
                    value={item.issue_description || ''}
                    onChange={(e) => onUpdate({ issue_description: e.target.value || undefined })}
                    rows={3}
                    className="mt-1 flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-base md:text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    placeholder="Say what happened (optional)"
                    aria-label={`Notes for ${item.product_name}`}
                />
            </div>
        </div>
    </article>
);

export default SiteRequisiteBucket;
