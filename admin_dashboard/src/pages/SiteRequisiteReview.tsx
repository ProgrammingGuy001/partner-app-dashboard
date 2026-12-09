import { useState } from 'react';
import { ArrowLeft, Send } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/PageHeader';
import { useRequisite, qtyMessage, statusMessage } from '@/context/RequisiteContext';
import SiteRequisiteBucket from '@/pages/SiteRequisiteBucket';
import SiteRequisiteSubmit from '@/pages/SiteRequisiteSubmit';

const SiteRequisiteReview = () => {
    const navigate = useNavigate();
    const { state } = useRequisite();
    const [confirmed, setConfirmed] = useState(false);
    const [showErrors, setShowErrors] = useState(false);

    if (state.bucket.length === 0) {
        return (
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 sm:gap-6">
                <PageHeader title="Order materials" description="Step 2 of 3: Check your list" />
                <section className="rounded-xl border border-dashed p-6 text-center">
                    <p className="text-sm text-muted-foreground">Your list is empty, so there is nothing to check yet.</p>
                    <Button type="button" className="mt-4" onClick={() => navigate('/dashboard/site-requisite')}>Back to step 1: pick items</Button>
                </section>
            </div>
        );
    }

    const confirmList = () => {
        if (state.bucket.some((i) => statusMessage(i) || qtyMessage(i.quantity))) {
            setShowErrors(true);
            return;
        }
        setConfirmed(true);
    };

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 sm:gap-6">
            <PageHeader
                title="Order materials"
                description="Check your list, then send it."
                actions={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => navigate('/dashboard/site-requisite')}
                        aria-label="Back to step 1: pick items"
                    >
                        <ArrowLeft className="h-5 w-5" />
                    </Button>
                }
            />

            <SiteRequisiteBucket confirmed={confirmed} showErrors={showErrors} />
            <div className="flex flex-wrap gap-2">
                {confirmed ? (
                    <Button type="button" variant="outline" onClick={() => setConfirmed(false)}>Change my list</Button>
                ) : (
                    <Button type="button" size="lg" onClick={confirmList}>My list is correct</Button>
                )}
                {showErrors && !confirmed && (
                    <p role="alert" className="self-center text-sm text-destructive">Fix the items marked above first.</p>
                )}
            </div>

            {confirmed ? (
                <SiteRequisiteSubmit />
            ) : (
                <section aria-label="Step 3 of 3: Send" className="rounded-xl border border-dashed p-5 text-muted-foreground">
                    <h2 className="flex items-center gap-2 text-xl font-semibold"><Send className="h-5 w-5" />Step 3 of 3: Send</h2>
                    <p className="mt-1 text-sm">Press "My list is correct" above to continue.</p>
                </section>
            )}
        </div>
    );
};

export default SiteRequisiteReview;
